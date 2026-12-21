import { reactive } from '@common/utils/vueTools'
import type { RoamStatus } from './types'

type PlayMethod = LX.AppSetting['player.togglePlayMethod']

export interface RoamRuntimeState extends RoamStatus {
  savedPlayMethod: PlayMethod | null
  metaVersion: number
}

export const roamState = reactive<RoamRuntimeState>({
  active: false,
  loading: false,
  savedPlayMethod: null,
  lockedTag: null,
  lockedSeedSong: null,
  autoLaunch: true,
  blankFrameMode: false,
  metaVersion: 0,
})

export const notifyRoamMetaChanged = () => {
  roamState.metaVersion += 1
}

export const setRoamStatus = (partial: Partial<RoamStatus>) => {
  if (partial.active !== undefined) roamState.active = partial.active
  if (partial.loading !== undefined) roamState.loading = partial.loading
  if (partial.lockedTag !== undefined) roamState.lockedTag = partial.lockedTag
  if (partial.lockedSeedSong !== undefined) roamState.lockedSeedSong = partial.lockedSeedSong
  if (partial.autoLaunch !== undefined) roamState.autoLaunch = partial.autoLaunch
  if (partial.blankFrameMode !== undefined) roamState.blankFrameMode = partial.blankFrameMode
}

export const setSavedPlayMethod = (method: PlayMethod | null) => {
  roamState.savedPlayMethod = method
}

export const toggleBlankFrameMode = () => {
  roamState.blankFrameMode = !roamState.blankFrameMode
}

export const setBlankFrameMode = (val: boolean) => {
  roamState.blankFrameMode = val
}
