// 企业微信平台适配器：支持加密 Webhook 回调（GET echostr 核验 + SHA1 验签 + AES-256-CBC 解密）、可选 WS 中继与媒体收发。

import { createPlatformAdapter } from '../adapter-facade.js'
import { parseChat } from '../ids.js'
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
  decryptWecomAes,
  isTimestampFresh,
  verifyWecomSignature,
} from '../shared/webhook-crypto.js'
import { createReconnectingWsClient } from '../shared/ws-client.js'
import { assertPublicUrl, readResponseBytes } from '../../core/net.js'

export const PLATFORM = 'wecom'

export const WECOM_CAPS = Object.freeze({
  faces: false, stickers: false, voice: false, files: true, recall: false, poke: false,
  react: false, typing: false, history: false, forward: false, card: false,
  friendRequests: false, groupRequests: false, profile: false, groupAdmin: false,
})

export const WECOM_L2_CAPS = Object.freeze({
  ...WECOM_CAPS,
  text: true,
  reply: true,
  images: true,
  quote: false,
  markdown: true,
  qrLogin: false,
  audioNative: false,
  threads: false,
})

const API_BASE = 'https://qyapi.weixin.qq.com'

/**
 * 极简安全 XML 标签抽取（线性 indexOf 切片，无回溯 ReDoS 与实体展开 XXE）。
 * @param {string} xml
 * @param {string} tag
 */
export function extractXmlTag(xml, tag) {
  const src = String(xml || '')
  const safeTag = tag.replace(/[^A-Za-z0-9_:-]/g, '')
  if (!safeTag) return ''
  const lower = src.toLowerCase()
  const openTag = `<${safeTag.toLowerCase()}>`
  const closeTag = `</${safeTag.toLowerCase()}>`
  const start = lower.indexOf(openTag)
  if (start < 0) return ''
  const bodyStart = start + openTag.length
  const end = lower.indexOf(closeTag, bodyStart)
  if (end < 0) return ''
  let inner = src.slice(bodyStart, end).trim()
  if (inner.startsWith('<![CDATA[') && inner.endsWith(']]>')) {
    inner = inner.slice(9, -3).trim()
  }
  return inner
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
export function createWeComChannel(deps = {}) {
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
    const root = /** @type {{ enabled?: boolean, platforms?: { wecom?: Record<string, unknown> } } | undefined} */ (getConfig?.())
    const w = root?.platforms?.wecom || {}
    return {
      globalEnabled: Boolean(root?.enabled),
      enabled: Boolean(w.enabled),
      mode: String(w.mode || 'webhook').trim().toLowerCase() === 'ws' ? 'ws' : 'webhook',
      corpId: String(w.corpId || '').trim(),
      agentId: String(w.agentId || '').trim(),
      secret: String(w.secret || '').trim(),
      token: String(w.token || '').trim(),
      encodingAesKey: String(w.encodingAesKey || '').trim(),
      wsUrl: String(w.wsUrl || '').trim(),
      ownerId: String(w.ownerId || w.ownerQQ || '').trim(),
      allow: /** @type {{ private?: unknown[], groups?: unknown[] } | undefined} */ (w.allow),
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
      if (!c.corpId || !c.secret) throw new Error('企业微信 CorpID / Secret 未配置')
      const url = `${API_BASE}/cgi-bin/gettoken?corpid=${encodeURIComponent(c.corpId)}&corpsecret=${encodeURIComponent(c.secret)}`
      await checkPublicUrl(url)
      const res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(15_000) })
      const json = /** @type {{ errcode?: number, errmsg?: string, access_token?: string, expires_in?: number }} */ (
        await res.json().catch(() => ({}))
      )
      if (!res.ok || json.errcode !== 0 || !json.access_token) {
        throw new Error(`获取企业微信 access_token 失败：${json.errmsg || `HTTP ${res.status}`}`)
      }
      return { token: json.access_token, expiresInSec: Number(json.expires_in || 7200) }
    },
  })

  /** @param {string} mediaId @param {'image' | 'file'} type */
  async function downloadMedia(mediaId, type) {
    const tok = await tokenCache.get()
    const url = `${API_BASE}/cgi-bin/media/get?access_token=${encodeURIComponent(tok)}&media_id=${encodeURIComponent(mediaId)}`
    await checkPublicUrl(url)
    const res = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(20_000), redirect: 'error' })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new Error(`下载企业微信媒体失败（HTTP ${res.status}）`)
    }
    const buf = await readResponseBytes(res, 20 * 1024 * 1024, '企业微信媒体体积超过上限')
    const mime = String(res.headers?.get?.('content-type') || (type === 'image' ? 'image/jpeg' : 'application/octet-stream')).split(';')[0].trim()
    return { buf, mime }
  }

  /** @param {string} xmlText */
  async function handlePlainXml(xmlText) {
    const msgType = extractXmlTag(xmlText, 'MsgType')
    if (!msgType || msgType === 'event') return
    const msgId = extractXmlTag(xmlText, 'MsgId')
    if (msgId && dedupe.seen(`msg:${msgId}`)) return

    const userId = extractXmlTag(xmlText, 'FromUserName')
    const chatIdField = extractXmlTag(xmlText, 'ChatId')
    const kind = chatIdField ? 'group' : 'private'
    const peerId = chatIdField || userId
    if (!peerId || !userId) return

    const c = cfg()
    if (!isAllowedInbound({ cfg: c, platform: PLATFORM, kind, userId, groupId: chatIdField })) return

    let text = ''
    /** @type {Array<Record<string, unknown>>} */
    const images = []
    /** @type {Array<Record<string, unknown>>} */
    const files = []
    const mediaId = extractXmlTag(xmlText, 'MediaId')

    if (msgType === 'text') {
      text = extractXmlTag(xmlText, 'Content')
    } else if (msgType === 'image' && mediaId) {
      try {
        const dl = await downloadMedia(mediaId, 'image')
        images.push({ type: 'image', data: { file: `base64://${dl.buf.toString('base64')}` }, mediaType: dl.mime })
      } catch (err) {
        log.warn?.('企业微信下载图片失败：', errMsg(err))
      }
    } else if ((msgType === 'file' || msgType === 'voice') && mediaId) {
      try {
        const dl = await downloadMedia(mediaId, 'file')
        files.push({ type: 'file', data: { name: extractXmlTag(xmlText, 'FileName') || `${msgType}.bin`, file: `base64://${dl.buf.toString('base64')}` }, mediaType: dl.mime })
      } catch (err) {
        log.warn?.('企业微信下载文件失败：', errMsg(err))
      }
    }

    emit({
      type: 'message',
      msg: buildInboundMessage({
        platform: PLATFORM,
        kind,
        peerId,
        userId,
        groupId: chatIdField,
        text: text.trim(),
        mentioned: true,
        messageId: msgId,
        selfId: c.agentId || c.corpId,
        images,
        files,
        raw: xmlText,
      }),
    })
  }

  /** @param {Record<string, unknown>} req */
  async function handleWebhook(req) {
    const c = cfg()
    if (!c.globalEnabled || !c.enabled || c.mode !== 'webhook') {
      return { status: 404, body: { ok: false, message: '企业微信 Webhook 模式未启用' } }
    }
    if (!c.token || !c.encodingAesKey) {
      return { status: 403, body: { ok: false, message: '缺少企业微信回调 Token 或 EncodingAESKey' } }
    }
    const q = /** @type {Record<string, string>} */ (req.query || {})
    const sig = String(q.msg_signature || '')
    const timestamp = String(q.timestamp || '')
    const nonce = String(q.nonce || '')
    const method = String(req.method || 'GET').toUpperCase()
    if (!isTimestampFresh(timestamp, 300, now())) {
      return { status: 401, body: { ok: false, message: '企业微信回调时间戳缺失或已过期' } }
    }

    if (method === 'GET') {
      const echostr = String(q.echostr || '')
      if (!echostr || !verifyWecomSignature({ token: c.token, timestamp, nonce, msgEncrypt: echostr, signature: sig })) {
        return { status: 401, body: { ok: false, message: '企业微信 echostr 签名验证失败' } }
      }
      const { message } = decryptWecomAes({ encodingAesKey: c.encodingAesKey, cipherBase64: echostr, expectedReceiveId: c.corpId })
      return { status: 200, contentType: 'text/plain; charset=utf-8', body: message }
    }

    const rawBody = /** @type {Buffer | string} */ (req.rawBody || req.bodyText || '')
    const bodyText = String(req.bodyText || '')
    assertWebhookBodySize(rawBody, 1024 * 1024)
    const msgEncrypt = extractXmlTag(bodyText, 'Encrypt')
    if (!msgEncrypt || !verifyWecomSignature({ token: c.token, timestamp, nonce, msgEncrypt, signature: sig })) {
      return { status: 401, body: { ok: false, message: '企业微信消息签名验证失败' } }
    }
    const { message: plainXml } = decryptWecomAes({
      encodingAesKey: c.encodingAesKey,
      cipherBase64: msgEncrypt,
      expectedReceiveId: c.corpId,
    })
    void handlePlainXml(plainXml).catch((err) => log.warn?.('企业微信入站消息处理失败：', errMsg(err)))
    return { status: 200, contentType: 'text/plain; charset=utf-8', body: 'success' }
  }

  /** @param {Buffer} buf @param {'image' | 'file'} type @param {string} [filename] */
  async function uploadMedia(buf, type, filename = 'media.bin') {
    const tok = await tokenCache.get()
    const url = `${API_BASE}/cgi-bin/media/upload?access_token=${encodeURIComponent(tok)}&type=${type}`
    await checkPublicUrl(url)
    const form = new FormData()
    form.set('media', new Blob([new Uint8Array(buf)]), filename)
    const res = await fetchImpl(url, { method: 'POST', body: form, signal: AbortSignal.timeout(25_000) })
    const json = /** @type {{ errcode?: number, errmsg?: string, media_id?: string }} */ (await res.json().catch(() => ({})))
    if (!res.ok || json.errcode !== 0 || !json.media_id) {
      throw new Error(`上传企业微信媒体失败：${json.errmsg || `HTTP ${res.status}`}`)
    }
    return json.media_id
  }

  /** @param {string} chatId @param {Record<string, unknown>} payload */
  async function postWecomMessage(chatId, payload) {
    const target = parseChat(chatId)
    if (!target || target.platform !== PLATFORM) throw new Error(`不是企业微信会话：${chatId}`)
    const c = cfg()
    const tok = await tokenCache.get()
    const isGroup = target.kind === 'group'
    const path = isGroup ? '/cgi-bin/appchat/send' : '/cgi-bin/message/send'
    const url = `${API_BASE}${path}?access_token=${encodeURIComponent(tok)}`
    await checkPublicUrl(url)
    const body = isGroup
      ? { chatid: target.id, ...payload }
      : { touser: target.id, agentid: Number(c.agentId) || c.agentId, ...payload }
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    const json = /** @type {{ errcode?: number, errmsg?: string, msgid?: string }} */ (await res.json().catch(() => ({})))
    if (json.errcode === 40014 || json.errcode === 42001) tokenCache.invalidate()
    if (!res.ok || (json.errcode !== undefined && json.errcode !== 0)) {
      throw new Error(`发送企业微信消息失败：${json.errmsg || `HTTP ${res.status}`}`)
    }
    return { messageId: String(json.msgid || '') }
  }

  /** @param {string} chatId @param {Array<Record<string, unknown>>} segments */
  async function sendSegments(chatId, segments) {
    const { text, image, files } = extractOutboundParts(segments)
    let last = { messageId: '' }
    if (image) {
      const media = await resolveMediaBuffer(image, { fetchImpl, checkPublicUrl })
      if (media) {
        const mediaId = await uploadMedia(media.buffer, 'image', media.filename)
        last = await postWecomMessage(chatId, { msgtype: 'image', image: { media_id: mediaId } })
      }
    }
    for (const f of files) {
      const media = await resolveMediaBuffer(f, { fetchImpl, checkPublicUrl })
      if (media) {
        const mediaId = await uploadMedia(media.buffer, 'file', media.filename)
        last = await postWecomMessage(chatId, { msgtype: 'file', file: { media_id: mediaId } })
      }
    }
    if (text) {
      last = await postWecomMessage(chatId, { msgtype: 'text', text: { content: text } })
    }
    return last
  }

  const channel = {
    platform: PLATFORM,
    label: '企业微信',
    caps: WECOM_CAPS,
    l2Caps: WECOM_L2_CAPS,
    ready: () => state === 'connected',
    state: () => state,
    selfId: () => cfg().agentId || cfg().corpId,
    on: (/** @type {(ev: Record<string, unknown>) => void} */ fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    start: async () => {
      const c = cfg()
      if (!c.globalEnabled || !c.enabled || !c.corpId || !c.secret) {
        setState('stopped')
        return
      }
      lastError = ''
      unregisterHook?.()
      unregisterHook = registerWebhook?.(PLATFORM, handleWebhook) || null
      if (c.mode === 'ws') {
        if (!c.wsUrl) {
          lastError = '企业微信 WS 模式需要配置 wsUrl'
          setState('stopped')
          return
        }
        if (!wsClient) {
          wsClient = createReconnectingWsClient({
            log,
            wsFactory,
            url: () => assertSafeWsUrl(cfg().wsUrl, '企业微信 WS'),
            headers: () => ({ authorization: `Bearer ${cfg().token}` }),
            onBuildHeartbeat: () => JSON.stringify({ type: 'ping' }),
            onMessage: (d) => {
              const s = String(d || '').trim()
              if (s.startsWith('<')) void handlePlainXml(s)
              else {
                try {
                  const obj = JSON.parse(s)
                  if (obj?.xml) void handlePlainXml(String(obj.xml))
                } catch (err) {
                  log.warn?.('企业微信 WS 消息解析失败：', errMsg(err))
                }
              }
            },
            onError: (msg) => { lastError = msg },
            onState: (next) => setState(next),
          })
        }
        wsClient.start()
        return
      }
      await tokenCache.get().catch((e) => { lastError = errMsg(e); throw e })
      setState('connected')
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
      listeners.clear()
    },
    status: async () => ({
      state,
      login: cfg().corpId ? { uin: cfg().corpId, nickname: cfg().agentId || '企业微信应用' } : null,
      endpoint: { mode: cfg().mode },
      problem: state === 'connected' ? '' : (cfg().corpId ? lastError : '企业微信 CorpID / Secret 未配置'),
    }),
    send: sendSegments,
    sendFile: async (/** @type {string} */ chatId, /** @type {string} */ file, /** @type {string} */ name = 'file.bin') =>
      sendSegments(chatId, [{ type: 'file', data: { file, name } }]),
    meta: () => ({ id: PLATFORM, label: '企业微信', caps: WECOM_CAPS, l2Caps: WECOM_L2_CAPS }),
  }

  return channel
}

/** @param {Parameters<typeof createWeComChannel>[0]} [ctx] */
export function createWeComAdapter(ctx = {}) {
  return createPlatformAdapter({ platform: PLATFORM, label: '企业微信', transport: createWeComChannel(ctx) })
}
