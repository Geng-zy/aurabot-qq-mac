// 通用 Bridge 适配器：标准 JSON 双向协议，同时支持出站 WebSocket 客户端与入站 HMAC 签名 Webhook + 出站 HTTP POST。

import { createPlatformAdapter } from '../adapter-facade.js'
import { parseChat } from '../ids.js'
import {
  buildInboundMessage,
  createDedupeCache,
  extractOutboundParts,
  isAllowedInbound,
  resolveMediaBuffer,
} from '../shared/adapter-helpers.js'
import { assertWebhookBodySize, isTimestampFresh, verifyHmacSignature } from '../shared/webhook-crypto.js'
import { createReconnectingWsClient } from '../shared/ws-client.js'
import { assertPublicUrl, readResponseBytes } from '../../core/net.js'
import { redact } from '../../core/redact.js'

export const PLATFORM = 'bridge'

export const BRIDGE_CAPS = Object.freeze({
  faces: false, stickers: false, voice: false, files: true, recall: false, poke: false,
  react: false, typing: false, history: false, forward: false, card: false,
  friendRequests: false, groupRequests: false, profile: false, groupAdmin: false,
})

export const BRIDGE_L2_CAPS = Object.freeze({
  ...BRIDGE_CAPS,
  text: true,
  reply: true,
  images: true,
  quote: true,
  markdown: true,
  qrLogin: false,
  audioNative: false,
  threads: true,
})

/** @param {unknown} err */
const errMsg = (err) => redact(err instanceof Error ? err.message : String(err))

/**
 * 校验 Bridge 主动投递出口地址（允许运维显式配置的回环本地网关，但拒绝携带 userinfo 与非 HTTP(S)）。
 * @param {string} rawUrl
 */
function assertSafeBridgeEndpoint(rawUrl) {
  const u = URL.parse(String(rawUrl || '').trim())
  if (!u || !['http:', 'https:'].includes(u.protocol)) throw new Error('Bridge HTTP 地址必须是 HTTP(S)')
  if (u.username || u.password) throw new Error('拒绝在 Bridge URL 中内嵌认证凭据')
  return u.toString()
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
export function createBridgeChannel(deps = {}) {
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
  let state = 'stopped'
  let lastError = ''
  /** @type {(() => void) | null} */
  let unregisterHook = null
  /** @type {ReturnType<typeof createReconnectingWsClient> | null} */
  let wsClient = null

  const cfg = () => {
    const root = /** @type {{ enabled?: boolean, platforms?: { bridge?: Record<string, unknown> } } | undefined} */ (getConfig?.())
    const b = root?.platforms?.bridge || {}
    return {
      globalEnabled: Boolean(root?.enabled),
      enabled: Boolean(b.enabled),
      mode: String(b.mode || 'ws').trim().toLowerCase() === 'webhook' ? 'webhook' : 'ws',
      wsUrl: String(b.wsUrl || '').trim(),
      httpPostUrl: String(b.httpPostUrl || '').trim(),
      accessToken: String(b.accessToken || '').trim(),
      webhookSecret: String(b.webhookSecret || '').trim(),
      ownerQQ: String(b.ownerQQ || '').trim(),
      allow: /** @type {{ private?: unknown[], groups?: unknown[] } | undefined} */ (b.allow),
    }
  }

  /** @param {Record<string, unknown>} ev */
  const emit = (ev) => { for (const fn of listeners) { try { fn(ev) } catch {} } }
  /** @param {string} next */
  const setState = (next) => { if (state === next) return; state = next; emit({ type: 'state', state: next }) }

  /** @param {Record<string, unknown>} pkt */
  async function handleInboundPacket(pkt) {
    if (String(pkt.type || 'message') === 'pong') return
    const eventId = String(pkt.eventId || pkt.messageId || '')
    if (eventId && dedupe.seen(`ev:${eventId}`)) return

    const kind = String(pkt.chatType || pkt.kind || 'private') === 'group' ? 'group' : 'private'
    const userId = String(pkt.userId || '')
    const groupId = kind === 'group' ? String(pkt.groupId || pkt.peerId || '') : ''
    const peerId = String(pkt.peerId || (kind === 'group' ? groupId : userId))
    if (!peerId || !userId) return

    const c = cfg()
    if (!isAllowedInbound({ cfg: c, platform: PLATFORM, kind, userId, groupId })) return

    /** @type {Array<Record<string, unknown>>} */
    const images = []
    /** @type {Array<Record<string, unknown>>} */
    const files = []
    const atts = Array.isArray(pkt.attachments) ? /** @type {Array<Record<string, unknown>>} */ (pkt.attachments) : []
    for (const att of atts) {
      const aType = String(att.type || 'file')
      let b64 = String(att.base64 || '')
      let mime = String(att.mime || (aType === 'image' ? 'image/jpeg' : 'application/octet-stream'))
      if (!b64 && typeof att.url === 'string' && /^https?:\/\//i.test(att.url)) {
        try {
          await checkPublicUrl(att.url)
          const r = await fetchImpl(att.url, { method: 'GET', signal: AbortSignal.timeout(15_000), redirect: 'error' })
          if (r.ok) {
            const buf = await readResponseBytes(r, 20 * 1024 * 1024, 'Bridge 附件体积超过上限')
            b64 = buf.toString('base64')
            mime = String(r.headers?.get?.('content-type') || mime).split(';')[0].trim()
          } else {
            await r.body?.cancel().catch(() => {})
          }
        } catch (err) {
          log.warn?.('Bridge 拉取附件失败：', errMsg(err))
        }
      }
      if (!b64) continue
      if (aType === 'image') images.push({ type: 'image', data: { file: `base64://${b64}` }, mediaType: mime })
      else files.push({ type: 'file', data: { name: String(att.name || 'file.bin'), file: `base64://${b64}` }, mediaType: mime })
    }

    emit({
      type: 'message',
      msg: buildInboundMessage({
        platform: PLATFORM,
        kind,
        peerId,
        userId,
        groupId,
        nickname: String(pkt.nickname || ''),
        text: String(pkt.text || ''),
        mentioned: Boolean(pkt.mentioned ?? kind === 'private'),
        atOthers: Boolean(pkt.atOthers),
        messageId: String(pkt.messageId || eventId),
        selfId: String(pkt.selfId || 'bridge'),
        replyId: String(pkt.replyId || ''),
        images,
        files,
        raw: pkt,
      }),
    })
  }

  /** @param {Record<string, unknown>} req */
  async function handleWebhook(req) {
    const c = cfg()
    if (!c.globalEnabled || !c.enabled || c.mode !== 'webhook') {
      return { status: 404, body: { ok: false, message: 'Bridge Webhook 模式未启用' } }
    }
    const headers = /** @type {Record<string, unknown>} */ (req.headers || {})
    const rawBody = /** @type {Buffer | string} */ (req.rawBody || req.bodyText || '')
    const bodyText = String(req.bodyText || '')
    assertWebhookBodySize(rawBody, 1024 * 1024)

    const ts = String(headers['x-bridge-timestamp'] || '')
    const sig = String(headers['x-bridge-signature'] || '')
    if (!c.webhookSecret || !isTimestampFresh(ts, 300, now())) {
      return { status: 401, body: { ok: false, message: 'Bridge 回调时间戳非法或缺少签名密钥' } }
    }
    const payloadStr = `${ts}.${bodyText}`
    if (!verifyHmacSignature({ secret: c.webhookSecret, payload: payloadStr, signature: sig, algorithm: 'sha256', prefix: 'sha256=' })) {
      return { status: 401, body: { ok: false, message: 'Bridge HMAC-SHA256 签名验证失败' } }
    }
    let pkt
    try { pkt = JSON.parse(bodyText || '{}') } catch { return { status: 400, body: { ok: false, message: '非法 JSON' } } }
    void handleInboundPacket(pkt).catch((err) => log.warn?.('Bridge Webhook 处理异常：', errMsg(err)))
    return { status: 200, body: { ok: true } }
  }

  /** @param {string} chatId @param {Array<Record<string, unknown>>} segments */
  async function send(chatId, segments) {
    const target = parseChat(chatId)
    if (!target || target.platform !== PLATFORM) throw new Error(`不是 Bridge 会话：${chatId}`)
    const { text, replyId, image, files } = extractOutboundParts(segments)
    const attachments = []
    if (image) {
      const m = await resolveMediaBuffer(image, { fetchImpl, checkPublicUrl })
      if (m) attachments.push({ type: 'image', name: m.filename, mime: m.mime, base64: m.buffer.toString('base64') })
    }
    for (const f of files) {
      const m = await resolveMediaBuffer(f, { fetchImpl, checkPublicUrl })
      if (m) attachments.push({ type: 'file', name: m.filename, mime: m.mime, base64: m.buffer.toString('base64') })
    }

    const packet = {
      action: 'send_message',
      platform: PLATFORM,
      chatId,
      chatType: target.kind,
      peerId: target.id,
      text,
      replyId,
      attachments,
    }
    const c = cfg()
    if (c.mode === 'ws') {
      if (!wsClient?.isOpen()) throw new Error('Bridge WebSocket 尚未连接')
      wsClient.sendJson(packet)
      return { messageId: `br-${now()}` }
    }
    if (!c.httpPostUrl) throw new Error('Bridge httpPostUrl 未配置')
    const url = assertSafeBridgeEndpoint(c.httpPostUrl)
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(c.accessToken ? { authorization: `Bearer ${c.accessToken}` } : {}),
      },
      body: JSON.stringify(packet),
      signal: AbortSignal.timeout(15_000),
    })
    const json = /** @type {{ messageId?: string, message?: string }} */ (await res.json().catch(() => ({})))
    if (!res.ok) throw new Error(`Bridge 出站请求失败：${json.message || `HTTP ${res.status}`}`)
    return { messageId: String(json.messageId || `br-${now()}`) }
  }

  const channel = {
    platform: PLATFORM,
    label: '通用 Bridge',
    caps: BRIDGE_CAPS,
    l2Caps: BRIDGE_L2_CAPS,
    ready: () => state === 'connected',
    state: () => state,
    selfId: () => 'bridge',
    on: (/** @type {(ev: Record<string, unknown>) => void} */ fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    start: async () => {
      const c = cfg()
      if (!c.globalEnabled || !c.enabled) { setState('stopped'); return }
      lastError = ''
      unregisterHook?.()
      unregisterHook = registerWebhook?.(PLATFORM, handleWebhook) || null
      if (c.mode === 'webhook') {
        if (!c.webhookSecret) { setState('stopped'); lastError = 'Bridge Webhook 模式需要配置 webhookSecret'; return }
        setState('connected')
        return
      }
      if (!c.wsUrl) { setState('stopped'); lastError = 'Bridge wsUrl 未配置'; return }
      if (!wsClient) {
        wsClient = createReconnectingWsClient({
          log,
          wsFactory,
          url: () => cfg().wsUrl,
          headers: () => {
            const tok = cfg().accessToken
            /** @type {Record<string, string>} */
            const hdr = {}
            if (tok) hdr.authorization = `Bearer ${tok}`
            return hdr
          },
          onBuildHeartbeat: () => JSON.stringify({ type: 'ping' }),
          onMessage: (d) => {
            try {
              const pkt = JSON.parse(String(d || '{}'))
              void handleInboundPacket(pkt).catch((err) => log.warn?.('Bridge WS 消息处理失败：', errMsg(err)))
            } catch {}
          },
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
      dedupe.clear()
      listeners.clear()
    },
    status: async () => ({
      state,
      login: cfg().enabled ? { uin: 'bridge', nickname: cfg().mode === 'ws' ? (cfg().wsUrl || 'WS Bridge') : 'HTTP Webhook Bridge' } : null,
      endpoint: { mode: cfg().mode, wsUrl: cfg().wsUrl, httpPostUrl: cfg().httpPostUrl },
      problem: state === 'connected' ? '' : (lastError || 'Bridge 未启动'),
    }),
    send,
    sendFile: async (/** @type {string} */ chatId, /** @type {string} */ file, /** @type {string} */ name = 'file.bin') =>
      send(chatId, [{ type: 'file', data: { file, name } }]),
    quote: async (/** @type {{ chatId: string, messageId?: string }} */ msg, /** @type {Array<Record<string, unknown>>} */ segs) =>
      send(msg.chatId, [{ type: 'reply', data: { id: msg.messageId || '' } }, ...segs]),
    meta: () => ({ id: PLATFORM, label: '通用 Bridge', caps: BRIDGE_CAPS, l2Caps: BRIDGE_L2_CAPS }),
  }

  return channel
}

/** @param {Parameters<typeof createBridgeChannel>[0]} [ctx] */
export function createBridgeAdapter(ctx = {}) {
  return createPlatformAdapter({ platform: PLATFORM, label: '通用 Bridge', transport: createBridgeChannel(ctx) })
}
