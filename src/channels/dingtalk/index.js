// 钉钉企业机器人适配器：优先使用官方 Stream Mode（WebSocket 长连接，无需公网 IP）并支持可选 HMAC Webhook。

import { createPlatformAdapter } from '../adapter-facade.js'
import { parseChat } from '../ids.js'
import {
  buildInboundMessage,
  createDedupeCache,
  createTokenCache,
  extractOutboundParts,
  isAllowedInbound,
} from '../shared/adapter-helpers.js'
import { assertWebhookBodySize, verifyDingTalkHmac } from '../shared/webhook-crypto.js'
import { createReconnectingWsClient } from '../shared/ws-client.js'
import { assertPublicUrl } from '../../core/net.js'
import { redact } from '../../core/redact.js'

export const PLATFORM = 'dingtalk'

export const DINGTALK_CAPS = Object.freeze({
  faces: false, stickers: false, voice: false, files: false, recall: false, poke: false,
  react: false, typing: false, history: false, forward: false, card: false,
  friendRequests: false, groupRequests: false, profile: false, groupAdmin: false,
})

export const DINGTALK_L2_CAPS = Object.freeze({
  ...DINGTALK_CAPS,
  text: true,
  reply: true,
  images: true,
  quote: false,
  markdown: true,
  qrLogin: false,
  audioNative: false,
  threads: false,
})

const API_BASE = 'https://api.dingtalk.com'

/** @param {unknown} err */
const errMsg = (err) => redact(err instanceof Error ? err.message : String(err))

/** @param {string} rawUrl */
function isAllowedDingTalkWebhook(rawUrl) {
  const u = URL.parse(String(rawUrl || '').trim())
  if (!u || u.protocol !== 'https:') return false
  const h = u.hostname.toLowerCase()
  return h === 'oapi.dingtalk.com' || h.endsWith('.dingtalk.com')
}

/**
 * @param {{
 *   getConfig?: () => Record<string, unknown>,
 *   log?: { info?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void, debug?: (...a: unknown[]) => void },
 *   fetchImpl?: typeof globalThis.fetch,
 *   checkPublicUrl?: typeof assertPublicUrl,
 *   wsFactory?: NonNullable<Parameters<typeof createReconnectingWsClient>[0]['wsFactory']>,
 *   registerWebhook?: (platform: string, fn: (req: Record<string, unknown>) => Promise<{ status: number, contentType?: string, body: unknown }>) => (() => void),
 *   now?: () => number,
 * }} [deps]
 */
export function createDingTalkChannel(deps = {}) {
  const {
    getConfig,
    log = {},
    fetchImpl = globalThis.fetch,
    checkPublicUrl = assertPublicUrl,
    wsFactory,
    registerWebhook,
    now = () => Date.now(),
  } = deps

  /** @type {Set<(ev: Record<string, unknown>) => void>} */
  const listeners = new Set()
  const dedupe = createDedupeCache({ now })
  /** @type {Map<string, { url: string, expiresAt: number }>} */
  const sessionWebhooks = new Map()
  let state = 'stopped'
  let lastError = ''
  /** @type {(() => void) | null} */
  let unregisterHook = null
  /** @type {ReturnType<typeof createReconnectingWsClient> | null} */
  let wsClient = null

  const cfg = () => {
    const root = /** @type {{ enabled?: boolean, platforms?: { dingtalk?: Record<string, unknown> } } | undefined} */ (getConfig?.())
    const d = root?.platforms?.dingtalk || {}
    return {
      globalEnabled: Boolean(root?.enabled),
      enabled: Boolean(d.enabled),
      mode: String(d.mode || 'stream').trim().toLowerCase() === 'webhook' ? 'webhook' : 'stream',
      clientId: String(d.clientId || '').trim(),
      clientSecret: String(d.clientSecret || '').trim(),
      robotCode: String(d.robotCode || d.clientId || '').trim(),
      ownerId: String(d.ownerId || d.ownerQQ || '').trim(),
      allow: /** @type {{ private?: unknown[], groups?: unknown[] } | undefined} */ (d.allow),
    }
  }

  /** @param {Record<string, unknown>} ev */
  const emit = (ev) => { for (const fn of listeners) { try { fn(ev) } catch {} } }
  /** @param {string} next */
  const setState = (next) => { if (state === next) return; state = next; emit({ type: 'state', state: next }) }

  const tokenCache = createTokenCache({
    now,
    fetchToken: async () => {
      const c = cfg()
      if (!c.clientId || !c.clientSecret) throw new Error('钉钉 Client ID (AppKey) / Client Secret 未配置')
      const url = `${API_BASE}/v1.0/oauth2/accessToken`
      await checkPublicUrl(url)
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appKey: c.clientId, appSecret: c.clientSecret }),
        signal: AbortSignal.timeout(15_000),
      })
      const json = /** @type {{ accessToken?: string, expireIn?: number, message?: string }} */ (
        await res.json().catch(() => ({}))
      )
      if (!res.ok || !json.accessToken) {
        throw new Error(`获取钉钉 accessToken 失败：${json.message || `HTTP ${res.status}`}`)
      }
      return { token: json.accessToken, expiresInSec: Number(json.expireIn || 7200) }
    },
  })

  /** @param {Record<string, unknown>} msg */
  async function handleChatbotMessage(msg) {
    const msgId = String(msg.msgId || msg.messageId || '')
    if (msgId && dedupe.seen(`msg:${msgId}`)) return

    const convType = String(msg.conversationType || '1')
    const kind = convType === '2' ? 'group' : 'private'
    const userId = String(msg.senderStaffId || msg.senderId || '')
    const groupId = kind === 'group' ? String(msg.conversationId || '') : ''
    const peerId = kind === 'private' ? userId : groupId
    if (!peerId || !userId) return

    const c = cfg()
    if (!isAllowedInbound({ cfg: c, platform: PLATFORM, kind, userId, groupId })) return

    const textObj = msg.text && typeof msg.text === 'object' ? /** @type {{ content?: unknown }} */ (msg.text) : {}
    const content = String(textObj.content || msg.content || '').trim()
    const chatId = `${PLATFORM}:${kind}:${peerId}`

    const sw = String(msg.sessionWebhook || '').trim()
    if (sw && isAllowedDingTalkWebhook(sw)) {
      const expMs = Number(msg.sessionWebhookExpiredTime || now() + 30 * 60_000)
      sessionWebhooks.set(chatId, { url: sw, expiresAt: expMs })
      while (sessionWebhooks.size > 256) {
        const oldest = sessionWebhooks.keys().next().value
        if (oldest !== undefined) sessionWebhooks.delete(oldest)
        else break
      }
    }

    emit({
      type: 'message',
      msg: buildInboundMessage({
        platform: PLATFORM,
        kind,
        peerId,
        userId,
        groupId,
        nickname: String(msg.senderNick || ''),
        text: content,
        mentioned: kind === 'private' || Boolean(msg.isInAtList ?? true),
        messageId: msgId,
        selfId: String(msg.chatbotUserId || c.robotCode),
        raw: msg,
      }),
    })
  }

  /** @param {unknown} rawData */
  function onWsMessage(rawData) {
    const frame = JSON.parse(String(rawData || '{}'))
    const headers = frame.headers && typeof frame.headers === 'object' ? /** @type {Record<string, unknown>} */ (frame.headers) : {}
    const messageId = String(headers.messageId || '')
    const topic = String(headers.topic || '')
    const type = String(frame.type || '')

    if (type === 'SYSTEM' && topic === 'ping') {
      wsClient?.sendJson({
        code: 200,
        headers: { contentType: 'application/json', messageId },
        message: 'OK',
        data: String(frame.data || '{}'),
      })
      return
    }
    if (type === 'CALLBACK' || type === 'EVENT') {
      wsClient?.sendJson({
        code: 200,
        headers: { contentType: 'application/json', messageId },
        message: 'OK',
        data: JSON.stringify({ status: 'SUCCESS' }),
      })
      let dataObj = frame.data
      if (typeof dataObj === 'string') {
        try { dataObj = JSON.parse(dataObj) } catch { dataObj = {} }
      }
      if (dataObj && typeof dataObj === 'object') {
        void handleChatbotMessage(/** @type {Record<string, unknown>} */ (dataObj)).catch((err) => log.warn?.('处理钉钉 Stream 消息失败：', errMsg(err)))
      }
    }
  }

  /** @param {Record<string, unknown>} req */
  async function handleWebhook(req) {
    const c = cfg()
    if (!c.globalEnabled || !c.enabled || c.mode !== 'webhook') {
      return { status: 404, body: { ok: false, message: '钉钉 Webhook 模式未启用' } }
    }
    const headers = /** @type {Record<string, unknown>} */ (req.headers || {})
    const rawBody = /** @type {Buffer | string} */ (req.rawBody || req.bodyText || '')
    const bodyText = String(req.bodyText || '')
    assertWebhookBodySize(rawBody, 1024 * 1024)

    const ts = String(headers.timestamp || '')
    const signHeader = String(headers.sign || '')
    if (!verifyDingTalkHmac({ appSecret: c.clientSecret, timestampMs: ts, signHeader, nowMs: now() })) {
      return { status: 401, body: { ok: false, message: '钉钉回调签名验证失败' } }
    }
    let payload
    try { payload = JSON.parse(bodyText || '{}') } catch { return { status: 400, body: { ok: false, message: '非法 JSON' } } }
    void handleChatbotMessage(payload).catch((err) => log.warn?.('处理钉钉 Webhook 消息失败：', errMsg(err)))
    return { status: 200, body: { msgtype: 'empty' } }
  }

  /** @param {string} chatId @param {Array<Record<string, unknown>>} segments */
  async function send(chatId, segments) {
    const target = parseChat(chatId)
    if (!target || target.platform !== PLATFORM) throw new Error(`不是钉钉会话：${chatId}`)
    const { text, image } = extractOutboundParts(segments)
    const imgUrl = image ? String(image.data?.url || '') : ''
    const hasHttpImg = /^https?:\/\//i.test(imgUrl)
    const mdBody = hasHttpImg ? `${text ? `${text}\n\n` : ''}![image](${imgUrl})` : text
    if (!mdBody) return null

    const cachedHook = sessionWebhooks.get(chatId)
    if (cachedHook && cachedHook.expiresAt > now() + 5000 && isAllowedDingTalkWebhook(cachedHook.url)) {
      await checkPublicUrl(cachedHook.url)
      const res = await fetchImpl(cachedHook.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          msgtype: hasHttpImg ? 'markdown' : 'text',
          ...(hasHttpImg
            ? { markdown: { title: text.slice(0, 24) || '图片消息', text: mdBody } }
            : { text: { content: mdBody } }),
        }),
        signal: AbortSignal.timeout(15_000),
      })
      const json = /** @type {{ errcode?: number, errmsg?: string }} */ (await res.json().catch(() => ({})))
      if (!res.ok || (json.errcode !== undefined && json.errcode !== 0)) {
        throw new Error(`钉钉 sessionWebhook 发送失败：${json.errmsg || `HTTP ${res.status}`}`)
      }
      return { ok: true }
    }

    const c = cfg()
    const tok = await tokenCache.get()
    const endpoint = target.kind === 'private'
      ? `${API_BASE}/v1.0/robot/oToMessages/batchSend`
      : `${API_BASE}/v1.0/robot/groupMessages/send`
    await checkPublicUrl(endpoint)
    const msgKey = hasHttpImg ? 'sampleMarkdown' : 'sampleText'
    const msgParam = hasHttpImg
      ? JSON.stringify({ title: text.slice(0, 24) || '消息', text: mdBody })
      : JSON.stringify({ content: mdBody })
    const body = target.kind === 'private'
      ? { robotCode: c.robotCode, userIds: [target.id], msgKey, msgParam }
      : { robotCode: c.robotCode, openConversationId: target.id, msgKey, msgParam }
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-acs-dingtalk-access-token': tok,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    const json = /** @type {{ processQueryKey?: string, message?: string }} */ (await res.json().catch(() => ({})))
    if (res.status === 401) tokenCache.invalidate()
    if (!res.ok) throw new Error(`钉钉主动发消息失败：${json.message || `HTTP ${res.status}`}`)
    return { messageId: String(json.processQueryKey || '') }
  }

  const channel = {
    platform: PLATFORM,
    label: '钉钉',
    caps: DINGTALK_CAPS,
    l2Caps: DINGTALK_L2_CAPS,
    ready: () => state === 'connected',
    state: () => state,
    selfId: () => cfg().robotCode || cfg().clientId,
    on: (/** @type {(ev: Record<string, unknown>) => void} */ fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    start: async () => {
      const c = cfg()
      if (!c.globalEnabled || !c.enabled || !c.clientId || !c.clientSecret) {
        setState('stopped')
        return
      }
      lastError = ''
      unregisterHook?.()
      unregisterHook = registerWebhook?.(PLATFORM, handleWebhook) || null
      if (c.mode === 'webhook') {
        await tokenCache.get().catch((e) => { lastError = errMsg(e); throw e })
        setState('connected')
        return
      }
      if (!wsClient) {
        wsClient = createReconnectingWsClient({
          log,
          wsFactory,
          url: async () => {
            const cur = cfg()
            const epUrl = `${API_BASE}/v1.0/gateway/connections/open`
            await checkPublicUrl(epUrl)
            const res = await fetchImpl(epUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                clientId: cur.clientId,
                clientSecret: cur.clientSecret,
                subscriptions: [
                  { type: 'EVENT', topic: '*' },
                  { type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' },
                ],
                ua: 'aurabot-mac',
              }),
              signal: AbortSignal.timeout(15_000),
            })
            const json = /** @type {{ endpoint?: string, ticket?: string, message?: string }} */ (
              await res.json().catch(() => ({}))
            )
            if (!res.ok || !json.endpoint || !json.ticket) {
              throw new Error(`获取钉钉 Stream 端点失败：${json.message || `HTTP ${res.status}`}`)
            }
            const u = new URL(json.endpoint)
            u.searchParams.set('ticket', json.ticket)
            return u.toString()
          },
          onMessage: (d) => onWsMessage(d),
          onError: (msg) => { lastError = msg },
          onState: (next) => setState(next),
        })
      }
      wsClient.start()
    },
    stop: () => {
      wsClient?.stop()
      unregisterHook?.()
      unregisterHook = null
      setState('stopped')
    },
    restart: async () => {
      channel.stop()
      await channel.start()
    },
    dispose: () => {
      channel.stop()
      tokenCache.invalidate()
      dedupe.clear()
      sessionWebhooks.clear()
      listeners.clear()
    },
    status: async () => ({
      state,
      login: cfg().clientId ? { uin: cfg().clientId, nickname: cfg().robotCode || '钉钉机器人' } : null,
      endpoint: { mode: cfg().mode },
      problem: state === 'connected' ? '' : (cfg().clientId ? lastError : '钉钉 Client ID / Client Secret 未配置'),
    }),
    send,
    meta: () => ({ id: PLATFORM, label: '钉钉', caps: DINGTALK_CAPS, l2Caps: DINGTALK_L2_CAPS }),
  }

  return channel
}

/** @param {Parameters<typeof createDingTalkChannel>[0]} [ctx] */
export function createDingTalkAdapter(ctx = {}) {
  return createPlatformAdapter({ platform: PLATFORM, label: '钉钉', transport: createDingTalkChannel(ctx) })
}
