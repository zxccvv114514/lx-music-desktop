import { LIST_IDS } from '@common/constants'
import { getMusicUrl } from '@renderer/core/music/online'
import { getListMusicsFromCache, removeListMusics } from '@renderer/store/list/action'
import { playMusicInfo } from '@renderer/store/player/state'
import { recordHistory } from './profile'
import { roamState } from './state'

const PRELOAD_DELAY_MS = 1500
const STAGGER_MS = 600
const PRELOAD_AHEAD_COUNT = 2

let delayTimer: ReturnType<typeof setTimeout> | null = null
let runToken = 0
const inFlightIds = new Set<string>()
let onDeadLinkClearedCb: (() => void) | null = null

export const setPreloaderDeadLinkCallback = (cb: () => void) => {
  onDeadLinkClearedCb = cb
}

export const cancelRoamPreload = () => {
  runToken += 1
  if (delayTimer != null) {
    clearTimeout(delayTimer)
    delayTimer = null
  }
}

const sleepMs = async(ms: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, ms)
})

export const preloadSingleTrack = async(
  song: LX.Music.MusicInfoOnline,
  token = runToken,
): Promise<boolean> => {
  if (!song?.id || inFlightIds.has(song.id)) return true
  inFlightIds.add(song.id)
  try {
    const url = await getMusicUrl({
      musicInfo: song,
      isRefresh: false,
      allowToggleSource: true,
    })
    if (url) return true
    throw new Error('empty music url')
  } catch {
    if (token !== runToken || !roamState.active) return false
    if (playMusicInfo.musicInfo?.id === song.id) return false

    recordHistory(song)
    try {
      await removeListMusics({ listId: LIST_IDS.TEMP, ids: [song.id] })
    } catch {
      // 忽略并发移除异常
    }
    if (onDeadLinkClearedCb) onDeadLinkClearedCb()
    return false
  } finally {
    inFlightIds.delete(song.id)
  }
}

export const schedulePreloadNextTwo = (activeMusicId: string) => {
  cancelRoamPreload()
  if (!roamState.active || !activeMusicId) return
  const token = runToken

  delayTimer = setTimeout(() => {
    delayTimer = null
    if (token !== runToken || !roamState.active) return
    if (playMusicInfo.musicInfo?.id !== activeMusicId) return

    void (async() => {
      const tempList = getListMusicsFromCache(LIST_IDS.TEMP)
      if (!tempList.length) return
      const curIdx = tempList.findIndex(m => m.id === activeMusicId)
      if (curIdx < 0) return

      const candidates = tempList
        .slice(curIdx + 1, curIdx + 1 + PRELOAD_AHEAD_COUNT)
        .filter((m): m is LX.Music.MusicInfoOnline => m.source !== 'local')

      for (let i = 0; i < candidates.length; i++) {
        if (token !== runToken || !roamState.active) return
        if (i > 0) await sleepMs(STAGGER_MS)
        if (token !== runToken || !roamState.active) return
        await preloadSingleTrack(candidates[i], token)
      }
    })()
  }, PRELOAD_DELAY_MS)
}
