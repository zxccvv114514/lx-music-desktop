<template>
  <div v-if="roamState.active" :class="$style.pillRow">
    <button
      type="button"
      :class="[$style.pill, { [$style.locked]: isLocked }]"
      aria-label="左键锁定/解锁当前曲风 | 右键查看口味画像"
      @click.stop="handleLockToggle"
      @contextmenu.stop.prevent="handleProfileToast"
    >
      <span>{{ pillText }}</span>
    </button>
    <span v-if="weatherState.label" :class="$style.weatherBadge">{{ weatherState.label }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from '@common/utils/vueTools'
import {
  roamState,
  showRoamProfileToast,
  toggleLockCurrentStyle,
} from '@renderer/core/roam'
import { formatTrackReasonText, getTrackMeta } from '@renderer/core/roam/profile'
import { weatherState } from '@renderer/core/roam/weather'
import { musicInfo } from '@renderer/store/player/state'

const isLocked = computed(() => Boolean(roamState.lockedTag) || Boolean(roamState.lockedSeedSong))

const pillText = computed(() => {
  // 读取 metaVersion 以触发响应式更新
  const _ver = roamState.metaVersion
  void _ver

  if (isLocked.value) {
    const label = roamState.lockedTag ?? (roamState.lockedSeedSong ? `相似《${roamState.lockedSeedSong.name.slice(0, 8)}》` : '当前风格')
    return `🔒 已锁定 · ${label}（点击解锁）`
  }

  const curId = musicInfo.id
  if (!curId) return '📻 全网漫游 FM'
  return formatTrackReasonText(getTrackMeta(curId))
})

const handleLockToggle = () => {
  void toggleLockCurrentStyle()
}

const handleProfileToast = () => {
  showRoamProfileToast()
}
</script>

<style lang="less" module>
.pillRow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}

.pill {
  display: inline-flex;
  align-items: center;
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background-color: rgba(18, 24, 36, 0.56);
  backdrop-filter: blur(12px);
  color: rgba(255, 255, 255, 0.94);
  font-size: 12px;
  line-height: 1.3;
  cursor: pointer;
  outline: none;
  transition: all 0.22s ease;

  &:hover {
    background-color: rgba(28, 38, 56, 0.75);
    border-color: rgba(255, 255, 255, 0.38);
  }

  &.locked {
    background-color: rgba(245, 158, 11, 0.28);
    border-color: rgba(251, 191, 36, 0.65);
    color: #fef3c7;
  }
}

.weatherBadge {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  background-color: rgba(15, 20, 30, 0.42);
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: rgba(255, 255, 255, 0.78);
  font-size: 11.5px;
  line-height: 1.3;
}
</style>
