const STORAGE_PREFIX = 'lx_roam_desktop_'

export const getData = async<T>(key: string): Promise<T | null> => {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${key}`)
    if (!raw) return null
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export const saveData = async(key: string, value: unknown): Promise<void> => {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${key}`, JSON.stringify(value))
  } catch {
    // 忽略配额或序列化异常
  }
}
