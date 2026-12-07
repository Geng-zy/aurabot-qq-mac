// QQ 官方 Bot（腾讯开放平台）适配器：支持官方 WebSocket Gateway 长连接（推荐，免公网 IP）与可选 Ed25519 Webhook 回调。

import { createPlatformAdapter } from '../adapter-facade.js'
import { parseChat } from '../ids.js'
import {
  buildInboundMessage,
  createDedupeCache,
  createTokenCache,
  extractOutboundParts,
  isAllowedInbound,
  resolveMediaBuffer,
} from '../shared/adapter-helpers.js'
import { assertWebhookBodySize, signQqBotEd25519, verifyQqBotEd25519 } from '../shared/webhook-crypto.js'
import { createReconnectingWsClient } from '../shared/ws-client.js'
import { assertPublicUrl, readResponseBytes } from '../../core/net.js'
import { redact } from '../../core/redact.js'

export const PLATFORM = 'qqbot'

export const QQBOT_CAPS = Object.freeze({
  faces: false, stickers: false, voice: false, files: true, recall: false, poke: false,
  react: false, typing: false, history: false, forward: false, card: false,
  friendRequests: false, groupRequests: false, profile: false, groupAdmin: false,
})

export const QQBOT_L2_CAPS = Object.freeze({
  ...QQBOT_CAPS,
  text: true,
  reply: true,
  images: true,
  quote: true,
  markdown: true,
  qrLogin: false,
  audioNative: false,
  threads: true,
})

const TOKEN_URL = 'https://bots.qq.com/app/getAppAccessToken'
const DEFAULT_INTENTS = (1 << 25) | (1 << 30) | (1 << 12) // C2C/Group + Guild DM + Public Guild AT

/** @param {unknown} err */
const errMsg = (err) => redact(err instanceof Error ? err.message : String(err))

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
export function createQqBotChannel(deps = {}) {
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
  /** @type {Map<string, number>} */
  const msgSeqMap = new Map()
  let state = 'stopped'
  let sessionId = ''
  let lastSeq = 0
  let botUser = { id: '', username: '' }
  let lastError = ''
  /** @type {(() => void) | null} */
  let unregisterHook = null
  /** @type {ReturnType<typeof createReconnectingWsClient> | null} */
  let wsClient = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let gatewayHbTimer = null

  const cfg = () => {
    const root = /** @type {{ enabled?: boolean, platforms?: { qqbot?: Record<string, unknown> } } | undefined} */ (getConfig?.())
    const q = root?.platforms?.qqbot || {}
    return {
      globalEnabled: Boolean(root?.enabled),
      enabled: Boolean(q.enabled),
      mode: String(q.mode || 'ws').trim().toLowerCase() === 'webhook' ? 'webhook' : 'ws',
      sandbox: Boolean(q.sandbox),
      appId: String(q.appId || '').trim(),
      clientSecret: String(q.clientSecret || '').trim(),
      ownerQQ: String(q.ownerQQ || '').trim(),
      allow: /** @type {{ private?: unknown[], groups?: unknown[] } | undefined} */ (q.allow),
    }
  }

  const apiBase = () => (cfg().sandbox ? 'https://sandbox.api.sgroup.qq.com' : 'https://api.sgroup.qq.com')
  /** @param {Record<string, unknown>} ev */
  const emit = (ev) => { for (const fn of listeners) { try { fn(ev) } catch {} } }
  /** @param {string} next */
  const setState = (next) => { if (state === next) return; state = next; emit({ type: 'state', state: next }) }

  const stopGatewayHb = () => {
    if (gatewayHbTimer) { clearInterval(gatewayHbTimer); gatewayHbTimer = null }
  }

  /** @param {string} msgId */
  function nextMsgSeq(msgId) {
    if (!msgId) return 1
    const next = (msgSeqMap.get(msgId) || 0) + 1
    msgSeqMap.delete(msgId)
    msgSeqMap.set(msgId, next)
    while (msgSeqMap.size > 512) {
      const k = msgSeqMap.keys().next().value
      if (k !== undefined) msgSeqMap.delete(k)
      else break
    }
    return next
  }

  const tokenCache = createTokenCache({
    now,
    fetchToken: async () => {
      const c = cfg()
      if (!c.appId || !c.clientSecret) throw new Error('QQ 官方 Bot AppID / ClientSecret 未配置')
      await checkPublicUrl(TOKEN_URL)
      const res = await fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ appId: c.appId, clientSecret: c.clientSecret }),
        signal: AbortSignal.timeout(15_000),
      })
      const json = /** @type {{ access_token?: string, expires_in?: number | string, message?: string }} */ (
        await res.json().catch(() => ({}))
      )
      if (!res.ok || !json.access_token) {
        throw new Error(`获取 QQ Bot AccessToken 失败：${json.message || `HTTP ${res.status}`}`)
      }
      return { token: json.access_token, expiresInSec: Number(json.expires_in || 7200) }
    },
  })

  /** @param {string} path @param {RequestInit} [init] */
  async function apiCall(path, init = {}) {
    const c = cfg()
    const tok = await tokenCache.get()
    const url = `${apiBase()}${path}`
    await checkPublicUrl(url)
    const headers = {
      authorization: `QQBot ${tok}`,
      'x-union-appid': c.appId,
      ...init.headers,
    }
    const res = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(20_000) })
    const json = /** @type {Record<string, unknown>} */ (await res.json().catch(() => ({})))
    if (res.status === 401 || res.status === 403) tokenCache.invalidate()
    if (!res.ok) throw new Error(`QQ Bot 接口 ${path} 失败：${String(json.message || `HTTP ${res.status}`)}`)
    return json
  }

  /** @param {Array<{ url?: string, content_type?: string, filename?: string }>} atts */
  async function downloadAttachments(atts) {
    /** @type {Array<Record<string, unknown>>} */
    const images = []
    /** @type {Array<Record<string, unknown>>} */
    const files = []
    for (const att of atts || []) {
      const rawUrl = String(att?.url || '').trim()
      if (!rawUrl) continue
      const url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl
      if (!/^https?:\/\//i.test(url)) continue
      try {
        await checkPublicUrl(url)
        const r = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(15_000), redirect: 'error' })
        if (!r.ok) {
          await r.body?.cancel().catch(() => {})
          continue
        }
        const buf = await readResponseBytes(r, 20 * 1024 * 1024, 'QQ Bot 媒体超过上限')
        const mime = String(att.content_type || r.headers?.get?.('content-type') || 'application/octet-stream').split(';')[0].trim()
        const b64 = `base64://${buf.toString('base64')}`
        if (mime.startsWith('image/')) images.push({ type: 'image', data: { file: b64 }, mediaType: mime })
        else files.push({ type: 'file', data: { name: String(att.filename || 'attachment'), file: b64 }, mediaType: mime })
      } catch (err) {
        log.warn?.('QQ Bot 下载附件失败：', errMsg(err))
      }
    }
    return { images, files }
  }

  /** @param {string} t @param {Record<string, unknown>} d */
  async function handleDispatch(t, d) {
    if (t === 'READY') {
      sessionId = String(d.session_id || '')
      const u = /** @type {Record<string, unknown> | undefined} */ (d.user)
      if (u) botUser = { id: String(u.id || ''), username: String(u.username || '') }
      setState('connected')
      return
    }
    if (t === 'RESUMED') {
      setState('connected')
      return
    }
    const msgId = String(d.id || '')
    if (msgId && dedupe.seen(`msg:${msgId}`)) return

    /** @type {'private' | 'group'} */
    let kind = 'private'
    let peerId = ''
    let userId = ''
    let groupId = ''
    let nickname = ''
    let mentioned = false
    const author = /** @type {Record<string, unknown>} */ (d.author || {})

    if (t === 'C2C_MESSAGE_CREATE') {
      kind = 'private'
      userId = String(author.user_openid || author.id || '')
      peerId = userId
      mentioned = true
    } else if (t === 'GROUP_AT_MESSAGE_CREATE') {
      kind = 'group'
      groupId = String(d.group_openid || '')
      peerId = groupId
      userId = String(author.member_openid || author.id || '')
      mentioned = true
    } else if (t === 'DIRECT_MESSAGE_CREATE') {
      kind = 'private'
      peerId = String(d.guild_id || '')
      userId = String(author.id || peerId)
      nickname = String(author.username || '')
      mentioned = true
    } else if (t === 'AT_MESSAGE_CREATE') {
      kind = 'group'
      peerId = `channel:${String(d.channel_id || '')}`
      groupId = peerId
      userId = String(author.id || '')
      nickname = String(author.username || '')
      mentioned = true
    } else {
      return
    }

    if (!peerId || !userId) return
    const c = cfg()
    if (!isAllowedInbound({ cfg: c, platform: PLATFORM, kind, userId, groupId })) return

    const { images, files } = await downloadAttachments(
      /** @type {Array<{ url?: string, content_type?: string, filename?: string }>} */ (d.attachments || []),
    )
    const text = String(d.content || '').replace(/<@!?\d+>/g, '').trim()

    emit({
      type: 'message',
      msg: buildInboundMessage({
        platform: PLATFORM,
        kind,
        peerId,
        userId,
        groupId,
        nickname,
        text,
        mentioned,
        messageId: msgId,
        selfId: botUser.id || c.appId,
        images,
        files,
        raw: d,
      }),
    })
  }

  /** @param {unknown} rawData */
  async function onWsMessage(rawData) {
    const payload = JSON.parse(String(rawData || '{}'))
    const op = Number(payload.op)
    if (payload.s !== undefined && payload.s !== null) lastSeq = Number(payload.s) || lastSeq

    if (op === 10) {
      const hbMs = Math.max(5000, Number(payload.d?.heartbeat_interval || 30_000))
      stopGatewayHb()
      gatewayHbTimer = setInterval(() => {
        wsClient?.sendJson({ op: 1, d: lastSeq || null })
      }, hbMs)
      gatewayHbTimer.unref?.()

      const tok = await tokenCache.get()
      if (sessionId && lastSeq > 0) {
        wsClient?.sendJson({ op: 6, d: { token: `QQBot ${tok}`, session_id: sessionId, seq: lastSeq } })
      } else {
        wsClient?.sendJson({ op: 2, d: { token: `QQBot ${tok}`, intents: DEFAULT_INTENTS, shard: [0, 1] } })
      }
      return
    }
    if (op === 0 && payload.t) {
      await handleDispatch(String(payload.t), /** @type {Record<string, unknown>} */ (payload.d || {}))
      return
    }
    if (op === 7 || op === 9) {
      if (op === 9) { sessionId = ''; lastSeq = 0 }
      wsClient?.restart?.()
    }
  }

  /** @param {Record<string, unknown>} req */
  async function handleWebhook(req) {
    const c = cfg()
    if (!c.globalEnabled || !c.enabled || c.mode !== 'webhook') {
      return { status: 404, body: { ok: false, message: 'QQ 官方 Bot Webhook 未启用' } }
    }
    if (!c.clientSecret) {
      return { status: 403, body: { ok: false, message: '缺少 ClientSecret 无法验证 Ed25519 签名' } }
    }
    const headers = /** @type {Record<string, unknown>} */ (req.headers || {})
    const rawBody = /** @type {Buffer | string} */ (req.rawBody || req.bodyText || '')
    const bodyText = String(req.bodyText || '')
    assertWebhookBodySize(rawBody, 1024 * 1024)

    let payload
    try { payload = JSON.parse(bodyText || '{}') } catch { return { status: 400, body: { ok: false, message: '非法 JSON' } } }

    // 开放平台 Webhook 回调地址配置核验（op=13）
    if (Number(payload.op) === 13 && payload.d) {
      const plainToken = String(payload.d.plain_token || '')
      const eventTs = String(payload.d.event_ts || '')
      if (!plainToken || !eventTs) return { status: 400, body: { ok: false, message: '缺少 plain_token 或 event_ts' } }
      const signature = signQqBotEd25519({ botSecret: c.clientSecret, timestamp: eventTs, plainToken })
      return { status: 200, body: { plain_token: plainToken, signature } }
    }

    const sig = String(headers['x-signature-ed25519'] || '')
    const ts = String(headers['x-signature-timestamp'] || '')
    if (!verifyQqBotEd25519({ botSecret: c.clientSecret, timestamp: ts, rawBody: bodyText, signatureHex: sig })) {
      return { status: 401, body: { ok: false, message: 'QQ 官方 Bot Ed25519 签名验证失败' } }
    }
    if (Number(payload.op) === 0 && payload.t) {
      void handleDispatch(String(payload.t), /** @type {Record<string, unknown>} */ (payload.d || {})).catch((err) => log.warn?.('QQ Bot Webhook 分发失败：', errMsg(err)))
    }
    return { status: 200, body: { op: 12 } }
  }

  /** @param {'private' | 'group'} kind @param {string} peerId @param {number} fileType @param {{ url?: string, fileDataB64?: string }} media */
  async function uploadRichMedia(kind, peerId, fileType, { url, fileDataB64 }) {
    const endpoint = kind === 'private'
      ? `/v2/users/${encodeURIComponent(peerId)}/files`
      : `/v2/groups/${encodeURIComponent(peerId)}/files`
    const body = {
      file_type: fileType,
      srv_send_msg: false,
      ...(url ? { url } : {}),
      ...(fileDataB64 ? { file_data: fileDataB64 } : {}),
    }
    const res = await apiCall(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return String(res.file_info || '')
  }

  /** @param {string} chatId @param {Array<Record<string, unknown>>} segments */
  async function sendSegments(chatId, segments) {
    const target = parseChat(chatId)
    if (!target || target.platform !== PLATFORM) throw new Error(`不是 QQ 官方 Bot 会话：${chatId}`)
    const { text, replyId, image, files } = extractOutboundParts(segments)
    const isChannel = target.id.startsWith('channel:')
    const msgSeq = nextMsgSeq(replyId)

    if (isChannel) {
      const chId = target.id.slice('channel:'.length)
      const res = await apiCall(`/channels/${encodeURIComponent(chId)}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: text || '', ...(replyId ? { msg_id: replyId } : {}) }),
      })
      return { messageId: String(res.id || '') }
    }

    const endpoint = target.kind === 'private'
      ? `/v2/users/${encodeURIComponent(target.id)}/messages`
      : `/v2/groups/${encodeURIComponent(target.id)}/messages`

    let mediaInfo = ''
    const firstMedia = image || files[0]
    if (firstMedia) {
      const rawUrl = String(firstMedia.data?.url || '')
      if (/^https?:\/\//i.test(rawUrl)) {
        mediaInfo = await uploadRichMedia(target.kind, target.id, image ? 1 : 4, { url: rawUrl })
      } else {
        const resolved = await resolveMediaBuffer(firstMedia, { fetchImpl, checkPublicUrl })
        if (resolved) {
          mediaInfo = await uploadRichMedia(target.kind, target.id, image ? 1 : 4, { fileDataB64: resolved.buffer.toString('base64') })
        }
      }
    }

    const body = {
      content: text || '',
      msg_type: mediaInfo ? 7 : 0,
      ...(mediaInfo ? { media: { file_info: mediaInfo } } : {}),
      ...(replyId ? { msg_id: replyId, msg_seq: msgSeq } : {}),
    }
    const res = await apiCall(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { messageId: String(res.id || '') }
  }

  const channel = {
    platform: PLATFORM,
    label: 'QQ 官方 Bot',
    caps: QQBOT_CAPS,
    l2Caps: QQBOT_L2_CAPS,
    ready: () => state === 'connected',
    state: () => state,
    selfId: () => botUser.id || cfg().appId,
    on: (/** @type {(ev: Record<string, unknown>) => void} */ fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    start: async () => {
      const c = cfg()
      if (!c.globalEnabled || !c.enabled || !c.appId || !c.clientSecret) {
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
          heartbeatIntervalMs: 0, // 由 Gateway op=10下发间隔控制
          url: async () => {
            const gw = await apiCall('/gateway', { method: 'GET' })
            const gwUrl = String(gw.url || '').trim()
            if (!gwUrl) throw new Error('QQ Bot /gateway 未返回 url')
            return gwUrl
          },
          onMessage: (d) => onWsMessage(d),
          onClose: () => stopGatewayHb(),
          onError: (msg) => { lastError = msg },
          onState: (next) => {
            // Gateway 需要等到 READY 事件才算真正 ready/connected
            if (next === 'stopped') setState('stopped')
            else if (next === 'connecting') setState('connecting')
          },
        })
      }
      wsClient.start()
    },
    stop: () => {
      stopGatewayHb()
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
      msgSeqMap.clear()
      listeners.clear()
    },
    status: async () => ({
      state,
      login: botUser.id ? { uin: botUser.id, nickname: botUser.username || cfg().appId } : null,
      endpoint: { mode: cfg().mode, sandbox: cfg().sandbox },
      problem: state === 'connected' ? '' : (cfg().appId ? lastError : 'QQ 官方 Bot AppID / ClientSecret 未配置'),
    }),
    send: sendSegments,
    sendFile: async (/** @type {string} */ chatId, /** @type {string} */ file, /** @type {string} */ name = 'file.bin') =>
      sendSegments(chatId, [{ type: 'file', data: { file, name } }]),
    quote: async (/** @type {{ chatId: string, messageId?: string }} */ msg, /** @type {Array<Record<string, unknown>>} */ segs) =>
      sendSegments(msg.chatId, [{ type: 'reply', data: { id: msg.messageId || '' } }, ...segs]),
    meta: () => ({ id: PLATFORM, label: 'QQ 官方 Bot', caps: QQBOT_CAPS, l2Caps: QQBOT_L2_CAPS }),
  }

  return channel
}

/** @param {Parameters<typeof createQqBotChannel>[0]} [ctx] */
export function createQqBotAdapter(ctx = {}) {
  return createPlatformAdapter({ platform: PLATFORM, label: 'QQ 官方 Bot', transport: createQqBotChannel(ctx) })
}
