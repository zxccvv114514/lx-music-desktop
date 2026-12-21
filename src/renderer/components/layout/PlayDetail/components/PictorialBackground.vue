<template>
  <div :class="$style.root">
    <!-- 底层专辑封面毛玻璃动态兜底 -->
    <div :class="$style.fallbackWrap">
      <img
        v-if="coverPic"
        :src="coverPic"
        :class="[$style.coverBlur, $style.kenBurnsSlow]"
        alt=""
      >
      <div v-else :class="$style.defaultGradient" />
    </div>

    <!-- 双缓冲高清横屏画报层（二次元 + 自然风景 1:1 无倾向均衡切换） -->
    <template v-if="pictorialState.mode !== 'cover'">
      <img
        v-if="slotAUrl"
        :src="slotAUrl"
        :class="[$style.pictorialImg, $style.kenBurnsA, { [$style.visible]: activeSlot === 'A' }]"
        alt=""
        @error="handleImgError('A')"
      >
      <img
        v-if="slotBUrl"
        :src="slotBUrl"
        :class="[$style.pictorialImg, $style.kenBurnsB, { [$style.visible]: activeSlot === 'B' }]"
        alt=""
        @error="handleImgError('B')"
      >
    </template>

    <!-- 柔和可读性渐变遮罩 + 深夜护眼暗角 -->
    <div :class="[$style.vignette, { [$style.lateNight]: isLateNight }]" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from '@common/utils/vueTools'
import {
  pictorialState,
  resolveNextPictorialUrl,
  setActivePictorialUrl,
} from '@renderer/core/roam/pictorial'
import { isLateNightNow } from '@renderer/core/roam/weather'
import { musicInfo } from '@renderer/store/player/state'

const ROTATE_INTERVAL_MS = 22000

const slotAUrl = ref<string | null>(null)
const slotBUrl = ref<string | null>(null)
const activeSlot = ref<'A' | 'B' | 'none'>('none')
const isLateNight = ref(isLateNightNow())

let rotateTimer: ReturnType<typeof setInterval> | null = null
let nightCheckTimer: ReturnType<typeof setInterval> | null = null
let switchToken = 0
let unmounted = false

const coverPic = computed(() => musicInfo.pic ?? '')

const loadNextPictorial = async() => {
  if (unmounted) return
  if (pictorialState.mode === 'cover') {
    activeSlot.value = 'none'
    setActivePictorialUrl(null)
    return
  }

  const token = ++switchToken
  const nextUrl = await resolveNextPictorialUrl(pictorialState.mode)
  if (unmounted || token !== switchToken) return

  if (!nextUrl) {
    activeSlot.value = 'none'
    setActivePictorialUrl(null)
    return
  }

  if (activeSlot.value === 'A') {
    slotBUrl.value = nextUrl
    activeSlot.value = 'B'
  } else {
    slotAUrl.value = nextUrl
    activeSlot.value = 'A'
  }
  setActivePictorialUrl(nextUrl)
}

const handleImgError = (slot: 'A' | 'B') => {
  if (activeSlot.value === slot) {
    activeSlot.value = 'none'
    setActivePictorialUrl(null)
  }
}

const restartRotateTimer = () => {
  if (rotateTimer) {
    clearInterval(rotateTimer)
    rotateTimer = null
  }
  if (pictorialState.mode === 'cover') return
  rotateTimer = setInterval(() => {
    void loadNextPictorial()
  }, ROTATE_INTERVAL_MS)
}

watch(() => musicInfo.id, () => {
  void loadNextPictorial()
  restartRotateTimer()
})

watch(() => pictorialState.mode, () => {
  void loadNextPictorial()
  restartRotateTimer()
})

onMounted(() => {
  unmounted = false
  void loadNextPictorial()
  restartRotateTimer()
  nightCheckTimer = setInterval(() => {
    isLateNight.value = isLateNightNow()
  }, 60000)
})

onBeforeUnmount(() => {
  unmounted = true
  switchToken += 1
  if (rotateTimer) clearInterval(rotateTimer)
  if (nightCheckTimer) clearInterval(nightCheckTimer)
})
</script>

<style lang="less" module>
.root {
  position: absolute;
  inset: 0;
  overflow: hidden;
  z-index: 0;
  pointer-events: none;
  background-color: #0d1118;
}

.fallbackWrap {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.coverBlur {
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: blur(36px) saturate(1.25) brightness(0.72);
  transform: scale(1.16);
}

.defaultGradient {
  width: 100%;
  height: 100%;
  background: radial-gradient(circle at 25% 25%, #24364d 0%, #131926 55%, #0b0e15 100%);
}

.pictorialImg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  transition: opacity 0.95s ease-in-out;
  will-change: transform, opacity;

  &.visible {
    opacity: 1;
  }
}

.kenBurnsSlow {
  animation: kenBurnsBreath 26s ease-in-out infinite alternate;
}

.kenBurnsA {
  animation: kenBurnsA 24s ease-in-out infinite alternate;
}

.kenBurnsB {
  animation: kenBurnsB 24s ease-in-out infinite alternate;
}

.vignette {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(circle at 50% 45%, rgba(10, 14, 22, 0.28) 0%, rgba(8, 11, 18, 0.66) 100%),
    linear-gradient(180deg, rgba(8, 10, 16, 0.56) 0%, rgba(10, 13, 20, 0.30) 45%, rgba(8, 10, 16, 0.76) 100%);
  transition: background-color 0.6s ease;

  &.lateNight {
    background-color: rgba(8, 10, 16, 0.30);
  }
}

@keyframes kenBurnsBreath {
  0% {
    transform: scale(1.14) translate3d(0, 0, 0);
  }
  100% {
    transform: scale(1.24) translate3d(-1.2%, -1%, 0);
  }
}

@keyframes kenBurnsA {
  0% {
    transform: scale(1.01) translate3d(0, 0, 0);
  }
  100% {
    transform: scale(1.10) translate3d(-1.4%, -1.2%, 0);
  }
}

@keyframes kenBurnsB {
  0% {
    transform: scale(1.09) translate3d(1.2%, 0.8%, 0);
  }
  100% {
    transform: scale(1.01) translate3d(-0.6%, -0.6%, 0);
  }
}
</style>
