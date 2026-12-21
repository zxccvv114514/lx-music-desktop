import { watch } from '@common/utils/vueTools'
import { useTimeout } from '@renderer/core/player/timeoutStop'
import { isEmpty, setVolume as setAudioRuntimeVolume } from '@renderer/plugins/player'
import { volume as storeVolume } from '@renderer/store/player/volume'
import { appSetting } from '@renderer/store/setting'

const FADE_OUT_MS = 320
const FADE_IN_MS = 380
const FADE_STEPS = 10
const TIMEOUT_FADE_WINDOW_SEC = 30

let fadeTimer: ReturnType<typeof setInterval> | null = null
let fadeResolve: (() => void) | null = null
let runtimeVolume = 1
let pendingFadeIn = false
let isTimeoutFading = false
let audioFadeInited = false

const getTargetVolume = (): number => {
  const v = appSetting['player.volume']
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1
  return Math.max(0, Math.min(1, v))
}

const applyRuntimeVolume = (vol: number) => {
  const clamped = Math.max(0, Math.min(1, vol))
  runtimeVolume = clamped
  setAudioRuntimeVolume(clamped)
}

export const cancelAudioFade = () => {
  if (fadeTimer != null) {
    clearInterval(fadeTimer)
    fadeTimer = null
  }
  if (fadeResolve) {
    const resolve = fadeResolve
    fadeResolve = null
    resolve()
  }
}

export const restoreTargetVolume = () => {
  cancelAudioFade()
  isTimeoutFading = false
  applyRuntimeVolume(getTargetVolume())
}

export const fadeOutForTransition = async(durationMs = FADE_OUT_MS): Promise<void> => {
  cancelAudioFade()
  if (isEmpty()) return
  const target = getTargetVolume()
  if (target <= 0.03) return

  const startVol = Math.min(runtimeVolume > 0.03 ? runtimeVolume : target, target)
  const endVol = 0.02
  const stepMs = Math.max(20, Math.round(durationMs / FADE_STEPS))
  let step = 0

  return new Promise<void>((resolve) => {
    fadeResolve = resolve
    fadeTimer = setInterval(() => {
      step += 1
      const progress = Math.min(1, step / FADE_STEPS)
      const nextVol = startVol + (endVol - startVol) * progress
      applyRuntimeVolume(nextVol)
      if (step >= FADE_STEPS) {
        cancelAudioFade()
      }
    }, stepMs)
  })
}

export const prepareFadeIn = () => {
  cancelAudioFade()
  pendingFadeIn = true
  const target = getTargetVolume()
  if (target > 0.05) {
    applyRuntimeVolume(Math.min(0.05, target * 0.15))
  }
}

export const fadeInToTarget = (durationMs = FADE_IN_MS) => {
  if (isTimeoutFading) return
  cancelAudioFade()
  pendingFadeIn = false

  const target = getTargetVolume()
  if (target <= 0.03) {
    applyRuntimeVolume(target)
    return
  }

  const startVol = Math.min(runtimeVolume, target * 0.25)
  const stepMs = Math.max(25, Math.round(durationMs / FADE_STEPS))
  let step = 0

  applyRuntimeVolume(startVol)
  fadeTimer = setInterval(() => {
    step += 1
    const progress = Math.min(1, step / FADE_STEPS)
    const eased = 1 - Math.pow(1 - progress, 2)
    applyRuntimeVolume(startVol + (target - startVol) * eased)
    if (step >= FADE_STEPS) {
      applyRuntimeVolume(target)
      cancelAudioFade()
    }
  }, stepMs)
}

export const initAudioFade = () => {
  if (audioFadeInited) return
  audioFadeInited = true
  runtimeVolume = getTargetVolume()

  window.app_event.on('musicToggled', () => {
    if (isTimeoutFading) return
    prepareFadeIn()
  })

  window.app_event.on('playerPlaying', () => {
    if (isTimeoutFading) return
    if (pendingFadeIn || runtimeVolume < getTargetVolume() * 0.85) {
      fadeInToTarget(FADE_IN_MS)
    }
  })

  window.app_event.on('stop', () => {
    restoreTargetVolume()
  })

  watch(storeVolume, () => {
    restoreTargetVolume()
  })

  const { time } = useTimeout()
  watch(time, (remainSec) => {
    if (remainSec > 0 && remainSec <= TIMEOUT_FADE_WINDOW_SEC && !window.lx.isPlayedStop) {
      cancelAudioFade()
      isTimeoutFading = true
      const ratio = Math.max(0, Math.min(1, remainSec / TIMEOUT_FADE_WINDOW_SEC))
      applyRuntimeVolume(getTargetVolume() * ratio)
    } else if (isTimeoutFading) {
      restoreTargetVolume()
    }
  })
}
