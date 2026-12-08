// 最近图片 / 表情的短期引用：按聊天保留 6 张，重启恢复时不重置 30 分钟有效期。
import { dataDir, readJson, writeJson } from '../core/store.js'

const TTL = 30 * 60_000
const LIMIT = 6

/**
 * @typedef {{ at: number, userId: string, sticker: boolean, seg: { type: string, data: Record<string, unknown> } }} RecentMediaItem
 * @param {{ file?: string, log?: { warn: (...a: unknown[]) => void } }} [opts]
 */
export function createRecentMedia({ file = dataDir('recent-media.json'), log } = {}) {
  /** @type {Map<string, RecentMediaItem[]>} */
  const chats = new Map()
  let disposed = false

  /** @param {unknown} raw @param {number} now @returns {raw is RecentMediaItem} */
  function valid(raw, now) {
    if (!raw || typeof raw !== 'object') return false
    const item = /** @type {Record<string, unknown>} */ (raw)
    const seg = item.seg && typeof item.seg === 'object' ? /** @type {Record<string, unknown>} */ (item.seg) : null
    return typeof item.at === 'number' && Number.isFinite(item.at) && item.at > 0 && item.at <= now && now - item.at < TTL
      && typeof item.userId === 'string' && item.userId.length > 0 && typeof item.sticker === 'boolean'
      && Boolean(seg && typeof seg.type === 'string' && ['image', 'mface'].includes(seg.type) && seg.data && typeof seg.data === 'object' && !Array.isArray(seg.data))
  }

  function save() {
    try { writeJson(file, Object.fromEntries(chats)) }
    catch (error) { log?.warn('最近图片 / 表情暂存写入失败（本次仍可使用）：', error instanceof Error ? error.message : String(error)) }
  }

  /** @param {number} now */
  function prune(now) {
    let changed = false
    for (const [chatId, items] of chats) {
      const fresh = items.filter((item) => valid(item, now)).slice(-LIMIT)
      if (fresh.length !== items.length) changed = true
      if (fresh.length) chats.set(chatId, fresh)
      else { chats.delete(chatId); changed = true }
    }
    return changed
  }

  // 缺失或损坏的文件当作空缓存，不影响聊天；收到新图片时会重建。
  const raw = readJson(file, () => ({}))
  let invalid = false
  for (const [chatId, items] of Object.entries(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {})) {
    if (Array.isArray(items)) chats.set(chatId, /** @type {RecentMediaItem[]} */ (items))
    else invalid = true
  }
  if (prune(Date.now()) || invalid) save()

  return {
    /** @param {string} chatId @param {Array<Record<string, unknown>>} items */
    remember(chatId, items) {
      if (disposed || !items.length) return
      const now = Date.now()
      prune(now)
      const fresh = items.map((item) => ({ ...item, at: now })).filter((item) => valid(item, now))
      chats.set(String(chatId), [...(chats.get(String(chatId)) || []), ...fresh].slice(-LIMIT))
      save()
    },
    /** @param {string} chatId @param {string} [userId] */
    get(chatId, userId) {
      if (disposed) return []
      if (prune(Date.now())) save()
      return (chats.get(String(chatId)) || []).filter((item) => !userId || item.userId === String(userId))
    },
    dispose() {
      disposed = true
      chats.clear()
    },
  }
}
