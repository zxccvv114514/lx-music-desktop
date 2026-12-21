import { LIST_IDS } from '@common/constants'
import { debounce } from '@common/utils/common'
import { getListMusics, getUserLists } from '@renderer/store/list/action'
import { SOFT_SINGER_PRIORS, SOFT_TAG_PRIORS } from './familiarPool'
import { notifyRoamMetaChanged } from './state'
import { getData, saveData } from './storage'
import type {
  RoamHistoryData,
  RoamProfileBucket,
  RoamProfileData,
  RoamTimeSlot,
  RoamTrackMeta,
} from './types'

const PROFILE_STORAGE_KEY = '@roam_profile_v1'
const HISTORY_STORAGE_KEY = '@roam_history_v1'

const SINGER_MIN = -15
const SINGER_MAX = 60
const TAG_MIN = -12
const TAG_MAX = 50
const HISTORY_LIMIT = 400
const RECENT_SINGER_WINDOW = 12
const SNOOZE_DURATION_MS = 14 * 24 * 60 * 60 * 1000
const COLD_START_INTERVAL_MS = 24 * 60 * 60 * 1000
const DECAY_EVERY_N = 15
const DECAY_FACTOR = 0.97
const DECAY_PRUNE_THRESHOLD = 0.15

const SINGER_SPLIT_RXP = /[、/&,&，;；|+×]+/
const BRACKET_EXTRACT_RXP = /^(.+?)[(（[【](.+?)[)）\]】]$/
const KANA_RXP = /[\u3040-\u309f\u30a0-\u30ff]/
const HANGUL_RXP = /[\uac00-\ud7af\u1100-\u11ff]/
const HANZI_RXP = /[\u4e00-\u9fff]/
const LATIN_ONLY_RXP = /^[a-zA-Z0-9\s\-'.,!?&()[\]:/+~·"“”‘’]+$/

const GUOFENG_ARTIST_OR_ALBUM_RXP = /(?:银临|指尖笑|尹昔眠|叶里|五音Jw|阿YueYue|三无|浅影阿|司南|陈亦洺|云汐|等什么君|邓寓君|小田音乐社|汐音社|双笙|陈元汐|朝歌夜弦|平生不晚|封茗囧菌|音频怪物|洛天依|Aki阿杰|河图|排骨教主|李常超|Lao乾妈|玄觞|Winky诗|赵景旭|国风堂|忘川风华录|归墟|奇然|沈谧仁|黄诗扶|妖扬|慕寒|不才|橙光|古风|国风)/i
const GUOFENG_TITLE_RXP = /(?:江湖|红尘|长安|明月|洛春|山河|琵琶|青衣|戏腔|赋|辞|风月|故人|折柳|烟雨|渡我|千年|倾城|红颜|长生|逍遥|剑起)/
const CANTO_RXP = /(?:谢安琪|张敬轩|杨千嬅|陈慧娴|郑伊健|AGA|李克勤|张学友|Beyond|古巨基|卫兰|侧田|周柏豪|容祖儿|Twins|麦浚龙|林家谦|张天赋|Dear\s*Jane|Supper\s*Moment|陈柏宇|连诗雅|粤语|港乐|广东歌)/i
const INDIE_BAND_RXP = /(?:草东没有派对|逃跑计划|告五人|棱镜|回春丹|康姆士|犬儒乐队|万能青年旅店|痛仰|新裤子|橘子海|落日飞车|傻子与白痴|房东的猫|陈粒|郭顶|裘德|声音玩具|丢火车)/i
const WESTERN_POP_ROCK_RXP = /(?:Imagine\s*Dragons|OneRepublic|Maroon\s*5|Fall\s*Out\s*Boy|The\s*Score|KALEO|5\s*Seconds\s*Of\s*Summer|Linkin\s*Park|Coldplay|Green\s*Day|Panic!\s*At\s*The\s*Disco|Twenty\s*One\s*Pilots|英雄联盟|League\s*of\s*Legends|Valorant|无畏契约)/i
const JP_ANIME_BURN_RXP = /(?:澤野弘之|泽野弘之|SawanoHiroyuki|YOASOBI|米津玄師|米津玄师|ヨルシカ|King\s*Gnu|HOYO-MiX|和田光司|小林未郁|藍井エイル|Aimer|LiSA|RADWIMPS|Official髭男dism|Vaundy|藤井風|milet|Eve|ずっと真夜中でいいのに|進撃の巨人|アルドノア|四月は君の嘘|Fate|頭文字D|デジモン)/i
const ACG_GENERAL_RXP = /(?:acg|动漫|动画|游戏|初音|ミク|vocaloid|东方|東方|touhou|二次元|番剧|原神|崩坏|明日方舟|绝区零|三角洲行动|奥特曼|\b(?:op|ed)\b)/i
const OST_RXP = /(?:原声|OST|Soundtrack|主题曲|片尾曲|插曲|剧场版|电影|电视剧)/i

const ARTIST_CANONICAL_ALIASES: Record<string, string> = {
  sawanohiroyuki: '泽野弘之',
  'sawanohiroyuki[nzk]': '泽野弘之',
  澤野弘之: '泽野弘之',
  米津玄師: '米津玄师',
  等什么君: '邓寓君',
  陈元汐: '双笙',
  lao乾妈: '李常超',
  winky诗: '赵景旭',
}

const createEmptyBucket = (): RoamProfileBucket => ({
  singers: {},
  tags: {},
})

const createEmptyProfile = (): RoamProfileData => ({
  singers: {},
  tags: {},
  slots: {
    day: createEmptyBucket(),
    evening: createEmptyBucket(),
    night: createEmptyBucket(),
  },
  totalListened: 0,
  coldStartSyncedAt: 0,
  updatedAt: 0,
  settledCount: 0,
  quickSkipStreak: {},
  snoozedUntil: {},
  priorSeededV3: false,
})

const createEmptyHistory = (): RoamHistoryData => ({
  ids: [],
  fingerprints: [],
})

let profile: RoamProfileData = createEmptyProfile()
let historyData: RoamHistoryData = createEmptyHistory()
let historyIdSet = new Set<string>()
let historyFpSet = new Set<string>()
let loaded = false
let loadingPromise: Promise<void> | null = null

let consecutiveNewQuickSkips = 0
let consecutiveNewFullListens = 0

const recentArtistSets: string[][] = []
const trackMetaMap = new Map<string, RoamTrackMeta>()

const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val))

const roundScore = (val: number) => Math.round(val * 100) / 100

const saveProfileDebounced = debounce(() => {
  void saveData(PROFILE_STORAGE_KEY, profile).catch(() => {})
}, 1500)

const saveHistoryDebounced = debounce(() => {
  void saveData(HISTORY_STORAGE_KEY, historyData).catch(() => {})
}, 1500)

export const getCurrentTimeSlot = (date = new Date()): RoamTimeSlot => {
  const hour = date.getHours()
  if (hour >= 6 && hour < 18) return 'day'
  if (hour >= 18 && hour < 23) return 'evening'
  return 'night'
}

export const getTimeSlotLabel = (slot: RoamTimeSlot = getCurrentTimeSlot()): string => {
  switch (slot) {
    case 'day': return '白天档'
    case 'evening': return '傍晚档'
    case 'night': return '深夜档'
  }
}

export const splitSingers = (rawSinger?: string | null): string[] => {
  if (!rawSinger || typeof rawSinger !== 'string') return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const part of rawSinger.split(SINGER_SPLIT_RXP)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const bracketMatch = BRACKET_EXTRACT_RXP.exec(trimmed)
    const primaryName = bracketMatch ? bracketMatch[1].trim() : trimmed
    const key = primaryName.toLowerCase()
    if (!primaryName || seen.has(key)) continue
    seen.add(key)
    result.push(primaryName)
  }
  return result
}

const normalizeArtistToken = (token: string): string => {
  const clean = token.trim().toLowerCase().replace(/\s+/g, '')
  return ARTIST_CANONICAL_ALIASES[clean] ?? clean
}

export const extractAllArtistKeys = (rawSinger?: string | null): string[] => {
  if (!rawSinger || typeof rawSinger !== 'string') return []
  const keys = new Set<string>()
  for (const part of rawSinger.split(SINGER_SPLIT_RXP)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const bracketMatch = BRACKET_EXTRACT_RXP.exec(trimmed)
    if (bracketMatch) {
      const outer = normalizeArtistToken(bracketMatch[1])
      const inner = normalizeArtistToken(bracketMatch[2])
      if (outer) keys.add(outer)
      if (inner) keys.add(inner)
    } else {
      const norm = normalizeArtistToken(trimmed)
      if (norm) keys.add(norm)
    }
  }
  return Array.from(keys)
}

export const sharesAnyArtist = (singerA?: string | null, singerB?: string | null): boolean => {
  const keysA = extractAllArtistKeys(singerA)
  if (!keysA.length) return false
  const keysB = extractAllArtistKeys(singerB)
  if (!keysB.length) return false
  for (const k of keysA) {
    if (keysB.includes(k)) return true
  }
  return false
}

export const getPrimarySingerKey = (rawSinger?: string | null): string => {
  return extractAllArtistKeys(rawSinger)[0] ?? ''
}

export const getMusicFingerprint = (musicInfo: Pick<LX.Music.MusicInfo, 'name' | 'singer'>): string => {
  const nameNorm = (musicInfo.name ?? '').toLowerCase().replace(/\s+/g, '')
  const primarySinger = getPrimarySingerKey(musicInfo.singer)
  return `${nameNorm}|${primarySinger}`
}

export const inferMusicTags = (musicInfo: Pick<LX.Music.MusicInfo, 'name' | 'singer' | 'meta'>): string[] => {
  const tagSet = new Set<string>()
  const name = musicInfo.name ?? ''
  const singer = musicInfo.singer ?? ''
  const albumName = musicInfo.meta?.albumName ?? ''
  const fullText = `${name} ${singer} ${albumName}`
  const mainText = `${name} ${singer}`

  if (GUOFENG_ARTIST_OR_ALBUM_RXP.test(fullText) || (HANZI_RXP.test(name) && GUOFENG_TITLE_RXP.test(name))) {
    tagSet.add('古风')
  }
  if (CANTO_RXP.test(fullText)) {
    tagSet.add('粤语')
  }
  if (INDIE_BAND_RXP.test(fullText)) {
    tagSet.add('独立乐队')
  }
  if (WESTERN_POP_ROCK_RXP.test(fullText)) {
    tagSet.add('欧美流行摇滚')
  }
  if (JP_ANIME_BURN_RXP.test(fullText)) {
    tagSet.add('日系燃曲')
  }
  if (ACG_GENERAL_RXP.test(fullText)) {
    tagSet.add('ACG')
  }
  if (OST_RXP.test(fullText)) {
    tagSet.add('影视原声')
  }

  if (KANA_RXP.test(mainText)) {
    tagSet.add('日语')
  } else if (HANGUL_RXP.test(mainText)) {
    tagSet.add('韩语')
  } else if (HANZI_RXP.test(mainText)) {
    if (!tagSet.has('古风') && !tagSet.has('粤语') && !tagSet.has('独立乐队')) {
      tagSet.add('华语经典')
    }
  } else if (/[a-zA-Z]/.test(name) && LATIN_ONLY_RXP.test(name)) {
    tagSet.add('欧美')
  }

  return Array.from(tagSet)
}

export const formatTrackReasonText = (meta?: RoamTrackMeta): string => {
  if (!meta) return '📻 全网漫游 FM'
  if (meta.reasonText) return meta.reasonText
  switch (meta.channel) {
    case 'nostalgia':
      return '💖 红心回味'
    case 'familiar':
      return meta.tag ? `🎵 熟悉回响 · ${meta.tag}` : '🎵 熟悉好歌 · 耳熟回响'
    case 'similar': {
      const songTitle = meta.seedSongName
        ? (meta.seedSongName.length > 10 ? `${meta.seedSongName.slice(0, 10)}…` : meta.seedSongName)
        : ''
      return songTitle ? `🔗 同频追推 · 源自《${songTitle}》` : '🔗 同频追推'
    }
    case 'singer':
      return meta.seedSinger ? `🎯 偏爱延伸 · ${meta.seedSinger}` : '🎯 偏爱延伸'
    case 'tag':
      return meta.tag ? `🎯 审美同频 · ${meta.tag}` : '🎯 审美同频'
    case 'breakout':
      return meta.tag ? `🧭 品质破茧 · ${meta.tag}` : '🧭 品质破茧'
    case 'explore':
      if (meta.boardName) return `🎲 新锐发现 · ${meta.boardName}`
      if (meta.tag) return `🎲 新锐发现 · ${meta.tag}`
      return '🎲 新锐发现'
  }
}

export const setTrackMeta = (musicId: string, meta: RoamTrackMeta) => {
  const normalized: RoamTrackMeta = {
    ...meta,
    reasonText: formatTrackReasonText(meta),
  }
  trackMetaMap.set(musicId, normalized)
  if (trackMetaMap.size > 600) {
    const firstKey = trackMetaMap.keys().next().value
    if (firstKey) trackMetaMap.delete(firstKey)
  }
  notifyRoamMetaChanged()
}

export const getTrackMeta = (musicId: string): RoamTrackMeta | undefined => {
  return trackMetaMap.get(musicId)
}

export const recordRecentSinger = (rawSinger?: string | null) => {
  const keys = extractAllArtistKeys(rawSinger)
  if (!keys.length) return
  recentArtistSets.push(keys)
  while (recentArtistSets.length > RECENT_SINGER_WINDOW) {
    recentArtistSets.shift()
  }
}

export const syncRecentSingersFromQueue = (songs: Array<Pick<LX.Music.MusicInfo, 'singer'>>) => {
  recentArtistSets.length = 0
  const slice = songs.slice(-RECENT_SINGER_WINDOW)
  for (const s of slice) {
    const keys = extractAllArtistKeys(s.singer)
    if (keys.length) recentArtistSets.push(keys)
  }
}

export const isSingerInCooldown = (rawSinger?: string | null): boolean => {
  const candidateKeys = extractAllArtistKeys(rawSinger)
  if (!candidateKeys.length) return false
  for (const recentKeys of recentArtistSets) {
    for (const key of candidateKeys) {
      if (recentKeys.includes(key)) return true
    }
  }
  return false
}

export const getDynamicFamiliarRatio = (): number => {
  if (consecutiveNewQuickSkips >= 2) return 0.50
  if (consecutiveNewQuickSkips === 1) return 0.40
  if (consecutiveNewFullListens >= 3) return 0.32
  return 0.35
}

export const isSnoozed = (musicInfo: Pick<LX.Music.MusicInfo, 'id' | 'name' | 'singer'>): boolean => {
  const now = Date.now()
  if (musicInfo.id && (profile.snoozedUntil[musicInfo.id] ?? 0) > now) return true
  const fp = getMusicFingerprint(musicInfo)
  if (fp.length > 1 && (profile.snoozedUntil[fp] ?? 0) > now) return true
  return false
}

const normalizeBucket = (raw?: Partial<RoamProfileBucket>): RoamProfileBucket => ({
  singers: raw?.singers && typeof raw.singers === 'object' ? { ...raw.singers } : {},
  tags: raw?.tags && typeof raw.tags === 'object' ? { ...raw.tags } : {},
})

const seedV3SoftPriorsIfNeeded = () => {
  if (profile.priorSeededV3) return
  if ((profile.tags['华语'] ?? 0) > 0 && (profile.tags['华语经典'] ?? 0) === 0) {
    profile.tags['华语经典'] = roundScore(Math.min(18, profile.tags['华语'] * 0.8))
  }

  for (const [tag, prior] of Object.entries(SOFT_TAG_PRIORS)) {
    const cur = profile.tags[tag]
    if (cur === undefined || cur === 0) {
      profile.tags[tag] = prior
    } else if (cur > 0 && cur < prior) {
      profile.tags[tag] = prior
    }
  }

  for (const [singer, prior] of Object.entries(SOFT_SINGER_PRIORS)) {
    const cur = profile.singers[singer]
    if (cur === undefined || cur === 0) {
      profile.singers[singer] = prior
    } else if (cur > 0 && cur < prior) {
      profile.singers[singer] = prior
    }
  }

  profile.priorSeededV3 = true
  profile.updatedAt = Date.now()
  saveProfileDebounced()
}

export const ensureProfileLoaded = async() => {
  if (loaded) return
  if (loadingPromise) return loadingPromise
  loadingPromise = (async() => {
    try {
      const [savedProfile, savedHistory] = await Promise.all([
        getData<Partial<RoamProfileData>>(PROFILE_STORAGE_KEY).catch(() => null),
        getData<Partial<RoamHistoryData>>(HISTORY_STORAGE_KEY).catch(() => null),
      ])
      if (savedProfile && typeof savedProfile === 'object') {
        const now = Date.now()
        const rawSnoozed = savedProfile.snoozedUntil && typeof savedProfile.snoozedUntil === 'object'
          ? savedProfile.snoozedUntil
          : {}
        const activeSnoozed: Record<string, number> = {}
        for (const [k, ts] of Object.entries(rawSnoozed)) {
          if (typeof ts === 'number' && ts > now) activeSnoozed[k] = ts
        }

        profile = {
          singers: savedProfile.singers && typeof savedProfile.singers === 'object' ? { ...savedProfile.singers } : {},
          tags: savedProfile.tags && typeof savedProfile.tags === 'object' ? { ...savedProfile.tags } : {},
          slots: {
            day: normalizeBucket(savedProfile.slots?.day),
            evening: normalizeBucket(savedProfile.slots?.evening),
            night: normalizeBucket(savedProfile.slots?.night),
          },
          totalListened: typeof savedProfile.totalListened === 'number' ? savedProfile.totalListened : 0,
          coldStartSyncedAt: typeof savedProfile.coldStartSyncedAt === 'number' ? savedProfile.coldStartSyncedAt : 0,
          updatedAt: typeof savedProfile.updatedAt === 'number' ? savedProfile.updatedAt : 0,
          settledCount: typeof savedProfile.settledCount === 'number' ? savedProfile.settledCount : 0,
          quickSkipStreak: savedProfile.quickSkipStreak && typeof savedProfile.quickSkipStreak === 'object'
            ? { ...savedProfile.quickSkipStreak }
            : {},
          snoozedUntil: activeSnoozed,
          priorSeededV3: Boolean(savedProfile.priorSeededV3),
        }
      }
      seedV3SoftPriorsIfNeeded()

      if (savedHistory && typeof savedHistory === 'object') {
        const ids = Array.isArray(savedHistory.ids) ? savedHistory.ids.slice(-HISTORY_LIMIT) : []
        const fingerprints = Array.isArray(savedHistory.fingerprints) ? savedHistory.fingerprints.slice(-HISTORY_LIMIT) : []
        historyData = { ids, fingerprints }
        historyIdSet = new Set(ids)
        historyFpSet = new Set(fingerprints)
      }
    } finally {
      loaded = true
      loadingPromise = null
    }
  })()
  return loadingPromise
}

export const isInHistory = (musicInfo: Pick<LX.Music.MusicInfo, 'id' | 'name' | 'singer'>): boolean => {
  if (historyIdSet.has(musicInfo.id)) return true
  const fp = getMusicFingerprint(musicInfo)
  return fp.length > 1 && historyFpSet.has(fp)
}

export const recordHistory = (musicInfo: Pick<LX.Music.MusicInfo, 'id' | 'name' | 'singer'>) => {
  let dirty = false
  if (musicInfo.id && !historyIdSet.has(musicInfo.id)) {
    historyData.ids.push(musicInfo.id)
    historyIdSet.add(musicInfo.id)
    while (historyData.ids.length > HISTORY_LIMIT) {
      const removed = historyData.ids.shift()
      if (removed) historyIdSet.delete(removed)
    }
    dirty = true
  }
  const fp = getMusicFingerprint(musicInfo)
  if (fp.length > 1 && !historyFpSet.has(fp)) {
    historyData.fingerprints.push(fp)
    historyFpSet.add(fp)
    while (historyData.fingerprints.length > HISTORY_LIMIT) {
      const removed = historyData.fingerprints.shift()
      if (removed) historyFpSet.delete(removed)
    }
    dirty = true
  }
  if (dirty) saveHistoryDebounced()
}

const getBlendedScore = (globalMap: Record<string, number>, slotMap: Record<string, number>, key: string): number => {
  const slotScore = slotMap[key] ?? 0
  const globalScore = globalMap[key] ?? 0
  return roundScore(slotScore * 0.65 + globalScore * 0.35)
}

export const getPositiveSingers = (slot: RoamTimeSlot = getCurrentTimeSlot()): Array<{ name: string, weight: number }> => {
  const slotSingers = profile.slots[slot].singers
  const keys = new Set([...Object.keys(profile.singers), ...Object.keys(slotSingers)])
  const list: Array<{ name: string, weight: number }> = []
  for (const name of keys) {
    const weight = getBlendedScore(profile.singers, slotSingers, name)
    if (weight > 0) list.push({ name, weight })
  }
  return list.sort((a, b) => b.weight - a.weight)
}

export const getPositiveTags = (slot: RoamTimeSlot = getCurrentTimeSlot()): Array<{ name: string, weight: number }> => {
  const slotTags = profile.slots[slot].tags
  const keys = new Set([...Object.keys(profile.tags), ...Object.keys(slotTags)])
  const list: Array<{ name: string, weight: number }> = []
  for (const name of keys) {
    if (name === '华语') continue
    const weight = getBlendedScore(profile.tags, slotTags, name)
    if (weight > 0) list.push({ name, weight })
  }
  return list.sort((a, b) => b.weight - a.weight)
}

export const getSingerMinScore = (rawSinger?: string | null, slot: RoamTimeSlot = getCurrentTimeSlot()): number => {
  const singers = splitSingers(rawSinger)
  if (!singers.length) return 0
  const slotSingers = profile.slots[slot].singers
  let minScore = Infinity
  for (const s of singers) {
    const blended = getBlendedScore(profile.singers, slotSingers, s)
    const rawGlobal = profile.singers[s] ?? 0
    const score = Math.min(blended, rawGlobal)
    if (score < minScore) minScore = score
  }
  return minScore === Infinity ? 0 : minScore
}

export const getSingerAffinityScore = (rawSinger?: string | null, slot: RoamTimeSlot = getCurrentTimeSlot()): number => {
  const singers = splitSingers(rawSinger)
  if (!singers.length) return 0
  const slotSingers = profile.slots[slot].singers
  let maxScore = -Infinity
  for (const s of singers) {
    const blended = getBlendedScore(profile.singers, slotSingers, s)
    if (blended > maxScore) maxScore = blended
  }
  return maxScore === -Infinity ? 0 : maxScore
}

export const getTagScore = (tag: string, slot: RoamTimeSlot = getCurrentTimeSlot()): number => {
  return getBlendedScore(profile.tags, profile.slots[slot].tags, tag)
}

export const getProfileSnapshot = (): RoamProfileData => profile

export const syncColdStartIfNeeded = async(force = false) => {
  await ensureProfileLoaded()

  const now = Date.now()
  const positiveSingerCount = Object.values(profile.singers).filter(v => v > 0).length
  const shouldSync = force ||
    profile.coldStartSyncedAt === 0 ||
    (positiveSingerCount < 5 && now - profile.coldStartSyncedAt > COLD_START_INTERVAL_MS)

  if (!shouldSync) return

  const isFirstSync = profile.coldStartSyncedAt === 0

  try {
    const [loveList, defaultList, userLists] = await Promise.all([
      getListMusics(LIST_IDS.LOVE).catch(() => [] as LX.Music.MusicInfo[]),
      getListMusics(LIST_IDS.DEFAULT).catch(() => [] as LX.Music.MusicInfo[]),
      getUserLists().catch(() => [] as LX.List.UserListInfo[]),
    ])

    const userMusicLists = await Promise.all(
      userLists.map(async u => getListMusics(u.id).catch(() => [] as LX.Music.MusicInfo[])),
    )

    const loveSingerBonus: Record<string, number> = {}
    const normalSingerBonus: Record<string, number> = {}
    const tagBonus: Record<string, number> = {}

    for (const song of loveList) {
      for (const singer of splitSingers(song.singer)) {
        loveSingerBonus[singer] = Math.min(16, (loveSingerBonus[singer] ?? 0) + 4)
      }
      for (const tag of inferMusicTags(song)) {
        tagBonus[tag] = Math.min(14, (tagBonus[tag] ?? 0) + 1.2)
      }
    }

    const normalSongs: LX.Music.MusicInfo[] = [...defaultList]
    for (const list of userMusicLists) {
      for (const song of list) normalSongs.push(song)
    }

    for (const song of normalSongs) {
      for (const singer of splitSingers(song.singer)) {
        normalSingerBonus[singer] = Math.min(10, (normalSingerBonus[singer] ?? 0) + 2)
      }
      for (const tag of inferMusicTags(song)) {
        tagBonus[tag] = Math.min(14, (tagBonus[tag] ?? 0) + 0.6)
      }
    }

    const allSingers = new Set([...Object.keys(loveSingerBonus), ...Object.keys(normalSingerBonus)])
    for (const singer of allSingers) {
      const bonus = (loveSingerBonus[singer] ?? 0) + (normalSingerBonus[singer] ?? 0)
      if (bonus <= 0) continue
      const current = profile.singers[singer] ?? 0
      if (current < 0) continue
      const next = isFirstSync
        ? clamp(current + bonus, SINGER_MIN, SINGER_MAX)
        : clamp(Math.max(current, bonus), SINGER_MIN, SINGER_MAX)
      profile.singers[singer] = roundScore(next)
    }

    for (const [tag, bonus] of Object.entries(tagBonus)) {
      if (bonus <= 0) continue
      const current = profile.tags[tag] ?? 0
      if (current < 0) continue
      const next = isFirstSync
        ? clamp(current + bonus, TAG_MIN, TAG_MAX)
        : clamp(Math.max(current, bonus), TAG_MIN, TAG_MAX)
      profile.tags[tag] = roundScore(next)
    }

    profile.coldStartSyncedAt = now
    profile.updatedAt = now
    saveProfileDebounced()
  } catch (err) {
    console.log('[roam] cold start sync failed:', err)
  }
}

const applyDelta = (
  map: Record<string, number>,
  keys: string[],
  delta: number,
  min: number,
  max: number,
) => {
  if (!delta || !keys.length) return
  for (const key of keys) {
    if (!key) continue
    const next = roundScore(clamp((map[key] ?? 0) + delta, min, max))
    map[key] = next
  }
}

/* eslint-disable @typescript-eslint/no-dynamic-delete */
const applyBucketDecay = (bucket: RoamProfileBucket) => {
  for (const [key, val] of Object.entries(bucket.singers)) {
    const decayed = roundScore(val * DECAY_FACTOR)
    if (Math.abs(decayed) < DECAY_PRUNE_THRESHOLD) {
      delete bucket.singers[key]
    } else {
      bucket.singers[key] = decayed
    }
  }
  for (const [key, val] of Object.entries(bucket.tags)) {
    const decayed = roundScore(val * DECAY_FACTOR)
    if (Math.abs(decayed) < DECAY_PRUNE_THRESHOLD) {
      delete bucket.tags[key]
    } else {
      bucket.tags[key] = decayed
    }
  }
}

const applyTimeDecay = () => {
  applyBucketDecay(profile)
  applyBucketDecay(profile.slots.day)
  applyBucketDecay(profile.slots.evening)
  applyBucketDecay(profile.slots.night)
}

export const applyHighPositiveLoveBonus = (musicInfo: LX.Music.MusicInfo, meta?: RoamTrackMeta) => {
  const singers = splitSingers(musicInfo.singer)
  const tagSet = new Set<string>(inferMusicTags(musicInfo))
  if (meta?.tag) tagSet.add(meta.tag)
  const tags = Array.from(tagSet)
  const slot = getCurrentTimeSlot()

  applyDelta(profile.slots[slot].singers, singers, 6.0 * 0.7, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.singers, singers, 6.0 * 0.3, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.slots[slot].tags, tags, 4.0 * 0.7, TAG_MIN, TAG_MAX)
  applyDelta(profile.tags, tags, 4.0 * 0.3, TAG_MIN, TAG_MAX)

  const fp = getMusicFingerprint(musicInfo)
  delete profile.quickSkipStreak[musicInfo.id]
  if (fp.length > 1) delete profile.quickSkipStreak[fp]

  profile.updatedAt = Date.now()
  saveProfileDebounced()
}

export interface FeedbackSettlementParams {
  musicInfo: LX.Music.MusicInfo
  playedSec: number
  durationSec: number
  endedNaturally: boolean
  hadError: boolean
  manualSkip: boolean
  newlyLoved?: boolean
  isReplay?: boolean
  isDisliked?: boolean
  meta?: RoamTrackMeta
}

export const settleTrackFeedback = (params: FeedbackSettlementParams) => {
  const {
    musicInfo,
    playedSec,
    durationSec,
    endedNaturally,
    hadError,
    manualSkip,
    newlyLoved = false,
    isReplay = false,
    isDisliked = false,
    meta,
  } = params

  if (hadError && playedSec < 5) return

  const singers = splitSingers(musicInfo.singer)
  const tagSet = new Set<string>(inferMusicTags(musicInfo))
  if (meta?.tag) tagSet.add(meta.tag)
  const tags = Array.from(tagSet)
  const fp = getMusicFingerprint(musicInfo)
  const now = Date.now()
  const isUnfamiliarTrack = meta?.channel !== 'nostalgia' && meta?.channel !== 'familiar'

  let singerDelta = 0
  let tagDelta = 0

  if (isDisliked) {
    singerDelta = -8.0
    tagDelta = -3.5
    recordHistory(musicInfo)
    if (isUnfamiliarTrack) {
      consecutiveNewQuickSkips += 1
      consecutiveNewFullListens = 0
    }
    delete profile.quickSkipStreak[musicInfo.id]
    if (fp.length > 1) delete profile.quickSkipStreak[fp]
  } else {
    const ratio = durationSec > 0 ? playedSec / durationSec : 0
    if (endedNaturally || (durationSec > 0 && ratio >= 0.85)) {
      singerDelta = 3.2
      tagDelta = 2.5
      profile.totalListened += 1
      if (isUnfamiliarTrack) {
        consecutiveNewQuickSkips = 0
        consecutiveNewFullListens += 1
      }
      delete profile.quickSkipStreak[musicInfo.id]
      if (fp.length > 1) delete profile.quickSkipStreak[fp]
    } else if ((durationSec > 0 && ratio >= 0.5) || playedSec >= 90) {
      singerDelta = 1.8
      tagDelta = 1.5
      if (isUnfamiliarTrack) {
        consecutiveNewQuickSkips = 0
      }
      delete profile.quickSkipStreak[musicInfo.id]
      if (fp.length > 1) delete profile.quickSkipStreak[fp]
    } else if (manualSkip && playedSec < 15) {
      singerDelta = -3.0
      tagDelta = -2.0
      if (isUnfamiliarTrack) {
        consecutiveNewQuickSkips += 1
        consecutiveNewFullListens = 0
      }
      const streakKey = fp.length > 1 ? fp : musicInfo.id
      const nextStreak = (profile.quickSkipStreak[streakKey] ?? 0) + 1
      if (nextStreak >= 2) {
        const until = now + SNOOZE_DURATION_MS
        if (musicInfo.id) profile.snoozedUntil[musicInfo.id] = until
        if (fp.length > 1) profile.snoozedUntil[fp] = until
        delete profile.quickSkipStreak[streakKey]
      } else {
        profile.quickSkipStreak[streakKey] = nextStreak
      }
    } else if (playedSec >= 15 && playedSec < 75 && (durationSec <= 0 || ratio < 0.45)) {
      singerDelta = -0.4
      tagDelta = -0.3
    }

    if (newlyLoved || isReplay) {
      singerDelta += 6.0
      tagDelta += 4.0
      consecutiveNewQuickSkips = 0
      delete profile.quickSkipStreak[musicInfo.id]
      if (fp.length > 1) delete profile.quickSkipStreak[fp]
    }
  }

  const slot = getCurrentTimeSlot()
  applyDelta(profile.slots[slot].singers, singers, singerDelta * 0.7, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.singers, singers, singerDelta * 0.3, SINGER_MIN, SINGER_MAX)
  applyDelta(profile.slots[slot].tags, tags, tagDelta * 0.7, TAG_MIN, TAG_MAX)
  applyDelta(profile.tags, tags, tagDelta * 0.3, TAG_MIN, TAG_MAX)

  profile.settledCount = (profile.settledCount ?? 0) + 1
  if (profile.settledCount % DECAY_EVERY_N === 0) {
    applyTimeDecay()
  }

  profile.updatedAt = now
  saveProfileDebounced()
}
/* eslint-enable @typescript-eslint/no-dynamic-delete */

export const getProfileSummaryText = (): string => {
  const slot = getCurrentTimeSlot()
  const slotLabel = getTimeSlotLabel(slot)
  const topSingers = getPositiveSingers(slot).slice(0, 3).map(s => s.name)
  const topTags = getPositiveTags(slot).slice(0, 3).map(t => t.name)

  if (!topSingers.length && !topTags.length) {
    return `🎲 [${slotLabel}] 漫游探索中，多听几首我就能摸清你的口味啦`
  }

  const singerStr = topSingers.length ? topSingers.join('、') : '探索中'
  const tagStr = topTags.length ? topTags.join('、') : '探索中'
  return `🎯 [${slotLabel}] 已学习 ${profile.totalListened} 首 | 偏爱歌手: ${singerStr} | 偏爱风格: ${tagStr}`
}
