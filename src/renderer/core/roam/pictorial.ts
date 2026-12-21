import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { reactive } from '@common/utils/vueTools'
import { musicInfo as playerMusicInfo } from '@renderer/store/player/state'
import { httpFetch } from '@renderer/utils/request'
import { getData, saveData } from './storage'
import { toast } from './toast'
import type { PictorialMode } from './types'

const PICTORIAL_MODE_KEY = '@roam_pictorial_mode_v2'

const PICTORIAL_MODE_ORDER: PictorialMode[] = ['balanced', 'anime', 'landscape', 'cover']

const PICTORIAL_MODE_LABELS: Record<PictorialMode, string> = {
  balanced: '均衡画报（二次元+风景）',
  anime: '纯二次元画报',
  landscape: '纯自然风景画报',
  cover: '专辑封面毛玻璃',
}

const ADESK_ANIME_CAT = '4e4d610cdf714d2966000003'
const ADESK_LANDSCAPE_CATS = ['4e4d610cdf714d2966000000', '4e4d610cdf714d2966000002']

const RECENT_URL_LIMIT = 35
const FETCH_TIMEOUT_MS = 5000

export const pictorialState = reactive<{
  mode: PictorialMode
  activeUrl: string | null
}>({
  mode: 'balanced',
  activeUrl: null,
})

let modeLoaded = false
let lastBalancedCategory: 'anime' | 'landscape' = Math.random() < 0.5 ? 'anime' : 'landscape'
let saveWallpaperPromise: Promise<void> | null = null

const animePool: string[] = []
const landscapePool: string[] = []
const recentUrls: string[] = []

export const getPictorialModeLabel = (mode: PictorialMode = pictorialState.mode): string => PICTORIAL_MODE_LABELS[mode]

export const ensurePictorialModeLoaded = async(): Promise<PictorialMode> => {
  if (modeLoaded) return pictorialState.mode
  modeLoaded = true
  try {
    const saved = await getData<PictorialMode>(PICTORIAL_MODE_KEY)
    if (saved && PICTORIAL_MODE_ORDER.includes(saved)) {
      pictorialState.mode = saved
    }
  } catch {
    // 保持默认 balanced
  }
  return pictorialState.mode
}

export const cyclePictorialMode = () => {
  const idx = PICTORIAL_MODE_ORDER.indexOf(pictorialState.mode)
  const next = PICTORIAL_MODE_ORDER[(idx + 1) % PICTORIAL_MODE_ORDER.length]
  pictorialState.mode = next
  void saveData(PICTORIAL_MODE_KEY, next).catch(() => {})
  toast(`画报模式：${PICTORIAL_MODE_LABELS[next]}`)
}

export const setActivePictorialUrl = (url: string | null) => {
  pictorialState.activeUrl = url
}

const withTimeout = async<T>(promise: Promise<T>, ms = FETCH_TIMEOUT_MS): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('pictorial timeout'))
    }, ms)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const recordUsedUrl = (url: string) => {
  recentUrls.push(url)
  while (recentUrls.length > RECENT_URL_LIMIT) {
    recentUrls.shift()
  }
}

const fetchAdeskWidescreenPool = async(catId: string): Promise<string[]> => {
  const skip = Math.floor(Math.random() * 12) * 30
  const url = `http://service.picasso.adesk.com/v1/wallpaper/category/${catId}/wallpaper?limit=30&order=hot&skip=${skip}`
  const req = httpFetch(url, {
    method: 'get',
    headers: {
      'User-Agent': 'picasso,170,windows',
    },
  })
  const { statusCode, body } = await withTimeout((req as unknown as { promise: Promise<{ statusCode: number, body: any }> }).promise, 5000)
  if (statusCode !== 200 || !Array.isArray(body?.res?.wallpaper)) return []

  const urls: string[] = []
  for (const item of body.res.wallpaper) {
    const imgUrl: string = item?.wp || item?.img || ''
    if (imgUrl && /^https?:\/\//i.test(imgUrl)) {
      urls.push(imgUrl)
    }
  }
  return urls
}

const buildRedirectFallbackUrl = (category: 'anime' | 'landscape'): string => {
  const seed = `${Date.now()}_${Math.floor(Math.random() * 100000)}`
  if (category === 'anime') {
    return `https://t.alcy.cc/pc?r=${seed}`
  }
  const landscapeMirrors = [
    `https://t.alcy.cc/fj?r=${seed}`,
    `https://bing.img.run/rand_1920x1080.php?r=${seed}`,
    `https://bing.img.run/1920x1080.php?r=${seed}`,
  ]
  return landscapeMirrors[Math.floor(Math.random() * landscapeMirrors.length)]
}

const popFromCategoryPool = async(category: 'anime' | 'landscape'): Promise<string> => {
  const pool = category === 'anime' ? animePool : landscapePool
  if (pool.length < 4) {
    try {
      const catId = category === 'anime'
        ? ADESK_ANIME_CAT
        : ADESK_LANDSCAPE_CATS[Math.floor(Math.random() * ADESK_LANDSCAPE_CATS.length)]
      const fresh = await fetchAdeskWidescreenPool(catId)
      for (const u of fresh) {
        if (!pool.includes(u) && !recentUrls.includes(u)) {
          pool.push(u)
        }
      }
    } catch {
      // 降级直连随机横屏图源
    }
  }

  if (pool.length > 0) {
    const idx = Math.floor(Math.random() * pool.length)
    const [picked] = pool.splice(idx, 1)
    if (picked) {
      recordUsedUrl(picked)
      return picked
    }
  }

  return buildRedirectFallbackUrl(category)
}

export const prefetchImageWithTimeout = async(url: string, timeoutMs = 5000): Promise<boolean> => {
  if (!url) return false
  const loadTask = new Promise<boolean>((resolve) => {
    const img = new window.Image()
    img.onload = () => {
      resolve(true)
    }
    img.onerror = () => {
      resolve(false)
    }
    img.src = url
  })
  try {
    return await withTimeout(loadTask, timeoutMs)
  } catch {
    return false
  }
}

export const resolveNextPictorialUrl = async(mode: PictorialMode = pictorialState.mode): Promise<string | null> => {
  if (mode === 'cover') return null

  let category: 'anime' | 'landscape'
  if (mode === 'balanced') {
    category = lastBalancedCategory === 'anime' ? 'landscape' : 'anime'
    lastBalancedCategory = category
  } else {
    category = mode
  }

  const primaryUrl = await popFromCategoryPool(category)
  if (await prefetchImageWithTimeout(primaryUrl, 5000)) {
    return primaryUrl
  }

  const fallbackUrl = buildRedirectFallbackUrl(category)
  if (await prefetchImageWithTimeout(fallbackUrl, 5000)) {
    return fallbackUrl
  }

  const secondaryFallback = category === 'anime'
    ? `https://t.alcy.cc/moe?r=${Date.now()}`
    : `https://bing.img.run/1920x1080.php?r=${Date.now()}`
  if (await prefetchImageWithTimeout(secondaryFallback, 4500)) {
    return secondaryFallback
  }

  return null
}

export const saveCurrentPictorialToGallery = async() => {
  if (saveWallpaperPromise) return saveWallpaperPromise
  const targetUrl = pictorialState.activeUrl ?? playerMusicInfo.pic ?? null
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    toast('当前没有可保存的高清画报')
    return
  }

  const task = (async() => {
    try {
      const dir = path.join(os.homedir(), 'Pictures', 'LXMusicRoam')
      await fs.promises.mkdir(dir, { recursive: true })
      const filePath = path.join(dir, `roam_${Date.now()}.jpg`)

      const resp = await withTimeout(window.fetch(targetUrl), 15000)
      if (!resp.ok) {
        toast('保存画报失败，请稍后重试')
        return
      }
      const arrBuf = await resp.arrayBuffer()
      if (!arrBuf.byteLength) {
        toast('保存画报失败，图片数据为空')
        return
      }
      await fs.promises.writeFile(filePath, Buffer.from(arrBuf))
      toast('✨ 高清画报已保存至 Pictures/LXMusicRoam', 'long')
    } catch (err) {
      console.log('[roam] save wallpaper failed:', err)
      toast('保存画报失败，请检查网络或磁盘权限')
    }
  })()

  saveWallpaperPromise = task
  await task.finally(() => {
    if (saveWallpaperPromise === task) saveWallpaperPromise = null
  })
}
