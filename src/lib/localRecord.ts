import { isTauri } from './platform'
import { tauriStorage } from './tauriStorage'

// 更新检查、公告等只属于本机的记录：网页版用 localStorage，客户端用 SQLite kv；两者都不在设置中，不会进入备份 ZIP
export function readLocal(key: string) {
  try {
    if (isTauri) return tauriStorage.getItem(key) as string | null
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeLocal(key: string, value: string) {
  try {
    if (isTauri) tauriStorage.setItem(key, value)
    else if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch (err) {
    console.warn(`保存本地记录失败（${key}）：`, err)
  }
}
