// 生视频生成前用户显式确认门控：防误触发远程计费、绑定原会话与发送者、一次性消费与 TTL 自动失效。

import { randomBytes } from 'node:crypto'

const CONFIRM_RE = /^(确认生成|确认|确定生成|批准生成|好|可以)$/
const CANCEL_RE = /^(取消生成|取消|算了|不要了)$/
const DEFAULT_TTL_MS = 5 * 60_000
const MAX_PENDING = 24

/**
 * @typedef {{
 *   id: string,
 *   chatId: string,
 *   userId: string,
 *   prompt: string,
 *   seconds?: number,
 *   expand?: boolean,
 *   provider: string,
 *   createdAt: number,
 *   expiresAt: number,
 * }} PendingVideoRequest
 * @param {{ now?: () => number, ttlMs?: number }} [opts]
 */
export function createVideoConfirmGate({ now = () => Date.now(), ttlMs = DEFAULT_TTL_MS } = {}) {
  /** @type {Map<string, PendingVideoRequest>} */
  const byId = new Map()

  function prune() {
    const t = now()
    for (const [id, item] of byId) {
      if (item.expiresAt <= t) byId.delete(id)
    }
  }

  /**
   * 创建一个待确认的视频生成任务。同一会话只保留最新一条，避免误回复放行旧指令。
   * @param {{ chatId: string, userId?: string, prompt: string, seconds?: number, expand?: boolean, provider: string }} input
   * @returns {PendingVideoRequest}
   */
  function create(input) {
    prune()
    const chatId = String(input.chatId || '')
    for (const [id, item] of byId) {
      if (item.chatId === chatId) byId.delete(id)
    }
    while (byId.size >= MAX_PENDING) {
      const oldest = byId.keys().next().value
      if (!oldest) break
      byId.delete(oldest)
    }
    const createdAt = now()
    const item = {
      id: randomBytes(4).toString('hex'),
      chatId,
      userId: String(input.userId || ''),
      prompt: String(input.prompt || ''),
      seconds: input.seconds,
      expand: input.expand,
      provider: String(input.provider || 'local'),
      createdAt,
      expiresAt: createdAt + Math.max(5000, ttlMs),
    }
    byId.set(item.id, item)
    return item
  }

  /**
   * 按确认编号一次性放行（校验会话与发送者身份匹配）。
   * @param {string} id
   * @param {{ chatId?: string, userId?: string, allowPanel?: boolean }} [actor]
   * @returns {PendingVideoRequest | null}
   */
  function confirmById(id, actor = {}) {
    prune()
    const item = byId.get(String(id || '').trim())
    if (!item) return null
    if (!actor.allowPanel) {
      if (actor.chatId && item.chatId !== actor.chatId) return null
      if (item.userId && actor.userId !== item.userId) return null
    }
    byId.delete(item.id)
    return item
  }

  /**
   * @param {string} id
   * @returns {PendingVideoRequest | null}
   */
  function cancelById(id) {
    prune()
    const key = String(id || '').trim()
    const item = byId.get(key)
    if (!item) return null
    byId.delete(key)
    return item
  }

  /**
   * 处理聊天中的确认 / 取消回复；仅当同一会话同一发送者存在待确认任务时拦截。
   * @param {string} chatId
   * @param {string} userId
   * @param {string} text
   * @returns {{ action: 'confirm' | 'cancel', item: PendingVideoRequest } | null}
   */
  function consumeReply(chatId, userId, text) {
    prune()
    const word = String(text || '').trim()
    const action = CONFIRM_RE.test(word) ? 'confirm' : CANCEL_RE.test(word) ? 'cancel' : null
    if (!action) return null
    const uid = String(userId || '')
    for (const [id, item] of byId) {
      if (item.chatId !== chatId) continue
      if (item.userId && uid !== item.userId) continue
      byId.delete(id)
      return { action, item }
    }
    return null
  }

  function list() {
    prune()
    return [...byId.values()].map((item) => ({
      id: item.id,
      chatId: item.chatId,
      prompt: item.prompt,
      seconds: item.seconds,
      provider: item.provider,
      createdAt: item.createdAt,
      expiresAt: item.expiresAt,
    }))
  }

  function clear() {
    byId.clear()
  }

  return { create, confirmById, cancelById, consumeReply, list, clear }
}
