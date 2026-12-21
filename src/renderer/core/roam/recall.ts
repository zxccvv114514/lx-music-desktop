import { LIST_IDS } from '@common/constants'
import { hasDislike } from '@renderer/core/dislikeList'
import { getBoardsList, getListDetail as getBoardListDetail } from '@renderer/store/leaderboard/action'
import type { BoardItem } from '@renderer/store/leaderboard/state'
import { getListMusics, getUserLists } from '@renderer/store/list/action'
import { getListDetail as getSongListDetail, getTags as getSongListTags } from '@renderer/store/songList/action'
import { sortList as songListSortMap, type ListInfo, type TagInfo, type TagInfoItem } from '@renderer/store/songList/state'
import { toNewMusicInfo } from '@renderer/utils'
import musicSdk from '@renderer/utils/musicSdk'
import {
  ADJACENT_BREAKOUT_QUERIES,
  CURATED_TAG_QUERIES,
  DIRTY_SONG_TITLE_RXP,
  ensureFamiliarPoolSynced,
  getFamiliarReferenceSongs,
  isInFamiliarReferencePool,
  NOISY_BOARD_NAME_RXP,
} from './familiarPool'
import {
  extractAllArtistKeys,
  formatTrackReasonText,
  getCurrentTimeSlot,
  getDynamicFamiliarRatio,
  getMusicFingerprint,
  getPositiveSingers,
  getPositiveTags,
  getSingerAffinityScore,
  getSingerMinScore,
  getTagScore,
  inferMusicTags,
  isInHistory,
  isSingerInCooldown,
  isSnoozed,
  recordRecentSinger,
  sharesAnyArtist,
} from './profile'
import { buildSimilarCandidates, fetchSimilarRawSongs } from './similar'
import type { RoamCandidate, RoamSource } from './types'

const SEED_TAGS = [
  '古风', '国风', '华语经典', '粤语', '欧美流行摇滚', '欧美',
  '日系燃曲', 'ACG', '日语', '影视原声', '独立乐队', '流行',
]

const TAG_SYNONYMS: Record<string, string[]> = {
  古风: ['古风', '国风'],
  国风: ['古风', '国风'],
  华语经典: ['经典', '怀旧', '华语', '90后', '00后'],
  日系: ['日语', '日系'],
  日语: ['日语', '日系'],
  日系燃曲: ['ACG', '日语', '游戏'],
  独立: ['另类/独立', '独立'],
  独立乐队: ['另类/独立', '摇滚', '民谣'],
  欧美流行摇滚: ['欧美', '摇滚'],
  影视原声: ['影视原声', '游戏'],
  'R&B': ['R&B/Soul', 'R&B'],
  ACG: ['ACG', '动漫', '游戏'],
}

const SINGER_SEARCH_SOURCES: RoamSource[] = ['wy', 'tx', 'kg', 'kw']
const PLAYLIST_SOURCES: Array<'wy' | 'tx'> = ['wy', 'tx']
const CLEAN_BOARD_SOURCES: RoamSource[] = ['wy', 'tx', 'kw', 'kg']

const MIN_DURATION_SEC = 45
const MAX_DURATION_SEC = 12 * 60
const REQUEST_TIMEOUT_MS = 8000
const TEMPERATURE_EXP = 0.6

const cachedTags: Partial<Record<'wy' | 'tx', TagInfo<'wy' | 'tx'>>> = {}
const cachedBoards: Partial<Record<RoamSource, BoardItem[]>> = {}

export const parseIntervalToSeconds = (interval?: string | null): number => {
  if (!interval || typeof interval !== 'string') return 0
  const parts = interval.trim().split(':').map(n => Number(n))
  if (!parts.length || parts.some(n => !Number.isFinite(n) || n < 0)) return 0
  let total = 0
  for (const p of parts) {
    total = total * 60 + p
  }
  return total
}

const withTimeout = async<T>(promise: Promise<T>, ms = REQUEST_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('roam request timeout'))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const pickRandom = <T>(arr: readonly T[]): T | null => {
  if (!arr.length) return null
  return arr[Math.floor(Math.random() * arr.length)]
}

const shuffleArray = <T>(arr: T[]): T[] => {
  const copy = [...arr]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = copy[i]
    copy[i] = copy[j]
    copy[j] = tmp
  }
  return copy
}

const pickWeightedSoft = <T extends { weight: number }>(items: readonly T[], exp = TEMPERATURE_EXP): T | null => {
  if (!items.length) return null
  let total = 0
  const scaled = items.map(item => {
    const w = Math.pow(Math.max(0.15, item.weight), exp)
    total += w
    return w
  })
  let r = Math.random() * total
  for (let i = 0; i < items.length; i++) {
    r -= scaled[i]
    if (r <= 0) return items[i]
  }
  return items[items.length - 1]
}

const loadPlaylistTags = async(source: 'wy' | 'tx'): Promise<TagInfo<'wy' | 'tx'> | null> => {
  const cached = cachedTags[source]
  if (cached) return cached
  try {
    const info = await withTimeout(getSongListTags(source))
    if (info) {
      cachedTags[source] = info
      return info
    }
  } catch {
    // 忽略单个平台标签拉取失败
  }
  return null
}

const loadCleanBoards = async(source: RoamSource): Promise<BoardItem[]> => {
  const cached = cachedBoards[source]
  if (cached?.length) return cached
  try {
    const boardRes = await withTimeout(getBoardsList(source))
    const list = boardRes?.list ?? []
    if (Array.isArray(list) && list.length) {
      const clean = list.filter(b => !NOISY_BOARD_NAME_RXP.test(b.name))
      const finalBoards = clean.length ? clean : list
      cachedBoards[source] = finalBoards
      return finalBoards
    }
  } catch {
    // 忽略单个平台榜单拉取失败
  }
  return []
}

const findTagItem = (tagInfo: TagInfo<'wy' | 'tx'>, tagName: string): TagInfoItem<'wy' | 'tx'> | null => {
  const candidates = TAG_SYNONYMS[tagName] ?? [tagName]
  const allItems: Array<TagInfoItem<'wy' | 'tx'>> = [...(tagInfo.hotTag ?? [])]
  for (const group of tagInfo.tags ?? []) {
    if (Array.isArray(group.list)) allItems.push(...group.list)
  }
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase()
    const exact = allItems.find(item => item.name.toLowerCase() === lower)
    if (exact) return exact
  }
  for (const candidate of candidates) {
    const lower = candidate.toLowerCase()
    const partial = allItems.find(item => item.name.toLowerCase().includes(lower) || lower.includes(item.name.toLowerCase()))
    if (partial) return partial
  }
  return null
}

export const isValidRoamSong = (
  song: LX.Music.MusicInfoOnline,
  seenIds: Set<string>,
  seenFps: Set<string>,
  excludeIds?: Set<string>,
  options: { skipArtistCooldown?: boolean, preferFreshOnly?: boolean } = {},
): boolean => {
  if (!song?.id || !song.name) return false
  if (excludeIds?.has(song.id)) return false
  if (seenIds.has(song.id)) return false
  const fp = getMusicFingerprint(song)
  if (fp.length > 1 && seenFps.has(fp)) return false
  if (isInHistory(song)) return false
  if (isSnoozed(song)) return false
  if (hasDislike(song)) return false
  if (getSingerMinScore(song.singer) <= -4.5) return false
  if (!options.skipArtistCooldown && isSingerInCooldown(song.singer)) return false
  if (options.preferFreshOnly && isInFamiliarReferencePool(song)) return false
  if (DIRTY_SONG_TITLE_RXP.test(song.name)) return false

  const durationSec = parseIntervalToSeconds(song.interval)
  if (durationSec > 0 && (durationSec < MIN_DURATION_SEC || durationSec > MAX_DURATION_SEC)) {
    return false
  }
  return true
}

const searchBySingerDirect = async(
  singer: string,
  page: number,
  source: RoamSource,
): Promise<LX.Music.MusicInfoOnline[]> => {
  const sdkSource = (musicSdk as Record<string, any>)[source]
  if (!sdkSource?.musicSearch?.search) return []
  const res = await withTimeout(sdkSource.musicSearch.search(singer, page, 30) as Promise<{ list?: any[] }>)
  if (!res?.list?.length) return []
  return res.list.map(raw => toNewMusicInfo(raw) as LX.Music.MusicInfoOnline)
}

const fetchSongListPageDirect = async(
  source: 'wy' | 'tx',
  tagId: string,
  sortId: string,
  page: number,
): Promise<ListInfo | null> => {
  const getListFn = (musicSdk as Record<string, any>)[source]?.songList?.getList
  if (typeof getListFn !== 'function') return null
  return withTimeout(getListFn.call((musicSdk as Record<string, any>)[source].songList, sortId, tagId, page) as Promise<ListInfo>)
}

const fetchSongsByPlaylistKeyword = async(keyword: string): Promise<LX.Music.MusicInfoOnline[]> => {
  const sources = shuffleArray([...PLAYLIST_SOURCES])
  for (const source of sources) {
    try {
      const searchFn = (musicSdk as Record<string, any>)[source]?.songList?.search
      if (typeof searchFn !== 'function') continue
      const page = Math.floor(Math.random() * 2) + 1
      let res = await withTimeout(searchFn.call((musicSdk as Record<string, any>)[source].songList, keyword, page, 18) as Promise<{ list?: Array<{ id: string, name: string, total?: number | string }> }>)
      if (!res?.list?.length && page > 1) {
        res = await withTimeout(searchFn.call((musicSdk as Record<string, any>)[source].songList, keyword, 1, 18) as Promise<{ list?: Array<{ id: string, name: string, total?: number | string }> }>)
      }
      const rawPlaylists = res?.list ?? []
      if (!rawPlaylists.length) continue

      const goodPlaylists = rawPlaylists.filter(p => {
        const cnt = Number(p.total ?? 50)
        return (!Number.isFinite(cnt) || (cnt >= 12 && cnt <= 600)) && !NOISY_BOARD_NAME_RXP.test(p.name ?? '')
      })
      const picked = pickRandom(goodPlaylists.length ? goodPlaylists.slice(0, 10) : rawPlaylists.slice(0, 8))
      if (!picked?.id) continue

      const detail = await withTimeout(getSongListDetail(String(picked.id), source, 1))
      if (detail?.list?.length) return detail.list
    } catch {
      // 降级下一歌单源
    }
  }
  return []
}

const fetchSongsByTag = async(tagName: string): Promise<{ songs: LX.Music.MusicInfoOnline[], tag: string }> => {
  const curatedQueries = CURATED_TAG_QUERIES[tagName]
  if (curatedQueries?.length && Math.random() < 0.72) {
    const query = pickRandom(curatedQueries)
    if (query) {
      const searchedSongs = await fetchSongsByPlaylistKeyword(query)
      if (searchedSongs.length) {
        return { songs: searchedSongs, tag: tagName }
      }
    }
  }

  const order = shuffleArray([...PLAYLIST_SOURCES])
  for (const source of order) {
    try {
      const tagInfo = await loadPlaylistTags(source)
      let tagId = ''

      if (tagInfo) {
        const matched = findTagItem(tagInfo, tagName)
        if (matched) {
          tagId = String(matched.id)
        }
      }

      if (!tagId) {
        if (source === 'wy') {
          tagId = TAG_SYNONYMS[tagName]?.[0] ?? tagName
        } else {
          continue
        }
      }

      const sortId = songListSortMap[source]?.[0]?.id ?? (source === 'wy' ? 'hot' : '5')
      const listPage = Math.floor(Math.random() * 3) + 1
      let listResult = await fetchSongListPageDirect(source, tagId, sortId, listPage)
      if (!listResult?.list?.length && listPage > 1) {
        listResult = await fetchSongListPageDirect(source, tagId, sortId, 1)
      }
      if (!listResult?.list?.length) continue

      const pickedPlaylist = pickRandom(listResult.list)
      if (!pickedPlaylist) continue

      const detail = await withTimeout(getSongListDetail(pickedPlaylist.id, source, 1))
      if (detail?.list?.length) {
        return { songs: detail.list, tag: tagName }
      }
    } catch {
      // 尝试下一个歌单源
    }
  }
  return { songs: [], tag: tagName }
}

const fetchSongsFromCleanBoard = async(
  preferredSource?: RoamSource,
): Promise<{ songs: LX.Music.MusicInfoOnline[], tag?: string, boardName?: string }> => {
  const sources = preferredSource
    ? [preferredSource, ...shuffleArray(CLEAN_BOARD_SOURCES.filter(s => s !== preferredSource))]
    : shuffleArray([...CLEAN_BOARD_SOURCES])

  for (const source of sources) {
    try {
      const boards = await loadCleanBoards(source)
      if (!boards.length) continue
      const preferredBoards = boards.filter(b => /(?:飙升|新歌|原创|国风|古风|ACG|动漫|游戏|欧美|摇滚|识曲|潜力|编辑|赏音|影视)/i.test(b.name))
      const board = pickRandom(preferredBoards.length && Math.random() < 0.78 ? preferredBoards : boards)
      if (!board) continue

      const boardFullId = board.id.includes('__') ? board.id : `${source}__${board.bangid || board.id}`
      const page = Math.floor(Math.random() * 2) + 1
      let detail = await withTimeout(getBoardListDetail(boardFullId, page))
      if (!detail?.list?.length && page > 1) {
        detail = await withTimeout(getBoardListDetail(boardFullId, 1))
      }
      if (detail?.list?.length) {
        const boardTag = SEED_TAGS.find(t => board.name.includes(t))
        return { songs: detail.list, tag: boardTag, boardName: board.name }
      }
    } catch {
      // 降级尝试下一个平台
    }
  }
  return { songs: [] }
}

const recallFamiliarComfortPool = async(quota: number): Promise<RoamCandidate[]> => {
  if (quota <= 0) return []
  const slot = getCurrentTimeSlot()

  const [loveList, userLists] = await Promise.all([
    getListMusics(LIST_IDS.LOVE).catch(() => [] as LX.Music.MusicInfo[]),
    getUserLists().catch(() => [] as LX.List.UserListInfo[]),
  ])

  const loveOnline = loveList.filter((m): m is LX.Music.MusicInfoOnline => m.source !== 'local')
  const loveIdSet = new Set(loveOnline.map(m => m.id))

  const userOnline: LX.Music.MusicInfoOnline[] = []
  if (loveOnline.length < 30 && userLists.length) {
    const lists = await Promise.all(
      userLists.slice(0, 5).map(async u => getListMusics(u.id).catch(() => [] as LX.Music.MusicInfo[])),
    )
    for (const l of lists) {
      for (const item of l) {
        if (item.source !== 'local' && !loveIdSet.has(item.id)) userOnline.push(item)
      }
    }
  }

  let refSongs = getFamiliarReferenceSongs()
  if (!refSongs.length) {
    refSongs = await withTimeout(ensureFamiliarPoolSynced(), 2200).catch(() => getFamiliarReferenceSongs())
  }

  const weightedPool: Array<{ candidate: RoamCandidate, weight: number }> = []

  for (const song of loveOnline) {
    const affinity = Math.max(0.3, 2.6 + getSingerAffinityScore(song.singer, slot) * 0.12)
    weightedPool.push({
      weight: affinity,
      candidate: {
        musicInfo: song,
        meta: {
          channel: 'nostalgia',
          tag: inferMusicTags(song)[0],
          reasonText: '💖 红心回味',
          isFamiliar: true,
        },
      },
    })
  }

  for (const song of userOnline) {
    const affinity = Math.max(0.25, 1.6 + getSingerAffinityScore(song.singer, slot) * 0.1)
    weightedPool.push({
      weight: affinity,
      candidate: {
        musicInfo: song,
        meta: {
          channel: 'familiar',
          tag: inferMusicTags(song)[0],
          isFamiliar: true,
        },
      },
    })
  }

  const sampledRef = shuffleArray(refSongs).slice(0, 160)
  for (const song of sampledRef) {
    const minSingerScore = getSingerMinScore(song.singer, slot)
    if (minSingerScore <= -2.5) continue
    const tags = inferMusicTags(song)
    const tagBoost = tags.length ? getTagScore(tags[0], slot) * 0.08 : 0
    const affinity = Math.max(0.2, 1.1 + getSingerAffinityScore(song.singer, slot) * 0.12 + tagBoost)
    const meta = {
      channel: 'familiar' as const,
      tag: tags[0],
      isFamiliar: true,
    }
    weightedPool.push({
      weight: affinity,
      candidate: {
        musicInfo: song,
        meta: { ...meta, reasonText: formatTrackReasonText(meta) },
      },
    })
  }

  if (!weightedPool.length) return []

  const pickedOut: RoamCandidate[] = []
  const poolCopy = [...weightedPool]
  const pickTarget = Math.min(poolCopy.length, quota * 4)
  for (let i = 0; i < pickTarget && poolCopy.length > 0; i++) {
    const chosen = pickWeightedSoft(poolCopy, 0.75)
    if (!chosen) break
    pickedOut.push(chosen.candidate)
    const idx = poolCopy.indexOf(chosen)
    if (idx >= 0) poolCopy.splice(idx, 1)
  }
  return pickedOut
}

const recallChannelSingerSoft = async(quota: number): Promise<RoamCandidate[]> => {
  const positiveSingers = getPositiveSingers()
  if (!positiveSingers.length || quota <= 0) return []

  const chosenSingers: string[] = []
  const maxAttempts = Math.min(4, positiveSingers.length)
  for (let i = 0; i < maxAttempts * 2 && chosenSingers.length < maxAttempts; i++) {
    const picked = pickWeightedSoft(positiveSingers, TEMPERATURE_EXP)
    if (picked && !chosenSingers.includes(picked.name) && !isSingerInCooldown(picked.name)) {
      chosenSingers.push(picked.name)
    }
  }

  const tasks = chosenSingers.map(async(singer) => {
    const sources = shuffleArray([...SINGER_SEARCH_SOURCES])
    for (const source of sources.slice(0, 2)) {
      try {
        const page = Math.floor(Math.random() * 3) + 1
        let list = await searchBySingerDirect(singer, page, source)
        if (!list.length && page > 1) {
          list = await searchBySingerDirect(singer, 1, source)
        }
        if (list.length) {
          return shuffleArray(list).map(musicInfo => {
            const meta = { channel: 'singer' as const, seedSinger: singer, tag: inferMusicTags(musicInfo)[0] }
            return {
              musicInfo,
              meta: { ...meta, reasonText: formatTrackReasonText(meta) },
            }
          })
        }
      } catch {
        // 切下一源重试
      }
    }
    return [] as RoamCandidate[]
  })

  const results = await Promise.allSettled(tasks)
  const out: RoamCandidate[] = []
  for (const res of results) {
    if (res.status === 'fulfilled') out.push(...res.value)
  }
  return shuffleArray(out)
}

const recallChannelTagCurated = async(quota: number, forcedTag?: string): Promise<RoamCandidate[]> => {
  if (quota <= 0) return []

  const chosenTags: string[] = []
  if (forcedTag) {
    chosenTags.push(forcedTag)
  } else {
    const positiveTags = getPositiveTags()
    if (!positiveTags.length) return []
    const maxPick = Math.min(3, positiveTags.length)
    for (let i = 0; i < maxPick * 2 && chosenTags.length < maxPick; i++) {
      const picked = pickWeightedSoft(positiveTags, TEMPERATURE_EXP)
      if (picked && !chosenTags.includes(picked.name)) {
        chosenTags.push(picked.name)
      }
    }
  }

  const tasks = chosenTags.map(async(tagName) => {
    const { songs, tag } = await fetchSongsByTag(tagName)
    return shuffleArray(songs).map(musicInfo => {
      const meta = { channel: 'tag' as const, tag }
      return {
        musicInfo,
        meta: { ...meta, reasonText: formatTrackReasonText(meta) },
      }
    })
  })

  const results = await Promise.allSettled(tasks)
  const out: RoamCandidate[] = []
  for (const res of results) {
    if (res.status === 'fulfilled') out.push(...res.value)
  }
  return shuffleArray(out)
}

const recallChannelSimiDiscovery = async(): Promise<RoamCandidate[]> => {
  const refSongs = getFamiliarReferenceSongs()
  const loveList = await getListMusics(LIST_IDS.LOVE).catch(() => [] as LX.Music.MusicInfo[])
  const seedPool = [
    ...loveList.filter((m): m is LX.Music.MusicInfoOnline => m.source !== 'local'),
    ...shuffleArray(refSongs).slice(0, 30),
  ].filter(s => getSingerMinScore(s.singer) > -1)

  const seed = pickRandom(seedPool)
  if (!seed) return []

  const raw = await fetchSimilarRawSongs(seed)
  return shuffleArray(buildSimilarCandidates(seed, raw))
    .filter(c => !sharesAnyArtist(c.musicInfo.singer, seed.singer))
}

const recallCleanBreakout = async(): Promise<RoamCandidate[]> => {
  const slot = getCurrentTimeSlot()
  const validAdjacent = ADJACENT_BREAKOUT_QUERIES.filter(item => getTagScore(item.tag, slot) > -4)
  const pickedAdj = pickRandom(validAdjacent.length ? validAdjacent : ADJACENT_BREAKOUT_QUERIES)

  const tasks: Array<Promise<RoamCandidate[]>> = []

  if (pickedAdj) {
    tasks.push((async() => {
      const songs = await fetchSongsByPlaylistKeyword(pickedAdj.query)
      return shuffleArray(songs).map(musicInfo => {
        const meta = { channel: 'breakout' as const, tag: pickedAdj.tag }
        return {
          musicInfo,
          meta: { ...meta, reasonText: formatTrackReasonText(meta) },
        }
      })
    })())
  }

  const boardSrc = pickRandom(CLEAN_BOARD_SOURCES) ?? 'wy'
  tasks.push((async() => {
    const { songs, tag, boardName } = await fetchSongsFromCleanBoard(boardSrc)
    return shuffleArray(songs).map(musicInfo => {
      const meta = { channel: 'explore' as const, tag, boardName }
      return {
        musicInfo,
        meta: { ...meta, reasonText: formatTrackReasonText(meta) },
      }
    })
  })())

  const results = await Promise.allSettled(tasks)
  const out: RoamCandidate[] = []
  for (const res of results) {
    if (res.status === 'fulfilled') out.push(...res.value)
  }
  return shuffleArray(out)
}

const hasOverlapWithSet = (keys: string[], seenSet: Set<string>): boolean => {
  for (const k of keys) {
    if (seenSet.has(k)) return true
  }
  return false
}

const pickFromPool = (
  pool: RoamCandidate[],
  limit: number,
  result: RoamCandidate[],
  seenIds: Set<string>,
  seenFps: Set<string>,
  batchArtistKeys: Set<string>,
  excludeIds?: Set<string>,
  options: { skipArtistCooldown?: boolean, preferFreshOnly?: boolean } = {},
) => {
  let added = 0
  for (const item of pool) {
    if (added >= limit) break
    if (!isValidRoamSong(item.musicInfo, seenIds, seenFps, excludeIds, options)) continue

    const artistKeys = extractAllArtistKeys(item.musicInfo.singer)
    if (!options.skipArtistCooldown && artistKeys.length && hasOverlapWithSet(artistKeys, batchArtistKeys)) {
      continue
    }

    seenIds.add(item.musicInfo.id)
    const fp = getMusicFingerprint(item.musicInfo)
    if (fp.length > 1) seenFps.add(fp)
    for (const k of artistKeys) batchArtistKeys.add(k)
    recordRecentSinger(item.musicInfo.singer)

    result.push(item)
    added++
  }
}

const arrangeBalancedQueue = (
  familiarList: RoamCandidate[],
  freshList: RoamCandidate[],
  breakoutList: RoamCandidate[],
  prevTailSinger?: string | null,
): RoamCandidate[] => {
  const buckets = [
    [...freshList],
    [...familiarList],
    [...breakoutList],
  ]
  const total = familiarList.length + freshList.length + breakoutList.length
  const remaining: RoamCandidate[] = []

  let idx = 0
  while (remaining.length < total) {
    let pushed = false
    for (let b = 0; b < buckets.length; b++) {
      const targetBucket = buckets[(idx + b) % buckets.length]
      const next = targetBucket.shift()
      if (next) {
        remaining.push(next)
        pushed = true
      }
    }
    if (!pushed) break
    idx++
  }

  const arranged: RoamCandidate[] = []
  let lastSinger: string | null | undefined = prevTailSinger
  let lastTag = ''
  let sameTagStreak = 0

  while (remaining.length > 0) {
    let pickIdx = remaining.findIndex(item => {
      if (lastSinger && sharesAnyArtist(item.musicInfo.singer, lastSinger)) return false
      const itemTag = item.meta.tag ?? ''
      if (itemTag && itemTag === lastTag && sameTagStreak >= 2) return false
      return true
    })

    if (pickIdx < 0) {
      pickIdx = remaining.findIndex(item => !lastSinger || !sharesAnyArtist(item.musicInfo.singer, lastSinger))
    }

    if (pickIdx < 0) {
      break
    }

    const [chosen] = remaining.splice(pickIdx, 1)
    arranged.push(chosen)
    lastSinger = chosen.musicInfo.singer
    const chosenTag = chosen.meta.tag ?? ''
    if (chosenTag && chosenTag === lastTag) {
      sameTagStreak += 1
    } else {
      lastTag = chosenTag
      sameTagStreak = chosenTag ? 1 : 0
    }
  }

  return arranged
}

export const recallSimilarBatch = async(
  seedMusic: LX.Music.MusicInfo,
  count = 2,
  excludeIds?: Set<string>,
  adjacentSingers: Array<string | null | undefined> = [],
): Promise<RoamCandidate[]> => {
  const rawSongs = await fetchSimilarRawSongs(seedMusic)
  if (!rawSongs.length) return []

  const candidates = shuffleArray(buildSimilarCandidates(seedMusic, rawSongs)).filter(c => {
    if (sharesAnyArtist(c.musicInfo.singer, seedMusic.singer)) return false
    for (const adj of adjacentSingers) {
      if (adj && sharesAnyArtist(c.musicInfo.singer, adj)) return false
    }
    return true
  })

  const seenIds = new Set<string>([seedMusic.id])
  const seenFps = new Set<string>([getMusicFingerprint(seedMusic)])
  const batchArtistKeys = new Set<string>(extractAllArtistKeys(seedMusic.singer))
  const result: RoamCandidate[] = []

  pickFromPool(candidates, count, result, seenIds, seenFps, batchArtistKeys, excludeIds)
  return result
}

export interface RecallBatchOptions {
  excludeIds?: Set<string>
  lockedTag?: string | null
  lockedSeedSong?: LX.Music.MusicInfoOnline | null
  prevTailSinger?: string | null
}

export const recallBatch = async(count = 10, options: RecallBatchOptions = {}): Promise<RoamCandidate[]> => {
  const { excludeIds, lockedTag, lockedSeedSong, prevTailSinger } = options
  const seenIds = new Set<string>()
  const seenFps = new Set<string>()
  const batchArtistKeys = new Set<string>(extractAllArtistKeys(prevTailSinger))

  if (Boolean(lockedTag) || Boolean(lockedSeedSong)) {
    const lockedResult: RoamCandidate[] = []
    const tasks: Array<Promise<RoamCandidate[]>> = []
    if (lockedTag) {
      tasks.push(recallChannelTagCurated(count, lockedTag))
      tasks.push(recallChannelTagCurated(count, lockedTag))
    }
    if (lockedSeedSong) {
      tasks.push(
        fetchSimilarRawSongs(lockedSeedSong)
          .then(songs => buildSimilarCandidates(lockedSeedSong, songs).filter(c => !sharesAnyArtist(c.musicInfo.singer, lockedSeedSong.singer)))
          .catch(() => [] as RoamCandidate[]),
      )
    }
    const settled = await Promise.allSettled(tasks)
    const lockedPool: RoamCandidate[] = []
    for (const r of settled) {
      if (r.status === 'fulfilled') lockedPool.push(...r.value)
    }
    const shuffledLocked = shuffleArray(lockedPool)
    pickFromPool(shuffledLocked, count, lockedResult, seenIds, seenFps, batchArtistKeys, excludeIds)
    return arrangeBalancedQueue([], lockedResult, [], prevTailSinger)
  }

  const familiarRatio = getDynamicFamiliarRatio()
  const familiarQuota = Math.max(2, Math.round(count * familiarRatio))
  const breakoutQuota = Math.max(1, Math.round(count * 0.20))
  const freshQuota = Math.max(2, count - familiarQuota - breakoutQuota)

  const singerFreshQuota = Math.max(1, Math.floor(freshQuota * 0.4))
  const tagFreshQuota = Math.max(1, freshQuota - singerFreshQuota)

  const [familiarRes, tagRes, singerRes, simiRes, breakoutRes] = await Promise.allSettled([
    recallFamiliarComfortPool(familiarQuota),
    recallChannelTagCurated(tagFreshQuota),
    recallChannelSingerSoft(singerFreshQuota),
    recallChannelSimiDiscovery(),
    recallCleanBreakout(),
  ])

  const familiarPool = familiarRes.status === 'fulfilled' ? familiarRes.value : []
  const tagPool = tagRes.status === 'fulfilled' ? tagRes.value : []
  const singerPool = singerRes.status === 'fulfilled' ? singerRes.value : []
  const simiPool = simiRes.status === 'fulfilled' ? simiRes.value : []
  const breakoutPool = breakoutRes.status === 'fulfilled' ? breakoutRes.value : []

  const familiarPicked: RoamCandidate[] = []
  const freshPicked: RoamCandidate[] = []
  const breakoutPicked: RoamCandidate[] = []

  pickFromPool(familiarPool, familiarQuota, familiarPicked, seenIds, seenFps, batchArtistKeys, excludeIds)

  const combinedFreshPool = shuffleArray([...simiPool, ...tagPool, ...singerPool])
  pickFromPool(combinedFreshPool, freshQuota, freshPicked, seenIds, seenFps, batchArtistKeys, excludeIds, {
    preferFreshOnly: true,
  })
  if (freshPicked.length < freshQuota) {
    pickFromPool(combinedFreshPool, freshQuota - freshPicked.length, freshPicked, seenIds, seenFps, batchArtistKeys, excludeIds)
  }

  pickFromPool(breakoutPool, breakoutQuota, breakoutPicked, seenIds, seenFps, batchArtistKeys, excludeIds, {
    preferFreshOnly: true,
  })

  const currentTotal = () => familiarPicked.length + freshPicked.length + breakoutPicked.length
  if (currentTotal() < count) {
    const leftover = shuffleArray([...combinedFreshPool, ...breakoutPool, ...familiarPool])
    pickFromPool(leftover, count - currentTotal(), freshPicked, seenIds, seenFps, batchArtistKeys, excludeIds)
  }

  for (let round = 0; round < 2 && currentTotal() < count; round++) {
    const fallbackPool = await recallCleanBreakout()
    pickFromPool(fallbackPool, count - currentTotal(), breakoutPicked, seenIds, seenFps, batchArtistKeys, excludeIds)
  }

  return arrangeBalancedQueue(familiarPicked, freshPicked, breakoutPicked, prevTailSinger)
}
