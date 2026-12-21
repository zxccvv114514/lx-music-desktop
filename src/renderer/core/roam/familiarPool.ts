import { toNewMusicInfo } from '@renderer/utils'
import musicSdk from '@renderer/utils/musicSdk'
import { httpFetch } from '@renderer/utils/request'
import { getData, saveData } from './storage'

export const REFERENCE_TX_PLAYLIST_ID = '9825297397'
const FAMILIAR_CACHE_KEY = '@roam_familiar_pool_v3'
const FAMILIAR_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const PERSIST_SAMPLE_LIMIT = 900

/**
 * 轻量软先验标签权重（满分 50，仅在首次冷启动引导审美方向，2 次秒切即可完全推翻，绝不锁死茧房）
 */
export const SOFT_TAG_PRIORS: Record<string, number> = {
  古风: 5.6,
  国风: 5.4,
  华语经典: 5.8,
  流行: 4.8,
  欧美流行摇滚: 4.8,
  欧美: 4.4,
  粤语: 4.2,
  日系燃曲: 4.0,
  ACG: 3.8,
  日语: 3.6,
  影视原声: 3.4,
  独立乐队: 3.0,
}

/**
 * 轻量软先验种子歌手（满分 60，仅给 3.0~4.8 温和引导分，配合 weight^0.6 温度软化抽样防止霸榜）
 */
export const SOFT_SINGER_PRIORS: Record<string, number> = {
  // 国风 / 古风圈层
  银临: 4.6,
  指尖笑: 4.4,
  尹昔眠: 4.2,
  叶里: 4.0,
  五音Jw: 3.8,
  阿YueYue: 3.8,
  三无Marblue: 3.8,
  浅影阿: 3.6,
  司南: 3.5,
  陈亦洺: 3.5,
  云汐: 3.4,
  等什么君: 3.5,
  双笙: 3.3,
  河图: 3.5,
  音频怪物: 3.4,
  排骨教主: 3.3,
  李常超: 3.3,
  黄龄: 3.5,
  // 华语实力/千禧经典 & 粤语港乐
  周杰伦: 4.8,
  林俊杰: 4.6,
  陈奕迅: 4.5,
  汪苏泷: 4.0,
  李荣浩: 3.8,
  许嵩: 3.7,
  孙燕姿: 3.9,
  张杰: 3.5,
  王力宏: 3.7,
  五月天: 3.6,
  胡彦斌: 3.5,
  毛不易: 3.6,
  周深: 3.6,
  谢安琪: 3.6,
  张敬轩: 3.7,
  李克勤: 3.4,
  杨千嬅: 3.4,
  徐佳莹: 3.4,
  门尼: 3.3,
  // 欧美高燃旋律 Pop-Rock
  'Imagine Dragons': 4.4,
  'Maroon 5': 4.3,
  OneRepublic: 4.3,
  'Shawn Mendes': 3.8,
  'Charlie Puth': 3.8,
  'Fall Out Boy': 3.7,
  'The Score': 3.7,
  'Ed Sheeran': 3.6,
  'Bruno Mars': 3.6,
  KALEO: 3.3,
  // 日系 J-Pop / 燃系动漫游戏 OST
  YOASOBI: 4.2,
  米津玄師: 4.0,
  澤野弘之: 4.1,
  ヨルシカ: 3.8,
  'King Gnu': 3.6,
  'HOYO-MiX': 3.6,
  和田光司: 3.4,
  Aimer: 3.4,
  RADWIMPS: 3.4,
}

/**
 * 细分审美标签 -> 高信噪比精选歌单搜索词（含古风DJ/国风电音）
 */
export const CURATED_TAG_QUERIES: Record<string, string[]> = {
  古风: ['古风 精选 戏腔', '国风 惊艳 古风', '古风DJ 国风电音', '古风 剧情歌 唱见'],
  国风: ['国风 新歌 精选', '中国风 经典 流行', '古风DJ 节奏', '国风企划 精选'],
  华语经典: ['千禧 华语 金曲', '华语 实力派 经典', '华语 宝藏 冷门好歌', '90后 00后 华语经典'],
  粤语: ['粤语 经典 港乐', '港乐 宝藏 粤语', '新生代 港乐 粤语', '粤语 情歌 金曲'],
  欧美流行摇滚: ['欧美 燃向 Pop Rock', '欧美 流行摇滚 节奏', '游戏 燃曲 欧美', 'Imagine Dragons OneRepublic 欧美'],
  欧美: ['欧美 流行 高分精选', '欧美 抓耳 旋律', '欧美 宝藏单曲'],
  日系燃曲: ['日系 燃曲 动漫OST', '泽野弘之 燃向 日语', '日系 高燃 战斗曲', '游戏原声 日系 精选'],
  ACG: ['ACG 动漫 神曲', '二次元 燃曲 精选', '原神 绝区零 游戏音乐', 'Vocaloid 殿堂曲'],
  日语: ['J-POP 日系 精选', '日语 宝藏 好歌', 'YOASOBI 米津玄师 日系'],
  影视原声: ['影视原声 高分 OST', '电影 游戏 史诗燃曲'],
  独立乐队: ['华语 独立乐队 宝藏', '告五人 棱镜 逃跑计划 乐队', '台湾 独立乐团 精选'],
  流行: ['华语 高口碑 流行', '宝藏 流行 单曲'],
}

/**
 * 20% 品质破茧邻域桥接搜索词（半步跳出舒适圈，不踩低俗雷区）
 */
export const ADJACENT_BREAKOUT_QUERIES: Array<{ query: string, tag: string }> = [
  { query: '华语 独立乐队 宝藏', tag: '独立乐队' },
  { query: 'City Pop 复古 律动', tag: '日语' },
  { query: '欧美 Indie Pop 宝藏', tag: '欧美' },
  { query: '新生代 港乐 林家谦 张天赋', tag: '粤语' },
  { query: '古风DJ 国风电音 惊艳', tag: '古风' },
  { query: '单机游戏 神级原声 OST', tag: '影视原声' },
  { query: '华语 R&B 律动 灵魂', tag: '华语经典' },
  { query: '日系 摇滚 乐队 夜鹿', tag: '日系燃曲' },
  { query: '治愈 民谣 独立女声', tag: '独立乐队' },
]

/**
 * 榜单噪音黑名单（剔除小语种、直播喊麦、古典儿歌、纯慢摇舞曲榜等严重偏离审美的榜单）
 */
export const NOISY_BOARD_NAME_RXP = /(?:俄语|俄罗斯|越南|泰语|韩语|韩国|古典|乡村|直播|LOOK|有声|相声|儿歌|儿童|KTV|喊麦|广场舞|佛教|戏曲|Beatport|电子舞曲|DJ舞曲)/i

/**
 * 脏曲目过滤（豁免正常「古风DJ / DJ版改编」，仅拦截伴奏、卡拉OK、长篇串烧、铃声、喊麦、广场舞）
 */
export const DIRTY_SONG_TITLE_RXP = /(?:纯伴奏|伴奏版|\(伴奏\)|【伴奏】|消音伴奏|卡拉\s*ok|karaoke|instrumental|\(inst\.?\)|off\s*vocal|铃声版|手机铃声|彩铃|dj串烧|长篇串烧|慢摇串烧|车载串烧|串烧合集|喊麦|广场舞)/i

interface SavedFamiliarCache {
  updatedAt: number
  songs: LX.Music.MusicInfoOnline[]
}

let memoryFamiliarSongs: LX.Music.MusicInfoOnline[] = []
const familiarFpSet = new Set<string>()
let syncPromise: Promise<LX.Music.MusicInfoOnline[]> | null = null
let cacheLoaded = false

const makeSimpleFp = (name?: string, singer?: string): string => {
  const n = (name ?? '').toLowerCase().replace(/\s+/g, '')
  const s = (singer ?? '').split(/[、/&,&，;；|+]+/)[0]?.trim().toLowerCase().replace(/\s+/g, '') ?? ''
  return `${n}|${s}`
}

const rebuildFpSet = (songs: LX.Music.MusicInfoOnline[]) => {
  for (const s of songs) {
    const fp = makeSimpleFp(s.name, s.singer)
    if (fp.length > 1) familiarFpSet.add(fp)
  }
}

export const isInFamiliarReferencePool = (musicInfo: Pick<LX.Music.MusicInfo, 'name' | 'singer'>): boolean => {
  const fp = makeSimpleFp(musicInfo.name, musicInfo.singer)
  return fp.length > 1 && familiarFpSet.has(fp)
}

export const getFamiliarReferenceSongs = (): LX.Music.MusicInfoOnline[] => memoryFamiliarSongs

const fetchTxDissChunk = async(disstid: string, begin: number, num: number): Promise<LX.Music.MusicInfoOnline[]> => {
  const filterFn = (musicSdk as Record<string, any>).tx?.songList?.filterListDetail
  if (typeof filterFn !== 'function') return []

  const req = httpFetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
    method: 'post',
    headers: {
      Origin: 'https://y.qq.com',
      Referer: `https://y.qq.com/n/yqq/playsquare/${disstid}.html`,
    },
    body: {
      comm: {
        cv: 4747474,
        ct: 24,
        format: 'json',
        inCharset: 'utf-8',
        outCharset: 'utf-8',
        platform: 'yqq.json',
        needNewCode: 1,
        uin: 0,
      },
      req_1: {
        module: 'music.srfDissInfo.aiDissInfo',
        method: 'uniform_get_Dissinfo',
        param: {
          disstid: Number(disstid),
          userinfo: 1,
          tag: 0,
          orderlist: 1,
          song_begin: begin,
          song_num: num,
          onlysonglist: 1,
          enc_host_uin: '',
        },
      },
    },
  })

  const { statusCode, body } = await ((req as unknown as { promise: Promise<{ statusCode: number, body: any }> }).promise)
  if (statusCode !== 200 || body?.code !== 0 || body?.req_1?.code !== 0) return []
  const rawSonglist = body.req_1?.data?.songlist
  if (!Array.isArray(rawSonglist) || !rawSonglist.length) return []

  const oldList = filterFn.call((musicSdk as Record<string, any>).tx.songList, rawSonglist) as any[]
  return oldList
    .map(item => toNewMusicInfo(item) as LX.Music.MusicInfoOnline)
    .filter(item => Boolean(item?.id && item?.name && !DIRTY_SONG_TITLE_RXP.test(item.name)))
}

export const ensureFamiliarPoolSynced = async(): Promise<LX.Music.MusicInfoOnline[]> => {
  if (memoryFamiliarSongs.length > 0) return memoryFamiliarSongs
  if (syncPromise) return syncPromise

  syncPromise = (async() => {
    try {
      if (!cacheLoaded) {
        cacheLoaded = true
        const cached = await getData<SavedFamiliarCache>(FAMILIAR_CACHE_KEY).catch(() => null)
        if (cached?.songs?.length) {
          memoryFamiliarSongs = cached.songs
          rebuildFpSet(cached.songs)
          if (Date.now() - (cached.updatedAt ?? 0) < FAMILIAR_CACHE_TTL_MS) {
            void refreshFullFamiliarPoolInBackground()
            return memoryFamiliarSongs
          }
        }
      }
      await refreshFullFamiliarPoolInBackground()
    } catch {
      // 网络异常时忽略，不影响正常漫游
    } finally {
      syncPromise = null
    }
    return memoryFamiliarSongs
  })()

  return syncPromise
}

const refreshFullFamiliarPoolInBackground = async() => {
  try {
    const [c1, c2, c3] = await Promise.all([
      fetchTxDissChunk(REFERENCE_TX_PLAYLIST_ID, 0, 900).catch(() => [] as LX.Music.MusicInfoOnline[]),
      fetchTxDissChunk(REFERENCE_TX_PLAYLIST_ID, 900, 900).catch(() => [] as LX.Music.MusicInfoOnline[]),
      fetchTxDissChunk(REFERENCE_TX_PLAYLIST_ID, 1800, 900).catch(() => [] as LX.Music.MusicInfoOnline[]),
    ])
    const all = [...c1, ...c2, ...c3]
    if (!all.length) return

    const seen = new Set<string>()
    const deduped: LX.Music.MusicInfoOnline[] = []
    for (const song of all) {
      const fp = makeSimpleFp(song.name, song.singer)
      if (!fp || seen.has(fp)) continue
      seen.add(fp)
      deduped.push(song)
    }

    memoryFamiliarSongs = deduped
    rebuildFpSet(deduped)

    const shuffled = [...deduped].sort(() => Math.random() - 0.5).slice(0, PERSIST_SAMPLE_LIMIT)
    await saveData(FAMILIAR_CACHE_KEY, {
      updatedAt: Date.now(),
      songs: shuffled,
    } satisfies SavedFamiliarCache).catch(() => {})
  } catch {
    // 忽略后台更新失败
  }
}
