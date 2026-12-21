<template>
  <div :class="$style.wrap">
    <button
      type="button"
      :class="[$style.roamBtn, { [$style.active]: roamState.active, [$style.loading]: roamState.loading }]"
      :aria-label="tipText"
      @click="handleToggle"
      @contextmenu.prevent="handleShowProfile"
    >
      <span :class="$style.dot" />
      <span :class="$style.label">{{ btnLabel }}</span>
    </button>
    <button
      v-if="roamState.active && !isShowPlayerDetail"
      type="button"
      :class="$style.radioViewBtn"
      aria-label="打开全屏沉浸私人电台"
      @click="openImmersiveRadio"
    >
      电台页
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from '@common/utils/vueTools'
import { roamState, showRoamProfileToast, toggleRoam } from '@renderer/core/roam'
import { setShowPlayerDetail } from '@renderer/store/player/action'
import { isShowPlayerDetail, playMusicInfo } from '@renderer/store/player/state'

const btnLabel = computed(() => {
  if (roamState.loading) return '漫游连接中...'
  return roamState.active ? '漫游FM · 开启中' : '漫游FM'
})

const tipText = computed(() => {
  return roamState.active
    ? '左键关闭漫游 FM | 右键查看口味学习画像'
    : '左键开启全网漫游 FM V3 | 右键查看口味学习画像'
})

const handleToggle = () => {
  toggleRoam()
}

const handleShowProfile = () => {
  showRoamProfileToast()
}

const openImmersiveRadio = () => {
  if (playMusicInfo.musicInfo) {
    setShowPlayerDetail(true)
  }
}
</script>

<style lang="less" module>
@import '@renderer/assets/styles/layout.less';

.wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: 10px;
  margin-right: auto;
  -webkit-app-region: no-drag;
}

.roamBtn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--color-primary-light-400-alpha-400, rgba(120, 140, 160, 0.28));
  background-color: var(--color-primary-light-900-alpha-300, rgba(120, 140, 160, 0.12));
  color: var(--color-font);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  outline: none;
  transition: all 0.22s ease;

  &:hover {
    opacity: 0.92;
    transform: translateY(-0.5px);
  }

  &.loading {
    opacity: 0.72;
    cursor: wait;
  }

  &.active {
    background-color: var(--color-primary);
    border-color: var(--color-primary);
    color: #ffffff;
    box-shadow: 0 2px 10px var(--color-primary-alpha-500, rgba(0, 0, 0, 0.18));

    .dot {
      background-color: #ffffff;
      box-shadow: 0 0 6px rgba(255, 255, 255, 0.9);
      animation: roamPulse 1.8s ease-in-out infinite;
    }
  }
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--color-primary);
  transition: background-color 0.2s ease;
}

.label {
  line-height: 1;
  white-space: nowrap;
}

.radioViewBtn {
  height: 24px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--color-primary-alpha-500, rgba(120, 140, 160, 0.3));
  background: transparent;
  color: var(--color-primary);
  font-size: 11.5px;
  cursor: pointer;
  outline: none;
  transition: all 0.2s ease;

  &:hover {
    background-color: var(--color-primary-light-600-alpha-700, rgba(120, 140, 160, 0.15));
  }
}

@keyframes roamPulse {
  0%, 100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(1.35);
    opacity: 0.65;
  }
}
</style>
