// 跨平台适配器共享深模块：有界去重缓存、私聊/群白名单门控、Token 并发刷新缓存、媒体读取与标准入站消息构造。

import { existsSync, readFileSync } from 'node:fs'
import { chatIdOf } from '../ids.js'
import { assertPublicUrl, readResponseBytes } from '../../core/net.js'
import { redact } from '../../core/redact.js'

const MAX_INBOUND_MEDIA_BYTES = 20 * 1024 * 1024

/**
 * 统一对异常消息进行密钥脱敏。
 * @param {unknown} err
 */
export const errMsg = (err) => redact(err instanceof Error ? err.message : String(err))

/**
 * 校验 WebSocket 连接地址格式，拒绝非 ws:/wss: 协议与内嵌认证凭据。
 * @param {string} rawUrl
 * @param {string} [label]
 */
export function assertSafeWsUrl(rawUrl, label = 'WebSocket') {
  const u = URL.parse(String(rawUrl || '').trim())
  if (!u || !['ws:', 'wss:'].includes(u.protocol)) throw new Error(`${label} 地址必须是 ws:// 或 wss://`)
  if (u.username || u.password) throw new Error(`拒绝在 ${label} URL 中内嵌认证凭据`)
  return u.toString()
}

/**
 * 统一 SSRF 门控、禁止重定向、有限时长与有限体积的远程媒体下载。
 * @param {string} url
 * @param {{
 *   fetchImpl?: typeof globalThis.fetch,
 *   checkPublicUrl?: typeof assertPublicUrl,
 *   timeoutMs?: number,
 *   maxBytes?: number,
 *   label?: string,
 * }} [opts]
 */
export async function fetchPublicMedia(url, opts = {}) {
  const {
    fetchImpl = globalThis.fetch,
    checkPublicUrl = assertPublicUrl,
    timeoutMs = 15_000,
    maxBytes = MAX_INBOUND_MEDIA_BYTES,
    label = '远程媒体',
  } = opts
  await checkPublicUrl(url)
  const res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
  if (!res.ok) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`拉取${label}失败（HTTP ${res.status}）`)
  }
  const buffer = await readResponseBytes(res, maxBytes, `${label}体积超过上限`)
  const mime = String(res.headers?.get?.('content-type') || 'application/octet-stream').split(';')[0].trim()
  return { buffer, mime }
}

/**
 * 有界 LRU + TTL 消息/事件去重缓存。
 * @param {{ max?: number, ttlMs?: number, now?: () => number }} [opts]
 */
export function createDedupeCache({ max = 1024, ttlMs = 10 * 60_000, now = () => Date.now() } = {}) {
  /** @type {Map<string, number>} */
  const seenMap = new Map()
  return {
    /** @param {string} id */
    seen(id) {
      const key = String(id || '').trim()
      if (!key) return false
      const t = now()
      const hit = seenMap.get(key)
      if (hit !== undefined && t - hit < ttlMs) {
        // 刷新 LRU 顺位
        seenMap.delete(key)
        seenMap.set(key, hit)
        return true
      }
      if (hit !== undefined) seenMap.delete(key)
      seenMap.set(key, t)
      while (seenMap.size > Math.max(16, max)) {
        const oldest = seenMap.keys().next().value
        if (oldest === undefined) break
        seenMap.delete(oldest)
      }
      return false
    },
    clear() { seenMap.clear() },
  }
}

/**
 * 校验入站发送者/群组是否在当前平台的白名单（及管理员直通）范围内。
 * 白名单全空时放行由上层策略门控决定；一旦配置了任一侧白名单或 ownerQQ，严格核对 ID。
 * @param {{
 *   cfg: { ownerId?: string, ownerQQ?: string, allow?: { private?: unknown[], groups?: unknown[] } } | undefined,
 *   platform: string,
 *   kind: 'private' | 'group',
 *   userId: string,
 *   groupId?: string,
 * }} args
 */
export function isAllowedInbound({ cfg, platform, kind, userId, groupId = '' }) {
  const allow = cfg?.allow
  const privList = Array.isArray(allow?.private) ? allow.private.map(String) : []
  const grpList = Array.isArray(allow?.groups) ? allow.groups.map(String) : []
  const owner = String(cfg?.ownerId || cfg?.ownerQQ || '').trim()
  const norm = (/** @type {string} */ s) => {
    const t = String(s || '').trim()
    return t.startsWith(`${platform}:`) ? t.slice(platform.length + 1) : t
  }
  if (kind === 'private') {
    const uid = norm(userId)
    if (owner && uid === norm(owner)) return true
    if (!privList.length) return false
    return privList.some((x) => norm(x) === uid)
  }
  const gid = norm(groupId)
  if (!grpList.length) return false
  return grpList.some((x) => norm(x) === gid)
}

/**
 * 并发安全的 OAuth / Tenant Access Token 缓存，支持提前刷新与失效重置。
 * @param {{
 *   fetchToken: () => Promise<{ token: string, expiresInSec?: number }>,
 *   leewaySec?: number,
 *   now?: () => number,
 * }} deps
 */
export function createTokenCache({ fetchToken, leewaySec = 120, now = () => Date.now() }) {
  let token = ''
  let expiresAt = 0
  /** @type {Promise<string> | null} */
  let inFlight = null

  return {
    async get(forceRefresh = false) {
      const t = now()
      if (!forceRefresh && token && t < expiresAt) return token
      if (inFlight) return inFlight
      inFlight = (async () => {
        const res = await fetchToken()
        const nextTok = String(res?.token || '').trim()
        if (!nextTok) throw new Error('未获取到有效访问令牌（access_token 为空）')
        const ttlSec = Math.max(60, Number(res?.expiresInSec) || 7200)
        token = nextTok
        expiresAt = now() + Math.max(30, ttlSec - leewaySec) * 1000
        return token
      })()
      try {
        return await inFlight
      } finally {
        inFlight = null
      }
    },
    invalidate() {
      token = ''
      expiresAt = 0
    },
  }
}

/**
 * 提取出站消息段中的纯文本、回复目标 ID、首张图片与文件列表。
 * @param {Array<{ type?: string, data?: Record<string, unknown> }>} segments
 */
export function extractOutboundParts(segments) {
  const list = Array.isArray(segments) ? segments : []
  const text = list.filter((s) => s?.type === 'text').map((s) => String(s.data?.text || '')).join('')
  const replyId = String(list.find((s) => s?.type === 'reply')?.data?.id || '').trim()
  const image = list.find((s) => s?.type === 'image') || null
  const files = list.filter((s) => s?.type === 'file')
  const records = list.filter((s) => s?.type === 'record' || s?.type === 'voice')
  return { text, replyId, image, files, records }
}

/**
 * 读取图片或文件消息段对应的原始字节（兼容 base64://、data URI、本地路径与经 SSRF 校检的公网 URL）。
 * @param {{ data?: Record<string, unknown> } | null | undefined} seg
 * @param {{
 *   fetchImpl?: typeof globalThis.fetch,
 *   checkPublicUrl?: typeof assertPublicUrl,
 *   maxBytes?: number,
 * }} [opts]
 */
export async function resolveMediaBuffer(seg, {
  fetchImpl = globalThis.fetch,
  checkPublicUrl = assertPublicUrl,
  maxBytes = MAX_INBOUND_MEDIA_BYTES,
} = {}) {
  const src = String(seg?.data?.file || seg?.data?.url || seg?.data?.path || '').trim()
  if (!src) return null
  if (src.startsWith('base64://')) {
    const buf = Buffer.from(src.slice('base64://'.length), 'base64')
    if (buf.length > maxBytes) throw new Error('媒体体积超过上限')
    return { buffer: buf, mime: 'application/octet-stream', filename: String(seg?.data?.name || 'media.bin') }
  }
  const dataMatch = /^data:([^;]+);base64,(.+)$/i.exec(src)
  if (dataMatch) {
    const buf = Buffer.from(dataMatch[2], 'base64')
    if (buf.length > maxBytes) throw new Error('媒体体积超过上限')
    return { buffer: buf, mime: dataMatch[1], filename: String(seg?.data?.name || 'media.bin') }
  }
  if (/^https?:\/\//i.test(src)) {
    const { buffer, mime } = await fetchPublicMedia(src, { fetchImpl, checkPublicUrl, timeoutMs: 20_000, maxBytes, label: '远程媒体' })
    return {
      buffer,
      mime,
      filename: String(seg?.data?.name || 'media.bin'),
    }
  }
  if (src.startsWith('/') && existsSync(src)) {
    const buf = readFileSync(src)
    if (buf.length > maxBytes) throw new Error('本地媒体体积超过上限')
    return { buffer: buf, mime: 'application/octet-stream', filename: String(seg?.data?.name || src.split('/').pop() || 'file.bin') }
  }
  return null
}

/**
 * 构造统一入站消息对象，供所有新平台适配器归一化后 emit 到宿主 hub。
 * @param {{
 *   platform: string,
 *   kind: 'private' | 'group',
 *   peerId: string,
 *   userId: string,
 *   groupId?: string,
 *   nickname?: string,
 *   text?: string,
 *   mentioned?: boolean,
 *   atOthers?: boolean,
 *   messageId?: string,
 *   selfId?: string,
 *   replyId?: string,
 *   images?: Array<Record<string, unknown>>,
 *   files?: Array<Record<string, unknown>>,
 *   records?: Array<Record<string, unknown>>,
 *   raw?: unknown,
 * }} input
 */
export function buildInboundMessage({
  platform,
  kind,
  peerId,
  userId,
  groupId = '',
  nickname = '',
  text = '',
  mentioned = false,
  atOthers = false,
  messageId = '',
  selfId = '',
  replyId = '',
  images = [],
  files = [],
  records = [],
  raw = {},
}) {
  const cleanText = String(text || '')
  const chatId = chatIdOf(platform, kind, String(peerId))
  return {
    platform,
    kind,
    chatId,
    userId: String(userId || peerId),
    groupId: kind === 'group' ? String(groupId || peerId) : '',
    nickname: String(nickname || ''),
    text: cleanText,
    mentioned: Boolean(mentioned),
    atOthers: Boolean(atOthers),
    messageId: String(messageId || ''),
    selfId: String(selfId || ''),
    replyId: String(replyId || ''),
    images,
    stickers: [],
    records,
    files,
    segments: [
      ...(cleanText ? [{ type: 'text', data: { text: cleanText } }] : []),
      ...images,
      ...files,
      ...records,
    ],
    raw,
  }
}
