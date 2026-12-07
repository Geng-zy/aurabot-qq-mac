// 飞书 / Lark 平台适配器：支持官方 WebSocket（PBBP2 长连接，无需公网端口）与可选加密 Webhook 回调。

import { createPlatformAdapter } from '../adapter-facade.js'
import { parseChat } from '../ids.js'
import { decodePbbp2Frame, encodePbbp2Frame } from './pbbp2.js'
import {
  assertSafeWsUrl,
  buildInboundMessage,
  createDedupeCache,
  createTokenCache,
  errMsg,
  extractOutboundParts,
  isAllowedInbound,
  resolveMediaBuffer,
} from '../shared/adapter-helpers.js'
import {
  assertWebhookBodySize,
  constantTimeEqualText,
  decryptFeishuAes,
  isTimestampFresh,
  verifyFeishuSignature,
} from '../shared/webhook-crypto.js'
import { createReconnectingWsClient } from '../shared/ws-client.js'
import { assertPublicUrl, readResponseBytes } from '../../core/net.js'

export const PLATFORM = 'feishu'

export const FEISHU_CAPS = Object.freeze({
  faces: false, stickers: false, voice: false, files: true, recall: false, poke: false,
  react: false, typing: false, history: false, forward: false, card: false,
  friendRequests: false, groupRequests: false, profile: false, groupAdmin: false,
})

export const FEISHU_L2_CAPS = Object.freeze({
  ...FEISHU_CAPS,
  text: true,
  reply: true,
  images: true,
  quote: true,
  markdown: true,
  qrLogin: false,
  audioNative: false,
  threads: true,
})

/** @param {string} domain */
function apiOriginOf(domain) {
  return String(domain || '').trim().toLowerCase() === 'lark'
    ? 'https://open.larksuite.com'
    : 'https://open.feishu.cn'
}

/**
 * 解析飞书富文本（post）消息提取纯文本与图片 keys。
 * @param {Record<string, unknown>} contentObj
 */
function parseFeishuPost(contentObj) {
  const body = /** @type {{ content?: unknown[] } | undefined} */ (
    contentObj.zh_cn || contentObj.en_us || contentObj
  )
  const rows = Array.isArray(body?.content) ? body.content : []
  /** @type {string[]} */
  const texts = []
  /** @type {string[]} */
  const imageKeys = []
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    /** @type {string[]} */
    const line = []
    for (const seg of row) {
      if (!seg || typeof seg !== 'object') continue
      const s = /** @type {Record<string, unknown>} */ (seg)
      if (s.tag === 'text' || s.tag === 'a') line.push(String(s.text || ''))
      else if (s.tag === 'at') line.push(`@${String(s.user_name || s.user_id || '')}`)
      else if (s.tag === 'img' && s.image_key) imageKeys.push(String(s.image_key))
    }
    if (line.length) texts.push(line.join(''))
  }
  return { text: texts.join('\n'), imageKeys }
}

/**
 * @param {{
 *   getConfig?: () => Record<string, unknown>,
 *   log?: { info?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void, debug?: (...a: unknown[]) => void },
 *   fetchImpl?: typeof globalThis.fetch,
 *   checkPublicUrl?: typeof assertPublicUrl,
 *   wsFactory?: NonNullable<Parameters<typeof createReconnectingWsClient>[0]['wsFactory']>,
 *   registerWebhook?: (platform: string, fn: (req: Record<string, unknown>) => Promise<{ status: number, contentType?: string, body: unknown }>) => (() => void),
 *   pbbp2Codec?: { encode: (f: Record<string, unknown>) => Buffer, decode: (b: Buffer) => Record<string, unknown> },
 *   now?: () => number,
 * }} [deps]
 */
export function createFeishuChannel(deps = {}) {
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
  let selfOpenId = ''
  let lastError = ''
  /** @type {(() => void) | null} */
  let unregisterHook = null
  /** @type {ReturnType<typeof createReconnectingWsClient> | null} */
  let wsClient = null
  let webhookReady = false

  const cfg = () => {
    const root = /** @type {{ enabled?: boolean, platforms?: { feishu?: Record<string, unknown> } } | undefined} */ (getConfig?.())
    const f = root?.platforms?.feishu || {}
    return {
      globalEnabled: Boolean(root?.enabled),
      enabled: Boolean(f.enabled),
      mode: String(f.mode || 'ws').trim().toLowerCase() === 'webhook' ? 'webhook' : 'ws',
      domain: String(f.domain || 'feishu'),
      appId: String(f.appId || '').trim(),
      appSecret: String(f.appSecret || '').trim(),
      encryptKey: String(f.encryptKey || '').trim(),
      verificationToken: String(f.verificationToken || '').trim(),
      ownerId: String(f.ownerId || f.ownerQQ || '').trim(),
      allow: /** @type {{ private?: unknown[], groups?: unknown[] } | undefined} */ (f.allow),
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
      if (!c.appId || !c.appSecret) throw new Error('飞书 App ID / App Secret 未配置')
      const url = `${apiOriginOf(c.domain)}/open-apis/auth/v3/tenant_access_token/internal`
      await checkPublicUrl(url)
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ app_id: c.appId, app_secret: c.appSecret }),
        signal: AbortSignal.timeout(15_000),
      })
      const json = /** @type {{ code?: number, msg?: string, tenant_access_token?: string, expire?: number }} */ (
        await res.json().catch(() => ({}))
      )
      if (!res.ok || json.code !== 0 || !json.tenant_access_token) {
        throw new Error(`获取飞书 tenant_access_token 失败：${json.msg || `HTTP ${res.status}`}`)
      }
      return { token: json.tenant_access_token, expiresInSec: Number(json.expire || 7200) }
    },
  })

  /** @param {string} path @param {RequestInit} [init] */
  async function apiCall(path, init = {}) {
    const c = cfg()
    const tok = await tokenCache.get()
    const url = `${apiOriginOf(c.domain)}${path}`
    await checkPublicUrl(url)
    const headers = { authorization: `Bearer ${tok}`, ...init.headers }
    const res = await fetchImpl(url, { ...init, headers, signal: AbortSignal.timeout(20_000) })
    const json = /** @type {{ code?: number, msg?: string, data?: Record<string, unknown> }} */ (
      await res.json().catch(() => ({}))
    )
    if (res.status === 401 || json.code === 99991663 || json.code === 99991661) tokenCache.invalidate()
    if (!res.ok || (json.code !== undefined && json.code !== 0)) {
      throw new Error(`飞书接口 ${path} 失败：${json.msg || `HTTP ${res.status}`}`)
    }
    return json.data || {}
  }

  /** @param {string} messageId @param {string} fileKey @param {'image' | 'file'} type */
  async function downloadResource(messageId, fileKey, type) {
    const c = cfg()
    const tok = await tokenCache.get()
    const url = `${apiOriginOf(c.domain)}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${type}`
    await checkPublicUrl(url)
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${tok}` },
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new Error(`下载飞书媒体失败（HTTP ${res.status}）`)
    }
    const buf = await readResponseBytes(res, 20 * 1024 * 1024, '飞书媒体体积超过上限')
    const mime = String(res.headers?.get?.('content-type') || (type === 'image' ? 'image/jpeg' : 'application/octet-stream')).split(';')[0].trim()
    return { buf, mime }
  }

  /** @param {Record<string, unknown>} evt */
  async function handleEventPayload(evt) {
    const header = evt.header && typeof evt.header === 'object' ? /** @type {Record<string, unknown>} */ (evt.header) : {}
    const eventType = String(header.event_type || evt.type || '')
    const eventId = String(header.event_id || evt.uuid || '')
    if (eventId && dedupe.seen(`ev:${eventId}`)) return
    if (eventType !== 'im.message.receive_v1') return

    const event = evt.event && typeof evt.event === 'object' ? /** @type {Record<string, unknown>} */ (evt.event) : evt
    const msg = event.message && typeof event.message === 'object' ? /** @type {Record<string, unknown>} */ (event.message) : null
    const sender = event.sender && typeof event.sender === 'object' ? /** @type {Record<string, unknown>} */ (event.sender) : {}
    if (!msg) return

    const senderType = String(sender.sender_type || '')
    if (senderType === 'app') return

    const messageId = String(msg.message_id || '')
    if (messageId && dedupe.seen(`msg:${messageId}`)) return

    const senderIds = sender.sender_id && typeof sender.sender_id === 'object'
      ? /** @type {Record<string, unknown>} */ (sender.sender_id)
      : {}
    const userId = String(senderIds.open_id || senderIds.user_id || senderIds.union_id || '')
    const chatType = String(msg.chat_type || '')
    const kind = chatType === 'p2p' ? 'private' : 'group'
    const peerId = kind === 'private' ? userId : String(msg.chat_id || '')
    if (!peerId || !userId) return

    const c = cfg()
    if (!isAllowedInbound({ cfg: c, platform: PLATFORM, kind, userId, groupId: kind === 'group' ? peerId : '' })) return

    let parsedContent = /** @type {Record<string, unknown>} */ ({})
    try { parsedContent = JSON.parse(String(msg.content || '{}')) } catch {}
    const msgType = String(msg.message_type || 'text')
    let text = ''
    /** @type {string[]} */
    const imgKeys = []
    /** @type {Array<Record<string, unknown>>} */
    const images = []
    /** @type {Array<Record<string, unknown>>} */
    const files = []

    if (msgType === 'text') {
      text = String(parsedContent.text || '')
    } else if (msgType === 'post') {
      const p = parseFeishuPost(parsedContent)
      text = p.text
      imgKeys.push(...p.imageKeys)
    } else if (msgType === 'image' && parsedContent.image_key) {
      imgKeys.push(String(parsedContent.image_key))
    } else if ((msgType === 'file' || msgType === 'audio') && parsedContent.file_key) {
      try {
        const dl = await downloadResource(messageId, String(parsedContent.file_key), 'file')
        files.push({ type: 'file', data: { name: String(parsedContent.file_name || 'feishu-file'), file: `base64://${dl.buf.toString('base64')}` }, mediaType: dl.mime })
      } catch (error) {
        log.warn?.('飞书文件下载失败：', errMsg(error))
      }
    }

    for (const k of imgKeys) {
      try {
        const dl = await downloadResource(messageId, k, 'image')
        images.push({ type: 'image', data: { file: `base64://${dl.buf.toString('base64')}` }, mediaType: dl.mime })
      } catch (error) {
        log.warn?.('飞书图片下载失败：', errMsg(error))
      }
    }

    const mentions = Array.isArray(msg.mentions) ? /** @type {Array<Record<string, unknown>>} */ (msg.mentions) : []
    const botMentioned = mentions.some((m) => {
      const mid = m.id && typeof m.id === 'object' ? /** @type {Record<string, unknown>} */ (m.id) : {}
      const openId = String(mid.open_id || '')
      return (selfOpenId && openId === selfOpenId) || String(m.name || '') === c.appId
    })
    const mentioned = kind === 'private' || botMentioned
    const atOthers = kind === 'group' && mentions.length > 0 && !botMentioned
    // 清理飞书 @_user_1 占位前缀，仅保留可读内容
    for (const m of mentions) {
      const key = String(m.key || '')
      const name = String(m.name || '')
      if (key && name) text = text.replaceAll(key, `@${name}`)
    }

    emit({
      type: 'message',
      msg: buildInboundMessage({
        platform: PLATFORM,
        kind,
        peerId,
        userId,
        groupId: kind === 'group' ? peerId : '',
        text: text.trim(),
        mentioned,
        atOthers,
        messageId,
        selfId: selfOpenId || c.appId,
        replyId: String(msg.parent_id || msg.root_id || ''),
        images,
        files,
        raw: evt,
      }),
    })
  }

  /** @param {Record<string, unknown>} req */
  async function handleWebhook(req) {
    const c = cfg()
    if (!c.globalEnabled || !c.enabled || c.mode !== 'webhook') {
      return { status: 404, body: { ok: false, message: '飞书 Webhook 模式未启用' } }
    }
    const headers = /** @type {Record<string, unknown>} */ (req.headers || {})
    const rawBody = /** @type {Buffer | string} */ (req.rawBody || req.bodyText || '')
    const bodyText = String(req.bodyText || '')
    assertWebhookBodySize(rawBody, 1024 * 1024)

    const ts = String(headers['x-lark-request-timestamp'] || '')
    const nonce = String(headers['x-lark-request-nonce'] || '')
    const sig = String(headers['x-lark-signature'] || '')
    if (c.encryptKey) {
      if (!isTimestampFresh(ts, 300, now()) || !verifyFeishuSignature({ encryptKey: c.encryptKey, timestamp: ts, nonce, rawBody: bodyText, signature: sig })) {
        return { status: 401, body: { ok: false, message: '飞书回调签名验证或时间窗失败' } }
      }
    } else if (!c.verificationToken) {
      return { status: 403, body: { ok: false, message: '飞书 Webhook 必须配置 Encrypt Key 或 Verification Token' } }
    } else if (ts && !isTimestampFresh(ts, 300, now())) {
      return { status: 401, body: { ok: false, message: '飞书回调时间戳已过期' } }
    }

    /** @type {Record<string, unknown>} */
    let payload
    try { payload = JSON.parse(bodyText || '{}') } catch { return { status: 400, body: { ok: false, message: '非法 JSON' } } }

    if (typeof payload.encrypt === 'string') {
      if (!c.encryptKey) return { status: 403, body: { ok: false, message: '未配置 Encrypt Key 无法解密' } }
      const plain = decryptFeishuAes({ encryptKey: c.encryptKey, cipherBase64: payload.encrypt })
      payload = JSON.parse(plain)
    }

    const tok = String(payload.token || /** @type {Record<string, unknown>} */ (payload.header || {}).token || '')
    if (c.verificationToken && !constantTimeEqualText(tok, c.verificationToken)) {
      return { status: 401, body: { ok: false, message: 'Verification Token 不匹配' } }
    }
    if (payload.type === 'url_verification') {
      return { status: 200, body: { challenge: String(payload.challenge || '') } }
    }
    void handleEventPayload(payload).catch((err) => log.warn?.('处理飞书 Webhook 事件失败：', errMsg(err)))
    return { status: 200, body: { code: 0 } }
  }

  /** @param {Buffer} buf @param {'image' | 'file'} kind @param {string} [filename] */
  async function uploadMedia(buf, kind, filename = 'media.bin') {
    const c = cfg()
    const tok = await tokenCache.get()
    const form = new FormData()
    if (kind === 'image') {
      form.set('image_type', 'message')
      form.set('image', new Blob([new Uint8Array(buf)]), filename)
    } else {
      form.set('file_type', 'stream')
      form.set('file_name', filename)
      form.set('file', new Blob([new Uint8Array(buf)]), filename)
    }
    const path = kind === 'image' ? '/open-apis/im/v1/images' : '/open-apis/im/v1/files'
    const url = `${apiOriginOf(c.domain)}${path}`
    await checkPublicUrl(url)
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${tok}` },
      body: form,
      signal: AbortSignal.timeout(25_000),
    })
    const json = /** @type {{ code?: number, msg?: string, data?: { image_key?: string, file_key?: string } }} */ (
      await res.json().catch(() => ({}))
    )
    if (!res.ok || json.code !== 0) throw new Error(`上传飞书${kind === 'image' ? '图片' : '文件'}失败：${json.msg || `HTTP ${res.status}`}`)
    return kind === 'image' ? String(json.data?.image_key || '') : String(json.data?.file_key || '')
  }

  /** @param {string} chatId @param {string} msgType @param {Record<string, unknown>} contentObj @param {string} [replyId] */
  async function postMessage(chatId, msgType, contentObj, replyId = '') {
    const target = parseChat(chatId)
    if (!target || target.platform !== PLATFORM) throw new Error(`不是飞书会话：${chatId}`)
    const receiveIdType = target.kind === 'private' ? 'open_id' : 'chat_id'
    const content = JSON.stringify(contentObj)
    if (replyId) {
      const data = await apiCall(`/open-apis/im/v1/messages/${encodeURIComponent(replyId)}/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ msg_type: msgType, content }),
      })
      return { messageId: String(data.message_id || '') }
    }
    const data = await apiCall(`/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ receive_id: target.id, msg_type: msgType, content }),
    })
    return { messageId: String(data.message_id || '') }
  }

  /** @param {unknown} data */
  async function onWsMessage(data) {
    if (typeof data === 'string') {
      const parsed = JSON.parse(data || '{}')
      if (parsed.type === 'ping') {
        wsClient?.sendJson({ type: 'pong' })
        return
      }
      await handleEventPayload(parsed)
      return
    }
    const buf = data instanceof ArrayBuffer
      ? Buffer.from(data)
      : ArrayBuffer.isView(data)
        ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        : Buffer.isBuffer(data)
          ? data
          : null
    if (!buf) return
    const codec = deps.pbbp2Codec ?? { encode: encodePbbp2Frame, decode: decodePbbp2Frame }
    const frame = codec.decode(buf)
    if (frame.method === 0) {
      const headers = /** @type {Array<{ key: string, value: string }>} */ (frame.headers || [])
      const isPing = headers.some((h) => h.key === 'type' && h.value === 'ping')
      if (isPing) {
        wsClient?.send(codec.encode({ ...frame, headers: [{ key: 'type', value: 'pong' }] }))
      }
      return
    }
    if (frame.method === 1 && Buffer.isBuffer(frame.payload) && frame.payload.length) {
      const started = now()
      let code = 200
      try {
        const evt = JSON.parse(frame.payload.toString('utf8'))
        await handleEventPayload(evt)
      } catch (err) {
        code = 500
        log.warn?.('飞书 WS 事件处理异常：', errMsg(err))
      }
      const rt = String(Math.max(0, now() - started))
      const ackHeaders = [...(/** @type {Array<{ key: string, value: string }>} */ (frame.headers || [])), { key: 'biz_rt', value: rt }]
      wsClient?.send(codec.encode({ ...frame, headers: ackHeaders, payload: Buffer.from(JSON.stringify({ code })) }))
    }
  }

  const channel = {
    platform: PLATFORM,
    label: '飞书 / Lark',
    caps: FEISHU_CAPS,
    l2Caps: FEISHU_L2_CAPS,
    ready: () => state === 'connected',
    state: () => state,
    selfId: () => selfOpenId || cfg().appId,
    on: (/** @type {(ev: Record<string, unknown>) => void} */ fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    start: async () => {
      const c = cfg()
      if (!c.globalEnabled || !c.enabled || !c.appId || !c.appSecret) {
        setState('stopped')
        return
      }
      lastError = ''
      unregisterHook?.()
      unregisterHook = registerWebhook?.(PLATFORM, handleWebhook) || null
      if (c.mode === 'webhook') {
        await tokenCache.get().catch((e) => {
          lastError = errMsg(e)
          setState('stopped')
          throw e
        })
        try {
          const botInfo = /** @type {{ bot?: { open_id?: unknown } }} */ (await apiCall('/open-apis/bot/v3/info/', { method: 'GET' }))
          if (botInfo.bot?.open_id) selfOpenId = String(botInfo.bot.open_id)
        } catch {}
        webhookReady = true
        setState('connected')
        return
      }
      webhookReady = false
      try {
        const botInfo = /** @type {{ bot?: { open_id?: unknown } }} */ (await apiCall('/open-apis/bot/v3/info/', { method: 'GET' }).catch(() => ({})))
        if (botInfo.bot?.open_id) selfOpenId = String(botInfo.bot.open_id)
      } catch {}
      if (!wsClient) {
        wsClient = createReconnectingWsClient({
          log,
          wsFactory,
          url: async () => {
            const cur = cfg()
            const epUrl = `${apiOriginOf(cur.domain)}/callback/ws/endpoint`
            await checkPublicUrl(epUrl)
            const res = await fetchImpl(epUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ AppID: cur.appId, AppSecret: cur.appSecret }),
              signal: AbortSignal.timeout(15_000),
            })
            const json = /** @type {{ code?: number, msg?: string, data?: { URL?: string } }} */ (
              await res.json().catch(() => ({}))
            )
            if (!res.ok || json.code !== 0 || !json.data?.URL) {
              throw new Error(`获取飞书 WS 端点失败：${json.msg || `HTTP ${res.status}`}`)
            }
            return assertSafeWsUrl(json.data.URL, '飞书 WS')
          },
          onBuildHeartbeat: () => (deps.pbbp2Codec ?? { encode: encodePbbp2Frame }).encode({
            method: 0,
            headers: [{ key: 'type', value: 'ping' }],
          }),
          onMessage: (d) => onWsMessage(d),
          onError: (msg) => { lastError = msg },
          onState: (next) => setState(next),
        })
      }
      wsClient.start()
    },
    stop: () => {
      webhookReady = false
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
      listeners.clear()
    },
    status: async () => ({
      state,
      login: selfOpenId ? { uin: selfOpenId, nickname: cfg().appId } : null,
      endpoint: { mode: cfg().mode, domain: cfg().domain, webhookReady },
      problem: state === 'connected' ? '' : (cfg().appId ? lastError : '飞书 App ID / App Secret 未配置'),
    }),
    send: async (/** @type {string} */ chatId, /** @type {Array<Record<string, unknown>>} */ segments) => {
      const { text, replyId, image, files } = extractOutboundParts(segments)
      let lastRes = { messageId: '' }
      if (image) {
        const media = await resolveMediaBuffer(image, { fetchImpl, checkPublicUrl })
        if (media) {
          const imageKey = await uploadMedia(media.buffer, 'image', media.filename)
          lastRes = await postMessage(chatId, 'image', { image_key: imageKey }, replyId)
        }
      }
      for (const f of files) {
        const media = await resolveMediaBuffer(f, { fetchImpl, checkPublicUrl })
        if (media) {
          const fileKey = await uploadMedia(media.buffer, 'file', media.filename)
          lastRes = await postMessage(chatId, 'file', { file_key: fileKey }, replyId)
        }
      }
      if (text) {
        lastRes = await postMessage(chatId, 'text', { text }, replyId)
      }
      return lastRes
    },
    sendFile: async (/** @type {string} */ chatId, /** @type {string} */ file, /** @type {string} */ name = 'file.bin') => {
      const media = await resolveMediaBuffer({ data: { file, name } }, { fetchImpl, checkPublicUrl })
      if (!media) throw new Error('无法读取待发送文件')
      const fileKey = await uploadMedia(media.buffer, 'file', name || media.filename)
      return postMessage(chatId, 'file', { file_key: fileKey })
    },
    quote: async (/** @type {{ chatId: string, messageId?: string }} */ msg, /** @type {Array<Record<string, unknown>>} */ segs) => {
      const { text } = extractOutboundParts(segs)
      return postMessage(msg.chatId, 'text', { text }, msg.messageId || '')
    },
    meta: () => ({ id: PLATFORM, label: '飞书 / Lark', caps: FEISHU_CAPS, l2Caps: FEISHU_L2_CAPS }),
  }

  return channel
}

/** @param {Parameters<typeof createFeishuChannel>[0]} [ctx] */
export function createFeishuAdapter(ctx = {}) {
  return createPlatformAdapter({ platform: PLATFORM, label: '飞书 / Lark', transport: createFeishuChannel(ctx) })
}
