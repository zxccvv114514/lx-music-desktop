<template>
  <div :class="$style.overlayRoot">
    <!-- 常规模式下右上角悬浮画报/壁纸/净空工具胶囊 -->
    <div v-if="!roamState.blankFrameMode" :class="[$style.floatingTools, { [$style.leftTools]: isControlLeft }]">
      <button
        v-if="!roamState.active"
        type="button"
        :class="$style.toolBtn"
        title="开启全网漫游 FM"
        @click.stop="toggleRoam"
      >
        📻 开启漫游
      </button>
      <button
        type="button"
        :class="$style.toolBtn"
        :title="`切换背景画报模式（当前：${modeLabel}）`"
        @click.stop="cyclePictorialMode"
      >
        🎨 {{ shortModeLabel }}
      </button>
      <button
        type="button"
        :class="$style.toolBtn"
        title="保存当前高清无字画报至系统图片目录 (Pictures/LXMusicRoam)"
        @click.stop="handleSaveWallpaper"
      >
        ⬇ 存壁纸
      </button>
      <button
        type="button"
        :class="$style.toolBtn"
        title="进入桌面净空画框摆台模式（单击空白处亦可恢复）"
        @click.stop="toggleBlankFrameMode"
      >
        🖼️ 净空画框
      </button>
    </div>

    <!-- 双击红心绽放动效 -->
    <transition name="roam-heart">
      <div v-if="showHeart" :key="heartBurstKey" :class="$style.heartBurst" aria-hidden="true">
        ❤️
      </div>
    </transition>

    <!-- 净空画框桌面摆台模式 -->
    <div
      v-if="roamState.blankFrameMode"
      :class="$style.blankFrame"
      @click="handleBlankFrameClick"
      @dblclick.stop="emit('doubleLove')"
    >
      <div :class="$style.clockBox">
        <div :class="$style.clockTime">{{ clockTime }}</div>
        <div :class="$style.clockSub">
          <span>{{ clockDate }}</span>
          <span v-if="weatherState.label"> · {{ weatherState.label }}</span>
        </div>
        <div v-if="musicInfo.name" :class="$style.nowPlayingWhisper">
          ♪ {{ musicInfo.name }} — {{ musicInfo.singer }}
        </div>
      </div>

      <div :class="$style.focusCenter">
        <div v-if="prevLineText" :class="$style.focusNearLine">{{ prevLineText }}</div>
        <div :class="$style.focusActiveLine">{{ activeLineText }}</div>
        <div v-if="activeTransText" :class="$style.focusTransLine">{{ activeTransText }}</div>
        <div v-if="nextLineText" :class="$style.focusNearLine">{{ nextLineText }}</div>

        <div :class="$style.blankCommentWrap" @click.stop>
          <GodCommentCard />
        </div>
      </div>

      <div :class="$style.cornerActions" @click.stop>
        <button
          type="button"
          :class="$style.cornerBtn"
          title="保存高清无字画报原图"
          @click="handleSaveWallpaper"
        >
          ⬇ 保存原图
        </button>
        <button
          type="button"
          :class="$style.cornerBtn"
          title="退出净空画框模式"
          @click="setBlankFrameMode(false)"
        >
          退出净空
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from '@common/utils/vueTools'
import {
  roamState,
  setBlankFrameMode,
  toggleBlankFrameMode,
  toggleRoam,
} from '@renderer/core/roam'
import {
  cyclePictorialMode,
  getPictorialModeLabel,
  pictorialState,
  saveCurrentPictorialToGallery,
} from '@renderer/core/roam/pictorial'
import { weatherState } from '@renderer/core/roam/weather'
import { lyric } from '@renderer/store/player/lyric'
import { musicInfo } from '@renderer/store/player/state'
import { appSetting } from '@renderer/store/setting'
import GodCommentCard from './GodCommentCard.vue'

const props = defineProps<{
  heartBurstKey: number
}>()

const emit = defineEmits<{
  doubleLove: []
}>()

const WEEK_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const nowDate = ref(new Date())
const showHeart = ref(false)
let clockTimer: ReturnType<typeof setInterval> | null = null
let heartTimer: ReturnType<typeof setTimeout> | null = null
let clickTimer: ReturnType<typeof setTimeout> | null = null

const isControlLeft = computed(() => appSetting['common.controlBtnPosition'] === 'left')

const modeLabel = computed(() => getPictorialModeLabel(pictorialState.mode))

const shortModeLabel = computed(() => {
  switch (pictorialState.mode) {
    case 'balanced': return '均衡画报'
    case 'anime': return '纯二次元'
    case 'landscape': return '纯风景'
    case 'cover': return '封面毛玻璃'
  }
})

const pad2 = (n: number) => String(n).padStart(2, '0')

const clockTime = computed(() => {
  const d = nowDate.value
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
})

const clockDate = computed(() => {
  const d = nowDate.value
  return `${pad2(d.getMonth() + 1)}月${pad2(d.getDate())}日 ${WEEK_NAMES[d.getDay()]}`
})

const prevLineText = computed(() => {
  const idx = lyric.line
  if (idx <= 0 || !lyric.lines.length) return ''
  return lyric.lines[idx - 1]?.text ?? ''
})

const activeLineText = computed(() => {
  const idx = lyric.line
  if (!lyric.lines.length) return musicInfo.name ? `${musicInfo.name} - ${musicInfo.singer}` : '漫游电台播放中...'
  if (idx < 0) return lyric.lines[0]?.text ?? ''
  return lyric.lines[idx]?.text ?? ''
})

const activeTransText = computed(() => {
  const idx = lyric.line
  if (idx < 0 || !lyric.lines.length) return ''
  const ext = lyric.lines[idx]?.extendedLyrics
  return Array.isArray(ext) && ext.length ? ext[0] : ''
})

const nextLineText = computed(() => {
  const idx = lyric.line
  if (idx < 0 || idx + 1 >= lyric.lines.length) return ''
  return lyric.lines[idx + 1]?.text ?? ''
})

const handleSaveWallpaper = () => {
  void saveCurrentPictorialToGallery()
}

const handleBlankFrameClick = () => {
  if (clickTimer) clearTimeout(clickTimer)
  clickTimer = setTimeout(() => {
    clickTimer = null
    setBlankFrameMode(false)
  }, 240)
}

const handleKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && roamState.blankFrameMode) {
    setBlankFrameMode(false)
  }
}

watch(() => props.heartBurstKey, (val) => {
  if (!val) return
  if (clickTimer) {
    clearTimeout(clickTimer)
    clickTimer = null
  }
  showHeart.value = true
  if (heartTimer) clearTimeout(heartTimer)
  heartTimer = setTimeout(() => {
    showHeart.value = false
  }, 820)
})

onMounted(() => {
  clockTimer = setInterval(() => {
    nowDate.value = new Date()
  }, 15000)
  window.addEventListener('keydown', handleKeyDown)
})

onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer)
  if (heartTimer) clearTimeout(heartTimer)
  if (clickTimer) clearTimeout(clickTimer)
  window.removeEventListener('keydown', handleKeyDown)
})
</script>

<style lang="less" module>
.overlayRoot {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 6;
}

.floatingTools {
  position: absolute;
  top: 8px;
  left: 28px;
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: auto;
  -webkit-app-region: no-drag;

  &.leftTools {
    left: auto;
    right: 28px;
  }
}

.toolBtn {
  height: 26px;
  padding: 0 11px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background-color: rgba(14, 19, 30, 0.48);
  backdrop-filter: blur(12px);
  color: rgba(255, 255, 255, 0.88);
  font-size: 11.5px;
  cursor: pointer;
  outline: none;
  transition: all 0.2s ease;

  &:hover {
    background-color: rgba(24, 32, 48, 0.76);
    border-color: rgba(255, 255, 255, 0.38);
    color: #ffffff;
  }
}

.heartBurst {
  position: absolute;
  top: 46%;
  left: 50%;
  transform: translate(-50%, -50%);
  font-size: 74px;
  filter: drop-shadow(0 8px 26px rgba(244, 63, 94, 0.65));
  animation: heartPop 0.82s cubic-bezier(0.18, 0.89, 0.32, 1.28) forwards;
  pointer-events: none;
}

.blankFrame {
  position: absolute;
  inset: 0;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 36px 46px 32px;
  cursor: pointer;
}

.clockBox {
  align-self: flex-start;
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.65);
}

.clockTime {
  font-size: 56px;
  font-weight: 200;
  letter-spacing: 2px;
  line-height: 1.05;
  color: rgba(255, 255, 255, 0.95);
  font-variant-numeric: tabular-nums;
}

.clockSub {
  margin-top: 6px;
  font-size: 13.5px;
  color: rgba(255, 255, 255, 0.76);
}

.nowPlayingWhisper {
  margin-top: 8px;
  font-size: 12.5px;
  color: rgba(255, 255, 255, 0.62);
}

.focusCenter {
  align-self: center;
  width: min(760px, 88%);
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  margin-bottom: 18px;
}

.focusNearLine {
  font-size: 15px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.45);
  text-shadow: 0 1px 8px rgba(0, 0, 0, 0.55);
  margin: 4px 0;
}

.focusActiveLine {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.45;
  color: #ffffff;
  text-shadow: 0 2px 16px rgba(0, 0, 0, 0.78);
  margin: 6px 0;
}

.focusTransLine {
  font-size: 16px;
  line-height: 1.45;
  color: rgba(255, 255, 255, 0.78);
  text-shadow: 0 1px 10px rgba(0, 0, 0, 0.65);
  margin-bottom: 4px;
}

.blankCommentWrap {
  margin-top: 14px;
  display: flex;
  justify-content: center;
}

.cornerActions {
  position: absolute;
  right: 28px;
  bottom: 24px;
  display: flex;
  gap: 8px;
  opacity: 0.48;
  transition: opacity 0.22s ease;

  &:hover {
    opacity: 0.96;
  }
}

.cornerBtn {
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background-color: rgba(12, 16, 26, 0.55);
  backdrop-filter: blur(10px);
  color: rgba(255, 255, 255, 0.9);
  font-size: 12px;
  cursor: pointer;
  outline: none;
}

@keyframes heartPop {
  0% {
    transform: translate(-50%, -50%) scale(0.35);
    opacity: 0;
  }
  28% {
    transform: translate(-50%, -50%) scale(1.18);
    opacity: 1;
  }
  65% {
    transform: translate(-50%, -58%) scale(1);
    opacity: 0.95;
  }
  100% {
    transform: translate(-50%, -72%) scale(1.12);
    opacity: 0;
  }
}
</style>
