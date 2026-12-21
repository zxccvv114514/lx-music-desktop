<template>
  <div v-if="currentComment" :class="$style.wrapper">
    <div
      :class="[$style.card, { [$style.fading]: isFading }]"
      title="点击展开精选神评列表"
      @click.stop="drawerVisible = true"
    >
      <p :class="$style.quote">“{{ currentComment?.text }}”</p>
      <div :class="$style.meta">
        <span>@{{ currentComment?.userName }}</span>
        <span v-if="(currentComment?.likedCount ?? 0) > 0"> · 🔥 {{ formatLikedCount(currentComment?.likedCount ?? 0) }}</span>
      </div>
    </div>

    <!-- 半屏深色毛玻璃热评抽屉 Modal -->
    <div v-if="drawerVisible" :class="$style.modalMask" @click.stop="drawerVisible = false">
      <div :class="$style.drawer" @click.stop>
        <div :class="$style.drawerHeader">
          <span :class="$style.drawerTitle">✨ 精选热门乐评（{{ allComments.length }}）</span>
          <button type="button" :class="$style.closeBtn" @click="drawerVisible = false">✕</button>
        </div>
        <div :class="['scroll', $style.drawerList]">
          <div v-for="item in allComments" :key="item.id" :class="$style.commentItem">
            <p :class="$style.itemText">{{ item.text }}</p>
            <div :class="$style.itemFooter">
              <span>@{{ item.userName }}<template v-if="item.location"> · {{ item.location }}</template></span>
              <span v-if="item.likedCount > 0">🔥 {{ formatLikedCount(item.likedCount) }}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from '@common/utils/vueTools'
import { fetchCuratedComments, formatLikedCount } from '@renderer/core/roam/comments'
import type { RoamCommentItem } from '@renderer/core/roam/types'
import { playMusicInfo } from '@renderer/store/player/state'

const ROTATE_COMMENT_MS = 15000

const cardComments = ref<RoamCommentItem[]>([])
const allComments = ref<RoamCommentItem[]>([])
const currentIndex = ref(0)
const isFading = ref(false)
const drawerVisible = ref(false)

let rotateTimer: ReturnType<typeof setInterval> | null = null
let fadeTimer: ReturnType<typeof setTimeout> | null = null
let loadToken = 0
let unmounted = false

const currentComment = computed<RoamCommentItem | null>(() => {
  if (!cardComments.value.length) return null
  return cardComments.value[currentIndex.value % cardComments.value.length] ?? null
})

const clearTimers = () => {
  if (rotateTimer) {
    clearInterval(rotateTimer)
    rotateTimer = null
  }
  if (fadeTimer) {
    clearTimeout(fadeTimer)
    fadeTimer = null
  }
}

const startRotation = () => {
  clearTimers()
  if (cardComments.value.length <= 1) return
  rotateTimer = setInterval(() => {
    isFading.value = true
    fadeTimer = setTimeout(() => {
      if (unmounted) return
      currentIndex.value = (currentIndex.value + 1) % Math.max(1, cardComments.value.length)
      isFading.value = false
    }, 260)
  }, ROTATE_COMMENT_MS)
}

const loadForCurrentSong = async() => {
  const rawInfo = playMusicInfo.musicInfo
  const target = rawInfo && 'progress' in rawInfo ? rawInfo.metadata.musicInfo : rawInfo
  const token = ++loadToken

  cardComments.value = []
  allComments.value = []
  currentIndex.value = 0
  isFading.value = false
  clearTimers()

  if (!target) return
  const res = await fetchCuratedComments(target)
  if (unmounted || token !== loadToken) return

  cardComments.value = res.cardComments
  allComments.value = res.allComments
  startRotation()
}

watch(() => playMusicInfo.musicInfo?.id, () => {
  drawerVisible.value = false
  void loadForCurrentSong()
})

onMounted(() => {
  unmounted = false
  void loadForCurrentSong()
})

onBeforeUnmount(() => {
  unmounted = true
  loadToken += 1
  clearTimers()
})
</script>

<style lang="less" module>
.wrapper {
  position: relative;
  z-index: 4;
  margin-top: 8px;
}

.card {
  max-width: 560px;
  padding: 10px 16px;
  border-radius: 14px;
  background-color: rgba(15, 20, 32, 0.54);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(14px);
  box-shadow: 0 6px 22px rgba(0, 0, 0, 0.28);
  cursor: pointer;
  opacity: 1;
  transition: opacity 0.26s ease, background-color 0.22s ease, border-color 0.22s ease;

  &:hover {
    background-color: rgba(22, 30, 46, 0.72);
    border-color: rgba(255, 255, 255, 0.28);
  }

  &.fading {
    opacity: 0;
  }
}

.quote {
  margin: 0;
  color: rgba(255, 255, 255, 0.93);
  font-size: 13px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
}

.meta {
  margin-top: 5px;
  text-align: right;
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.68);
}

.modalMask {
  position: fixed;
  inset: 0;
  background-color: rgba(4, 7, 14, 0.58);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: flex-end;
  justify-content: center;
  z-index: 90;
}

.drawer {
  width: min(680px, 92%);
  max-height: 64vh;
  margin-bottom: 24px;
  border-radius: 18px;
  background-color: rgba(16, 21, 33, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.16);
  backdrop-filter: blur(20px);
  box-shadow: 0 16px 48px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.drawerHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
}

.drawerTitle {
  color: #ffffff;
  font-size: 14px;
  font-weight: 600;
}

.closeBtn {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: none;
  background-color: rgba(255, 255, 255, 0.1);
  color: rgba(255, 255, 255, 0.85);
  cursor: pointer;
  font-size: 13px;

  &:hover {
    background-color: rgba(255, 255, 255, 0.2);
  }
}

.drawerList {
  padding: 10px 20px 18px;
  overflow-y: auto;
}

.commentItem {
  padding: 12px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);

  &:last-child {
    border-bottom: none;
  }
}

.itemText {
  margin: 0;
  color: rgba(255, 255, 255, 0.92);
  font-size: 13.5px;
  line-height: 1.6;
  user-select: text;
}

.itemFooter {
  margin-top: 6px;
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.58);
}
</style>
