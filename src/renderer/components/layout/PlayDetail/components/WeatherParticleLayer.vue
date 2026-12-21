<template>
  <div :class="$style.layer" aria-hidden="true">
    <span
      v-for="p in particles"
      :key="p.id"
      :class="[$style.particle, kindClass]"
      :style="p.style"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, useCssModule } from '@common/utils/vueTools'
import { weatherState } from '@renderer/core/roam/weather'

const styleMod = useCssModule()

interface ParticleSeed {
  id: number
  left: number
  top: number
  size: number
  duration: number
  delay: number
  opacity: number
}

const SEEDS: ParticleSeed[] = Array.from({ length: 16 }, (_, i) => ({
  id: i,
  left: (i * 6.3 + (i % 3) * 4.1) % 97,
  top: (i * 13.7) % 92,
  size: 3 + (i % 4) * 1.6,
  duration: 6 + (i % 5) * 2.2,
  delay: (i * 0.75) % 6,
  opacity: 0.18 + (i % 4) * 0.08,
}))

const kindClass = computed(() => {
  switch (weatherState.kind) {
    case 'rain': return styleMod.rain
    case 'snow': return styleMod.snow
    case 'night': return styleMod.night
    default: return styleMod.clear
  }
})

const particles = computed(() => {
  const kind = weatherState.kind
  return SEEDS.map(s => {
    if (kind === 'rain') {
      return {
        id: s.id,
        style: {
          left: `${s.left}%`,
          top: '-10%',
          width: '1.5px',
          height: `${18 + (s.id % 4) * 7}px`,
          opacity: String(s.opacity + 0.08),
          animationDuration: `${1.3 + (s.id % 4) * 0.25}s`,
          animationDelay: `${s.delay * 0.35}s`,
        },
      }
    }
    if (kind === 'snow') {
      return {
        id: s.id,
        style: {
          left: `${s.left}%`,
          top: '-6%',
          width: `${s.size + 1.5}px`,
          height: `${s.size + 1.5}px`,
          opacity: String(s.opacity + 0.16),
          animationDuration: `${s.duration + 3}s`,
          animationDelay: `${s.delay}s`,
        },
      }
    }
    return {
      id: s.id,
      style: {
        left: `${s.left}%`,
        top: `${s.top}%`,
        width: `${s.size}px`,
        height: `${s.size}px`,
        opacity: String(kind === 'night' ? s.opacity + 0.14 : s.opacity),
        animationDuration: `${s.duration + 2}s`,
        animationDelay: `${s.delay}s`,
      },
    }
  })
})
</script>

<style lang="less" module>
.layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 1;
}

.particle {
  position: absolute;
  display: block;
  will-change: transform, opacity;
}

.rain {
  border-radius: 2px;
  background: linear-gradient(180deg, rgba(200, 225, 255, 0), rgba(205, 230, 255, 0.7));
  animation-name: rainFall;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
}

.snow {
  border-radius: 50%;
  background-color: rgba(255, 255, 255, 0.85);
  box-shadow: 0 0 6px rgba(255, 255, 255, 0.55);
  animation-name: snowFall;
  animation-timing-function: linear;
  animation-iteration-count: infinite;
}

.night {
  border-radius: 50%;
  background-color: rgba(255, 218, 138, 0.88);
  box-shadow: 0 0 10px rgba(255, 206, 110, 0.75);
  animation-name: fireflyFloat;
  animation-timing-function: ease-in-out;
  animation-iteration-count: infinite;
  animation-direction: alternate;
}

.clear {
  border-radius: 50%;
  background-color: rgba(255, 246, 220, 0.65);
  box-shadow: 0 0 8px rgba(255, 240, 200, 0.45);
  animation-name: dustFloat;
  animation-timing-function: ease-in-out;
  animation-iteration-count: infinite;
  animation-direction: alternate;
}

@keyframes rainFall {
  0% {
    transform: translate3d(0, -5vh, 0) rotate(11deg);
  }
  100% {
    transform: translate3d(-12vh, 110vh, 0) rotate(11deg);
  }
}

@keyframes snowFall {
  0% {
    transform: translate3d(0, -5vh, 0);
  }
  50% {
    transform: translate3d(18px, 52vh, 0);
  }
  100% {
    transform: translate3d(-10px, 108vh, 0);
  }
}

@keyframes fireflyFloat {
  0% {
    transform: translate3d(0, 0, 0) scale(0.85);
    opacity: 0.16;
  }
  100% {
    transform: translate3d(16px, -22px, 0) scale(1.25);
    opacity: 0.58;
  }
}

@keyframes dustFloat {
  0% {
    transform: translate3d(0, 0, 0);
  }
  100% {
    transform: translate3d(-14px, -18px, 0);
  }
}
</style>
