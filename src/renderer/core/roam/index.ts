import { LIST_IDS } from '@common/constants'
import { watch } from '@common/utils/vueTools'
import { getMusicUrl } from '@renderer/core/music/online'
import { getOtherSource } from '@renderer/core/music/utils'
import { dislikeMusic, play, playList, playNext, stop } from '@renderer/core/player'
import { setCurrentTime, setResource } from '@renderer/plugins/player'
import {
  addListMusics,
  getListMusics,
  getListMusicsFromCache,
  overwriteListMusics,
  setTempList,
} from '@renderer/store/list/action'
import {
  clearPlayedList,
  setShowPlayerDetail,
  updatePlayIndex,
} from '@renderer/store/player/action'
import { playProgress } from '@renderer/store/player/playProgress'
import { isPlay, playInfo, playMusicInfo } from '@renderer/store/player/state'
import { appSetting, updateSetting } from '@renderer/store/setting'
import { getPlayInfo } from '@renderer/utils/ipc'
import { initAudioFade } from './audioFade'
import { ensureFamiliarPoolSynced } from './familiarPool'
import { ensurePictorialModeLoaded } from './pictorial'
import {
  cancelRoamPreload,
  preloadSingleTrack,
  schedulePreloadNextTwo,
  setPreloaderDeadLinkCallback,
} from './preloader'
import {
  applyHighPositiveLoveBonus,
  ensureProfileLoaded,
  getProfileSummaryText,
  getTrackMeta,
  inferMusicTags,
  recordHistory,
  recordRecentSinger,
  settleTrackFeedback,
  setTrackMeta,
  sharesAnyArtist,
  syncColdStartIfNeeded,
  syncRecentSingersFromQueue,
} from './profile'
import { parseIntervalToSeconds, recallBatch, recallSimilarBatch } from './recall'
import { roamState, setBlankFrameMode, setRoamStatus, setSavedPlayMethod } from './state'
import { getData, saveData } from './storage'
import { toast } from './toast'
import { startWeatherAutoRefresh } from './weather'

const AUTO_LAUNCH_STORAGE_KEY = '@roam_auto_launch_v2'
const USER_API_WAIT_TIMEOUT_MS = 3000
const MIN_BUFFER_AHEAD = 6
const TARGET_BUFFER_AHEAD = 14
const INITIAL_BATCH_SIZE = 10
const ERROR_SKIP_DELAY_MS = 1500
const MID_SONG_STALL_WATCHDOG_MS = 20000
const MAX_CONSECUTIVE_ERRORS = 5

interface TrackSession {
  musicInfo: LX.Music.MusicInfo
  durationSec: number
  startedPlayingAt: number | null
  accumulatedPlayMs: number
  maxReportedProgressSec: number
  endedNaturally: boolean
  hadError: boolean
  isDisliked: boolean
  wasInLoveAtStart: boolean
  loveBonusApplied: boolean
  similarPursuitTriggered: boolean
  durationVerified: boolean
  trialSwapAttempted: boolean
  settled: boolean
}

let inited = false
let isStartingRoam = false
let refillPromise: Promise<void> | null = null
let currentSession: TrackSession | null = null
let consecutiveErrors = 0
let lastErrorCountedId: string | null = null
let errorSkipTimer: ReturnType<typeof setTimeout> | null = null

const unwrapMusicInfo = (info: LX.Music.MusicInfo | LX.Download.ListItem | null): LX.Music.MusicInfo | null => {
  if (!info) return null
  return 'progress' in info ? info.metadata.musicInfo : info
}

const clearErrorSkipTimer = () => {
  if (errorSkipTimer != null) {
    clearTimeout(errorSkipTimer)
    errorSkipTimer = null
  }
}

const getSessionPlayedSec = (session: TrackSession): number => {
  const runningMs = session.startedPlayingAt != null ? Math.max(0, Date.now() - session.startedPlayingAt) : 0
  const wallSec = (session.accumulatedPlayMs + runningMs) / 1000
  return Math.max(wallSec, session.maxReportedProgressSec)
}

const flushPlayingSegment = (session: TrackSession) => {
  if (session.startedPlayingAt != null) {
    session.accumulatedPlayMs += Math.max(0, Date.now() - session.startedPlayingAt)
    session.startedPlayingAt = null
  }
}

const isMusicInLoveList = (musicId: string): boolean => {
  return getListMusicsFromCache(LIST_IDS.LOVE).some(m => m.id === musicId)
}

const waitForUserApiReady = async(timeoutMs = USER_API_WAIT_TIMEOUT_MS): Promise<void> => {
  if (window.lx.apiInitPromise[1]) return
  await new Promise<void>((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    void window.lx.apiInitPromise[0].then(finish).catch(finish)
  })
}

const insertSongsAfterCurrent = async(songs: LX.Music.MusicInfoOnline[], preloadFirst = true) => {
  if (!songs.length || !roamState.active) return
  if (playInfo.playerListId !== LIST_IDS.TEMP) return

  const tempList = [...getListMusicsFromCache(LIST_IDS.TEMP)]
  const curId = playMusicInfo.musicInfo?.id
  let idx = playInfo.playerPlayIndex
  if (curId && tempList[idx]?.id !== curId) {
    idx = tempList.findIndex(m => m.id === curId)
  }
  const existingIds = new Set(tempList.map(m => m.id))
  const insertPos = idx >= 0 ? idx + 1 : tempList.length
  const prevSong = tempList[insertPos - 1]
  const nextNeighbor = tempList[insertPos]

  const uniqueSongs: LX.Music.MusicInfoOnline[] = []
  let prevSinger = prevSong?.singer
  for (const s of songs) {
    if (existingIds.has(s.id)) continue
    if (prevSinger && sharesAnyArtist(s.singer, prevSinger)) continue
    uniqueSongs.push(s)
    prevSinger = s.singer
  }
  if (!uniqueSongs.length) return
  if (nextNeighbor && sharesAnyArtist(uniqueSongs[uniqueSongs.length - 1].singer, nextNeighbor.singer)) {
    if (uniqueSongs.length === 1) return
    uniqueSongs.pop()
  }

  const nextList = [
    ...tempList.slice(0, insertPos),
    ...uniqueSongs,
    ...tempList.slice(insertPos),
  ]
  await overwriteListMusics({ listId: LIST_IDS.TEMP, musicInfos: nextList })
  clearPlayedList()
  updatePlayIndex()

  if (preloadFirst && uniqueSongs[0]) {
    void preloadSingleTrack(uniqueSongs[0])
  }
}

const mixSimilarIntoBuffer = async(seedMusic: LX.Music.MusicInfo, count = 2, jumpToNext = false) => {
  if (!roamState.active) return
  try {
    const tempList = getListMusicsFromCache(LIST_IDS.TEMP)
    const excludeIds = new Set(tempList.map(m => m.id))
    const curId = playMusicInfo.musicInfo?.id
    const idx = curId ? tempList.findIndex(m => m.id === curId) : -1

    syncRecentSingersFromQueue(tempList)

    const adjacentSingers: Array<string | undefined> = [
      seedMusic.singer,
      jumpToNext ? tempList[idx + 1]?.singer : tempList[tempList.length - 1]?.singer,
    ]

    const similarCandidates = await recallSimilarBatch(seedMusic, count, excludeIds, adjacentSingers)
    if (!similarCandidates.length || !roamState.active) return

    for (const item of similarCandidates) {
      setTrackMeta(item.musicInfo.id, item.meta)
    }

    if (jumpToNext) {
      await insertSongsAfterCurrent(similarCandidates.map(c => c.musicInfo), true)
    } else {
      const tailSinger = tempList[tempList.length - 1]?.singer
      const safeTailSongs: LX.Music.MusicInfoOnline[] = []
      let lastS = tailSinger
      for (const c of similarCandidates) {
        if (lastS && sharesAnyArtist(c.musicInfo.singer, lastS)) continue
        safeTailSongs.push(c.musicInfo)
        lastS = c.musicInfo.singer
      }
      if (safeTailSongs.length) {
        await addListMusics(LIST_IDS.TEMP, safeTailSongs, 'bottom')
      }
    }
  } catch (err) {
    console.log('[roam] similar recall failed:', err)
  }
}

const tryRescueTruncatedTrialTrack = async(session: TrackSession) => {
  if (session.trialSwapAttempted || session.musicInfo.source === 'local') return
  session.trialSwapAttempted = true
  const targetId = session.musicInfo.id

  try {
    const others = await getOtherSource(session.musicInfo)
    for (const alt of others) {
      if (alt.source === session.musicInfo.source) continue
      if (!roamState.active || playMusicInfo.musicInfo?.id !== targetId) return
      const url = await getMusicUrl({
        musicInfo: alt,
        isRefresh: true,
        allowToggleSource: false,
      }).catch(() => '')
      if (url && roamState.active && playMusicInfo.musicInfo?.id === targetId) {
        const resumeAt = playProgress.nowPlayTime
        setResource(url)
        if (resumeAt > 0.5) {
          setTimeout(() => {
            if (playMusicInfo.musicInfo?.id === targetId) setCurrentTime(resumeAt)
          }, 300)
        }
        return
      }
    }
    if (roamState.active && playMusicInfo.musicInfo?.id === targetId && playProgress.nowPlayTime < 8) {
      session.hadError = true
      void playNext(true)
    }
  } catch {
    // 忽略换源异常
  }
}

const settleSession = (session: TrackSession | null, options: { manualSkip: boolean, isReplay?: boolean }) => {
  if (!session || session.settled) return
  flushPlayingSegment(session)
  session.settled = true

  const playedSec = getSessionPlayedSec(session)
  const newlyLoved = !session.wasInLoveAtStart && !session.loveBonusApplied && isMusicInLoveList(session.musicInfo.id)
  const ratio = session.durationSec > 0 ? playedSec / session.durationSec : 0
  const finishedWell = session.endedNaturally || (session.durationSec > 0 && ratio >= 0.85)

  settleTrackFeedback({
    musicInfo: session.musicInfo,
    playedSec,
    durationSec: session.durationSec,
    endedNaturally: session.endedNaturally,
    hadError: session.hadError,
    manualSkip: options.manualSkip,
    newlyLoved,
    isReplay: options.isReplay ?? false,
    isDisliked: session.isDisliked,
    meta: getTrackMeta(session.musicInfo.id),
  })

  if (finishedWell && !session.isDisliked && !session.hadError && roamState.active) {
    void mixSimilarIntoBuffer(session.musicInfo, 2, false)
  }
}

const createSessionForCurrentTrack = (musicInfo: LX.Music.MusicInfo): TrackSession => {
  recordHistory(musicInfo)
  recordRecentSinger(musicInfo.singer)
  return {
    musicInfo,
    durationSec: parseIntervalToSeconds(musicInfo.interval),
    startedPlayingAt: null,
    accumulatedPlayMs: 0,
    maxReportedProgressSec: 0,
    endedNaturally: false,
    hadError: false,
    isDisliked: false,
    wasInLoveAtStart: isMusicInLoveList(musicInfo.id),
    loveBonusApplied: false,
    similarPursuitTriggered: false,
    durationVerified: false,
    trialSwapAttempted: false,
    settled: false,
  }
}

const getRemainingAheadCount = (): number => {
  const tempList = getListMusicsFromCache(LIST_IDS.TEMP)
  if (!tempList.length) return 0
  const curId = playMusicInfo.musicInfo?.id
  let idx = playInfo.playerPlayIndex
  if (curId && tempList[idx]?.id !== curId) {
    idx = tempList.findIndex(m => m.id === curId)
  }
  if (idx < 0) return tempList.length
  return Math.max(0, tempList.length - 1 - idx)
}

const ensureRoamBuffer = async() => {
  if (!roamState.active || refillPromise) return
  const remaining = getRemainingAheadCount()
  if (remaining >= MIN_BUFFER_AHEAD) return

  const task = (async() => {
    try {
      const tempList = getListMusicsFromCache(LIST_IDS.TEMP)
      syncRecentSingersFromQueue(tempList)

      const excludeIds = new Set(tempList.map(m => m.id))
      const prevTailSinger = tempList[tempList.length - 1]?.singer ?? null
      const needCount = Math.max(INITIAL_BATCH_SIZE, TARGET_BUFFER_AHEAD - remaining)
      const candidates = await recallBatch(needCount, {
        excludeIds,
        lockedTag: roamState.lockedTag,
        lockedSeedSong: roamState.lockedSeedSong,
        prevTailSinger,
      })
      if (!roamState.active || playInfo.playerListId !== LIST_IDS.TEMP) return
      if (!candidates.length) return

      const latestTemp = getListMusicsFromCache(LIST_IDS.TEMP)
      let currentTailSinger = latestTemp[latestTemp.length - 1]?.singer
      const safeToAppend: LX.Music.MusicInfoOnline[] = []
      for (const item of candidates) {
        if (currentTailSinger && sharesAnyArtist(item.musicInfo.singer, currentTailSinger)) continue
        setTrackMeta(item.musicInfo.id, item.meta)
        safeToAppend.push(item.musicInfo)
        currentTailSinger = item.musicInfo.singer
      }
      if (!safeToAppend.length) return

      await addListMusics(LIST_IDS.TEMP, safeToAppend, 'bottom')
    } catch (err) {
      console.log('[roam] refill buffer failed:', err)
    }
  })()

  refillPromise = task
  await task.finally(() => {
    if (refillPromise === task) refillPromise = null
  })
}

const switchPlayMethodForRoam = () => {
  const curMethod = appSetting['player.togglePlayMethod']
  if (curMethod === 'random' || curMethod === 'singleLoop' || curMethod === 'none') {
    setSavedPlayMethod(curMethod)
    updateSetting({ 'player.togglePlayMethod': 'listLoop' })
  } else {
    setSavedPlayMethod(null)
  }
}

const restorePlayMethodIfNeeded = () => {
  if (roamState.savedPlayMethod) {
    updateSetting({ 'player.togglePlayMethod': roamState.savedPlayMethod })
    setSavedPlayMethod(null)
  }
}

export const stopRoam = (silent = false) => {
  if (!roamState.active && !roamState.loading) return
  clearErrorSkipTimer()
  cancelRoamPreload()

  if (currentSession && !currentSession.settled) {
    settleSession(currentSession, { manualSkip: false })
  }
  currentSession = null
  consecutiveErrors = 0
  lastErrorCountedId = null

  restorePlayMethodIfNeeded()
  setBlankFrameMode(false)
  setRoamStatus({
    active: false,
    loading: false,
    lockedTag: null,
    lockedSeedSong: null,
  })

  if (!silent) {
    toast('已退出漫游 FM')
  }
}

export const startRoam = async(silentStartToast = false): Promise<boolean> => {
  if (roamState.loading) return false
  setRoamStatus({ loading: true })
  if (!silentStartToast) toast('正在开启全网漫游 FM...')

  try {
    await ensureProfileLoaded()
    void ensureFamiliarPoolSynced()
    await syncColdStartIfNeeded()
    await waitForUserApiReady()

    const firstBatch = await recallBatch(INITIAL_BATCH_SIZE, {
      lockedTag: roamState.lockedTag,
      lockedSeedSong: roamState.lockedSeedSong,
    })
    if (!firstBatch.length) {
      setRoamStatus({ loading: false, active: false })
      toast('获取漫游歌曲失败，请检查网络')
      return false
    }

    switchPlayMethodForRoam()

    for (const item of firstBatch) {
      setTrackMeta(item.musicInfo.id, item.meta)
    }

    clearErrorSkipTimer()
    cancelRoamPreload()
    consecutiveErrors = 0
    lastErrorCountedId = null
    currentSession = null

    isStartingRoam = true
    setRoamStatus({ active: true, loading: false })

    await setTempList('roam_fm', firstBatch.map(item => item.musicInfo))
    clearPlayedList()
    playList(LIST_IDS.TEMP, 0)
  } catch (err) {
    console.log('[roam] start failed:', err)
    restorePlayMethodIfNeeded()
    setRoamStatus({ active: false, loading: false })
    toast('获取漫游歌曲失败，请检查网络')
    return false
  } finally {
    isStartingRoam = false
  }

  void ensureRoamBuffer()
  return true
}

export const autoLaunchRoamOnStartup = async(): Promise<boolean> => {
  await ensureProfileLoaded()
  void ensureFamiliarPoolSynced()
  if (!roamState.autoLaunch) return false

  await waitForUserApiReady()
  await syncColdStartIfNeeded()

  try {
    const [tempList, savedPlayInfo] = await Promise.all([
      getListMusics(LIST_IDS.TEMP).catch(() => [] as LX.Music.MusicInfo[]),
      getPlayInfo().catch(() => null),
    ])

    if (tempList.length > 0 && savedPlayInfo?.listId === LIST_IDS.TEMP) {
      const targetIndex = savedPlayInfo.index >= 0 && savedPlayInfo.index < tempList.length
        ? savedPlayInfo.index
        : 0
      const targetMusic = tempList[targetIndex]

      syncRecentSingersFromQueue(tempList)

      switchPlayMethodForRoam()
      clearErrorSkipTimer()
      consecutiveErrors = 0
      lastErrorCountedId = null
      setRoamStatus({ active: true, loading: false })

      const alreadyRestored = playMusicInfo.listId === LIST_IDS.TEMP &&
        playMusicInfo.musicInfo?.id === targetMusic.id

      if (alreadyRestored) {
        currentSession = createSessionForCurrentTrack(targetMusic)
        play()
      } else {
        isStartingRoam = true
        try {
          playList(LIST_IDS.TEMP, targetIndex)
          if (savedPlayInfo.time > 0) {
            setTimeout(() => {
              window.app_event.setProgress(savedPlayInfo.time, savedPlayInfo.maxTime)
            }, 600)
          }
        } finally {
          isStartingRoam = false
        }
      }

      setTimeout(() => {
        if (roamState.active && playMusicInfo.musicInfo) {
          setShowPlayerDetail(true)
        }
      }, 350)

      void ensureRoamBuffer()
      return true
    }
  } catch (err) {
    console.log('[roam] resume failed, fallback to fresh start:', err)
  }

  const started = await startRoam(true)
  if (started) {
    setTimeout(() => {
      if (roamState.active && playMusicInfo.musicInfo) {
        setShowPlayerDetail(true)
      }
    }, 350)
  }
  return started
}

export const isAutoLaunchEnabled = (): boolean => roamState.autoLaunch

export const setAutoLaunchRoam = async(enabled: boolean) => {
  setRoamStatus({ autoLaunch: enabled })
  await saveData(AUTO_LAUNCH_STORAGE_KEY, enabled).catch(() => {})
}

export const toggleRoam = () => {
  if (roamState.loading) return
  if (roamState.active) {
    stopRoam(false)
  } else {
    void startRoam().then(ok => {
      if (ok) setShowPlayerDetail(true)
    })
  }
}

export const toggleLockCurrentStyle = async() => {
  if (!roamState.active) return

  if (Boolean(roamState.lockedTag) || Boolean(roamState.lockedSeedSong)) {
    setRoamStatus({ lockedTag: null, lockedSeedSong: null })
    toast('🔓 已恢复黄金配比混推')
    return
  }

  const curMusic = unwrapMusicInfo(playMusicInfo.musicInfo)
  if (!curMusic || curMusic.source === 'local') return

  const meta = getTrackMeta(curMusic.id)
  const inferredTags = inferMusicTags(curMusic)
  const targetTag = meta?.tag ?? inferredTags[0] ?? null
  const label = targetTag ?? `相似《${curMusic.name.slice(0, 8)}》`

  setRoamStatus({
    lockedTag: targetTag,
    lockedSeedSong: curMusic,
  })
  toast(`🔒 已锁定 · ${label}（点击解锁）`)

  try {
    const tempList = getListMusicsFromCache(LIST_IDS.TEMP)
    let idx = playInfo.playerPlayIndex
    if (tempList[idx]?.id !== curMusic.id) {
      idx = tempList.findIndex(m => m.id === curMusic.id)
    }
    const kept = idx >= 0 ? tempList.slice(0, idx + 1) : tempList
    syncRecentSingersFromQueue(kept)

    const excludeIds = new Set(kept.map(m => m.id))
    const freshLocked = await recallBatch(INITIAL_BATCH_SIZE, {
      excludeIds,
      lockedTag: targetTag,
      lockedSeedSong: curMusic,
      prevTailSinger: curMusic.singer,
    })
    if (!roamState.active || (!roamState.lockedTag && !roamState.lockedSeedSong)) return
    if (!freshLocked.length) return

    for (const item of freshLocked) {
      setTrackMeta(item.musicInfo.id, item.meta)
    }
    await overwriteListMusics({
      listId: LIST_IDS.TEMP,
      musicInfos: [
        ...kept,
        ...freshLocked.map(c => c.musicInfo),
      ],
    })
    clearPlayedList()
    updatePlayIndex()
    schedulePreloadNextTwo(curMusic.id)
  } catch (err) {
    console.log('[roam] lock style replace queue failed:', err)
  }
}

export const handleRoamLoveTriggered = (musicInfo: LX.Music.MusicInfo) => {
  if (!roamState.active || musicInfo.source === 'local') return

  if (currentSession && currentSession.musicInfo.id === musicInfo.id) {
    if (!currentSession.loveBonusApplied) {
      currentSession.loveBonusApplied = true
      applyHighPositiveLoveBonus(musicInfo, getTrackMeta(musicInfo.id))
    }
    if (!currentSession.similarPursuitTriggered) {
      currentSession.similarPursuitTriggered = true
      void mixSimilarIntoBuffer(musicInfo, 2, true)
    }
    return
  }

  applyHighPositiveLoveBonus(musicInfo, getTrackMeta(musicInfo.id))
  void mixSimilarIntoBuffer(musicInfo, 2, true)
}

export const dislikeCurrentRoamMusic = async() => {
  const musicInfo = unwrapMusicInfo(playMusicInfo.musicInfo)
  if (!musicInfo) return

  await ensureProfileLoaded()

  if (currentSession && currentSession.musicInfo.id === musicInfo.id) {
    currentSession.isDisliked = true
    currentSession.settled = true
    flushPlayingSegment(currentSession)
  }

  settleTrackFeedback({
    musicInfo,
    playedSec: 0,
    durationSec: 0,
    endedNaturally: false,
    hadError: false,
    manualSkip: true,
    isDisliked: true,
    meta: getTrackMeta(musicInfo.id),
  })

  toast('已减少此类推荐')
  await dislikeMusic()
}

export const showRoamProfileToast = () => {
  void ensureProfileLoaded().then(() => {
    toast(getProfileSummaryText(), 'long')
  })
}

const handlePlayStart = () => {
  if (!roamState.active || !currentSession) return
  if (currentSession.startedPlayingAt == null) {
    currentSession.startedPlayingAt = Date.now()
  }
  consecutiveErrors = 0
  lastErrorCountedId = null
  clearErrorSkipTimer()
  schedulePreloadNextTwo(currentSession.musicInfo.id)
}

const handlePlayPauseOrStop = () => {
  if (!currentSession) return
  flushPlayingSegment(currentSession)
}

const handlePlayerEnded = () => {
  if (!roamState.active || !currentSession) return
  flushPlayingSegment(currentSession)
  currentSession.endedNaturally = true
}

const handleProgressTick = () => {
  if (!roamState.active || !currentSession) return
  const activeId = playMusicInfo.musicInfo?.id
  if (!activeId || activeId !== currentSession.musicInfo.id) return

  if (playProgress.nowPlayTime > currentSession.maxReportedProgressSec) {
    currentSession.maxReportedProgressSec = playProgress.nowPlayTime
  }
  if (playProgress.maxPlayTime > 0) {
    if (currentSession.durationSec <= 0) {
      currentSession.durationSec = playProgress.maxPlayTime
    }
    if (!currentSession.durationVerified) {
      currentSession.durationVerified = true
      const expectedSec = parseIntervalToSeconds(currentSession.musicInfo.interval)
      if (expectedSec >= 110 && playProgress.maxPlayTime >= 15 && playProgress.maxPlayTime <= 68) {
        void tryRescueTruncatedTrialTrack(currentSession)
      }
    }
  }
  if (playProgress.nowPlayTime >= 2) {
    consecutiveErrors = 0
    lastErrorCountedId = null
    clearErrorSkipTimer()
  }
}

const handleTrackError = () => {
  if (!roamState.active) return
  const musicInfo = unwrapMusicInfo(playMusicInfo.musicInfo)
  if (!musicInfo) return

  const isCurrent = currentSession != null && currentSession.musicInfo.id === musicInfo.id
  if (isCurrent && currentSession) {
    currentSession.hadError = true
    flushPlayingSegment(currentSession)
  }

  const playedSec = isCurrent && currentSession
    ? getSessionPlayedSec(currentSession)
    : 0

  if (playedSec >= 5) {
    const stalledId = musicInfo.id
    clearErrorSkipTimer()
    errorSkipTimer = setTimeout(() => {
      errorSkipTimer = null
      if (!roamState.active) return
      if (playMusicInfo.musicInfo?.id !== stalledId) return
      if (!isPlay.value) {
        void playNext(true)
      }
    }, MID_SONG_STALL_WATCHDOG_MS)
    return
  }

  if (playedSec < 1 && lastErrorCountedId !== musicInfo.id) {
    lastErrorCountedId = musicInfo.id
    consecutiveErrors += 1
  }

  if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
    clearErrorSkipTimer()
    stopRoam(true)
    stop()
    toast('连续获取音源失败，请检查网络或前往「设置 -> 自定义源管理」导入并启用音源', 'long')
    return
  }

  const erroredId = musicInfo.id
  clearErrorSkipTimer()
  errorSkipTimer = setTimeout(() => {
    errorSkipTimer = null
    if (!roamState.active) return
    if (playMusicInfo.musicInfo?.id !== erroredId) return
    if (isPlay.value) return
    void playNext(true)
  }, ERROR_SKIP_DELAY_MS)
}

const handleMyListUpdate = (ids: string[]) => {
  if (!roamState.active || !ids.includes(LIST_IDS.LOVE)) return
  const curMusic = unwrapMusicInfo(playMusicInfo.musicInfo)
  if (!curMusic) return
  if (currentSession && currentSession.musicInfo.id === curMusic.id && !currentSession.wasInLoveAtStart) {
    if (isMusicInLoveList(curMusic.id)) {
      handleRoamLoveTriggered(curMusic)
    }
  }
}

const handleMusicToggled = () => {
  clearErrorSkipTimer()
  cancelRoamPreload()

  const nextMusicInfo = unwrapMusicInfo(playMusicInfo.musicInfo)
  const nextListId = playMusicInfo.listId

  if (currentSession && !currentSession.settled) {
    const isReplay = nextMusicInfo != null && nextMusicInfo.id === currentSession.musicInfo.id
    const manualSkip = !currentSession.endedNaturally && !currentSession.hadError && !currentSession.isDisliked && !isReplay
    settleSession(currentSession, { manualSkip, isReplay })
  }

  if (!roamState.active) {
    currentSession = null
    return
  }

  if (!isStartingRoam && nextListId !== LIST_IDS.TEMP) {
    stopRoam(true)
    return
  }

  if (!nextMusicInfo) {
    currentSession = null
    return
  }

  currentSession = createSessionForCurrentTrack(nextMusicInfo)

  if (getRemainingAheadCount() <= MIN_BUFFER_AHEAD - 1) {
    void ensureRoamBuffer()
  }
}

export const initRoam = async() => {
  await ensureProfileLoaded()
  await ensurePictorialModeLoaded()
  const savedAutoLaunch = await getData<boolean>(AUTO_LAUNCH_STORAGE_KEY).catch(() => null)
  setRoamStatus({ autoLaunch: savedAutoLaunch ?? true })
  void getListMusics(LIST_IDS.LOVE).catch(() => {})
  void ensureFamiliarPoolSynced()
  startWeatherAutoRefresh()

  if (inited) return
  inited = true

  initAudioFade()
  setPreloaderDeadLinkCallback(() => {
    void ensureRoamBuffer()
  })

  window.app_event.on('musicToggled', handleMusicToggled)
  window.app_event.on('play', handlePlayStart)
  window.app_event.on('playerPlaying', handlePlayStart)
  window.app_event.on('pause', handlePlayPauseOrStop)
  window.app_event.on('stop', handlePlayPauseOrStop)
  window.app_event.on('playerEnded', handlePlayerEnded)
  window.app_event.on('error', handleTrackError)
  window.app_event.on('playerError', handleTrackError)
  window.app_event.on('myListUpdate', handleMyListUpdate)

  watch(() => [playProgress.nowPlayTime, playProgress.maxPlayTime], handleProgressTick)
}

export { roamState, toggleBlankFrameMode, setBlankFrameMode } from './state'
export { toast as roamToast } from './toast'
