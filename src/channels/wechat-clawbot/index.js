// 微信 ClawBot / iLink 适配器：接入统一 core.qr 扫码登录、0o600 原子凭据保护、长轮询消息收发与托管 FFmpeg 音频优雅降级。

import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { createPlatformAdapter } from '../adapter-facade.js'
import { parseChat } from '../ids.js'
import {
  buildInboundMessage,
  createDedupeCache,
  errMsg,
  extractOutboundParts,
  fetchPublicMedia,
  isAllowedInbound,
  resolveMediaBuffer,
} from '../shared/adapter-helpers.js'
import { sniffAudioFormat, transcodeAudio } from '../shared/audio-transcode.js'
import { assertPublicUrl } from '../../core/net.js'
import { registerSecret } from '../../core/redact.js'

export const PLATFORM = 'wechat-clawbot'

export const WECHAT_CAPS = Object.freeze({
  faces: false, stickers: false, voice: false, files: true, recall: false, poke: false,
  react: false, typing: false, history: false, forward: false, card: false,
  friendRequests: false, groupRequests: false, profile: false, groupAdmin: false,
})

export const WECHAT_L2_CAPS = Object.freeze({
  ...WECHAT_CAPS,
  text: true,
  reply: true,
  images: true,
  quote: true,
  markdown: false,
  qrLogin: true,
  audioNative: false,
  threads: false,
})

const DEFAULT_API_BASE = 'https://ilinkai.weixin.qq.com'

/**
 * 可取消、不阻塞退出的异步等待。
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = () => { clearTimeout(timer); resolve(undefined) }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(undefined)
    }, ms)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * @param {{
 *   getConfig?: () => Record<string, unknown>,
 *   log?: { info?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void, debug?: (...a: unknown[]) => void },
 *   fetchImpl?: typeof globalThis.fetch,
 *   checkPublicUrl?: typeof assertPublicUrl,
 *   dataDir?: (platform: string, ...parts: string[]) => string,
 *   qrFor?: (platform: string) => {
 *     create: (input: Record<string, unknown>) => Record<string, unknown> | null,
 *     poll: (id: string) => Promise<Record<string, unknown> | null>,
 *     cancel: (id: string) => Record<string, unknown> | null,
 *     dispose?: () => void,
 *   } | undefined,
 *   getFfmpegPath?: () => string,
 *   transcodeAudioImpl?: typeof transcodeAudio,
 *   now?: () => number,
 * }} [deps]
 */
export function createWeChatClawBotChannel(deps = {}) {
  const {
    getConfig,
    log = {},
    fetchImpl = globalThis.fetch,
    checkPublicUrl = assertPublicUrl,
    dataDir,
    qrFor,
    getFfmpegPath = () => '',
    transcodeAudioImpl = transcodeAudio,
    now = () => Date.now(),
  } = deps

  /** @type {Set<(ev: Record<string, unknown>) => void>} */
  const listeners = new Set()
  const dedupe = createDedupeCache({ now })
  /** @type {Map<string, string>} */
  const contextTokens = new Map()
  let state = 'stopped'
  let lastError = ''
  let running = false
  let generation = 0
  /** @type {AbortController | null} */
  let pollCtl = null

  /** @type {{ botToken: string, botId: string, baseUrl: string, ilinkUserId: string, getUpdatesBuf: string, updatedAt: number }} */
  let cred = { botToken: '', botId: '', baseUrl: '', ilinkUserId: '', getUpdatesBuf: '', updatedAt: 0 }
  let credLoaded = false

  const authFilePath = () => (typeof dataDir === 'function' ? dataDir(PLATFORM, 'clawbot-auth.json') : '')

  const cfg = () => {
    const root = /** @type {{ enabled?: boolean, local?: { ffmpegPath?: string }, platforms?: { ['wechat-clawbot']?: Record<string, unknown> } } | undefined} */ (getConfig?.())
    const w = root?.platforms?.[PLATFORM] || {}
    return {
      globalEnabled: Boolean(root?.enabled),
      enabled: Boolean(w.enabled),
      apiBase: String(cred.baseUrl || w.apiBase || DEFAULT_API_BASE).trim().replace(/\/+$/, ''),
      botType: String(w.botType || '3').trim() || '3',
      configToken: String(w.botToken || '').trim(),
      ownerId: String(w.ownerId || w.ownerQQ || '').trim(),
      allow: /** @type {{ private?: unknown[], groups?: unknown[] } | undefined} */ (w.allow),
      configuredFfmpegPath: String(root?.local?.ffmpegPath || ''),
    }
  }

  const activeToken = () => cred.botToken || cfg().configToken

  function loadCred() {
    if (credLoaded) return cred
    credLoaded = true
    const file = authFilePath()
    if (!file || !existsSync(file)) return cred
    try {
      const parsed = /** @type {Record<string, unknown>} */ (JSON.parse(readFileSync(file, 'utf8')))
      if (parsed && typeof parsed === 'object') {
        cred = {
          botToken: String(parsed.botToken || ''),
          botId: String(parsed.botId || ''),
          baseUrl: String(parsed.baseUrl || ''),
          ilinkUserId: String(parsed.ilinkUserId || ''),
          getUpdatesBuf: String(parsed.getUpdatesBuf || ''),
          updatedAt: Number(parsed.updatedAt || 0),
        }
        registerSecret(cred.botToken)
      }
    } catch (error) {
      log.warn?.('读取微信 ClawBot 凭据失败，将重置内存凭据：', errMsg(error))
    }
    return cred
  }

  function persistCred() {
    const file = authFilePath()
    if (!file) return
    const dir = dirname(file)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try { chmodSync(dir, 0o700) } catch {}
    const tmp = `${file}.tmp-${process.pid}-${now().toString(36)}`
    writeFileSync(tmp, JSON.stringify({ ...cred, updatedAt: now() }, null, 2), { mode: 0o600 })
    try { chmodSync(tmp, 0o600) } catch {}
    renameSync(tmp, file)
    try { chmodSync(file, 0o600) } catch {}
    registerSecret(cred.botToken)
  }

  /** @param {Record<string, unknown>} ev */
  const emit = (ev) => { for (const fn of listeners) { try { fn(ev) } catch {} } }
  /** @param {string} next */
  const setState = (next) => { if (state === next) return; state = next; emit({ type: 'state', state: next }) }

  /** @param {string} path @param {Record<string, unknown>} body @param {{ signal?: AbortSignal, timeoutMs?: number }} [opts] */
  async function ilinkPost(path, body, { signal, timeoutMs = 40_000 } = {}) {
    const c = cfg()
    const tok = activeToken()
    if (!tok) throw new Error('微信 ClawBot 尚未扫码登录')
    const url = `${c.apiBase}${path}`
    await checkPublicUrl(url)
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(new Error('ClawBot 请求超时')), timeoutMs)
    const onAbort = () => ctl.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const uinB64 = Buffer.from(cred.ilinkUserId || cred.botId || '0', 'utf8').toString('base64')
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tok}`,
          AuthorizationType: 'ilink_bot_token',
          'X-WECHAT-UIN': uinB64,
        },
        body: JSON.stringify({ ...body, base_info: { channel_version: '1.0.0' } }),
        signal: ctl.signal,
      })
      const json = /** @type {Record<string, unknown>} */ (await res.json().catch(() => ({})))
      if (res.status === 401 || Number(json.errcode) === -14) {
        const err = Object.assign(new Error('微信 ClawBot 登录态已失效，请重新扫码'), { authExpired: true })
        throw err
      }
      if (!res.ok) throw new Error(`ClawBot ${path} HTTP ${res.status}`)
      return json
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /** @param {Record<string, unknown>} msg */
  async function handleInboundMessage(msg) {
    const msgId = String(msg.msg_id || msg.message_id || '')
    if (msgId && dedupe.seen(`msg:${msgId}`)) return
    if (Number(msg.message_type) === 2) return // BOT 自身出站回声过滤

    const fromUser = String(msg.from_user_id || '')
    const groupId = String(msg.group_id || msg.chat_id || '')
    const kind = groupId ? 'group' : 'private'
    const peerId = groupId || fromUser
    if (!peerId || !fromUser) return

    const c = cfg()
    if (!isAllowedInbound({ cfg: c, platform: PLATFORM, kind, userId: fromUser, groupId })) return

    if (typeof msg.context_token === 'string' && msg.context_token) {
      const ctxKey = `${PLATFORM}:${kind}:${peerId}`
      contextTokens.delete(ctxKey)
      contextTokens.set(ctxKey, msg.context_token)
      while (contextTokens.size > 512) {
        const oldest = contextTokens.keys().next().value
        if (oldest === undefined) break
        contextTokens.delete(oldest)
      }
    }

    const items = Array.isArray(msg.item_list) ? /** @type {Array<Record<string, unknown>>} */ (msg.item_list) : []
    /** @type {string[]} */
    const texts = []
    /** @type {Array<Record<string, unknown>>} */
    const images = []
    /** @type {Array<Record<string, unknown>>} */
    const files = []
    /** @type {Array<Record<string, unknown>>} */
    const records = []

    for (const item of items) {
      const itType = Number(item.type)
      if (itType === 1) {
        const t = /** @type {{ text?: unknown } | undefined} */ (item.text_item)
        if (t?.text) texts.push(String(t.text))
      } else if (itType === 2) {
        const img = /** @type {{ url?: string, data?: string } | undefined} */ (item.image_item)
        if (img?.data) {
          images.push({ type: 'image', data: { file: `base64://${img.data}` }, mediaType: 'image/jpeg' })
        } else if (img?.url && /^https?:\/\//i.test(img.url)) {
          try {
            const { buffer: b, mime } = await fetchPublicMedia(img.url, { fetchImpl, checkPublicUrl, timeoutMs: 15_000, label: '微信图片' })
            images.push({ type: 'image', data: { file: `base64://${b.toString('base64')}` }, mediaType: mime || 'image/jpeg' })
          } catch (error) {
            log.warn?.('微信图片拉取失败：', errMsg(error))
          }
        }
      } else if (itType === 3) {
        const v = /** @type {{ text?: unknown, data?: string } | undefined} */ (item.voice_item)
        if (v?.text) texts.push(String(v.text))
        if (v?.data) {
          const buf = Buffer.from(String(v.data), 'base64')
          const tr = await transcodeAudioImpl({
            inputBuffer: buf,
            targetFormat: 'wav',
            ffmpegPath: getFfmpegPath(),
            configuredFfmpegPath: c.configuredFfmpegPath,
          })
          if (tr.ok && tr.buffer) {
            records.push({ type: 'record', data: { file: `base64://${tr.buffer.toString('base64')}` }, mediaType: tr.mime || 'audio/wav' })
          } else {
            const fmt = sniffAudioFormat(buf)
            texts.push(`[收到一段语音（${fmt}）：${tr.message}]`)
            files.push({ type: 'file', data: { name: `voice.${fmt === 'unknown' ? 'bin' : fmt}`, file: `base64://${buf.toString('base64')}` } })
          }
        }
      } else if (itType === 4) {
        const f = /** @type {{ file_name?: string, data?: string } | undefined} */ (item.file_item)
        if (f?.data) files.push({ type: 'file', data: { name: String(f.file_name || 'file.bin'), file: `base64://${f.data}` } })
      }
    }

    emit({
      type: 'message',
      msg: buildInboundMessage({
        platform: PLATFORM,
        kind,
        peerId,
        userId: fromUser,
        groupId,
        text: texts.join('\n').trim(),
        mentioned: true,
        messageId: msgId,
        selfId: cred.botId || PLATFORM,
        images,
        files,
        records,
        raw: msg,
      }),
    })
  }

  /** @param {AbortController} ctl @param {number} gen */
  async function pollUpdatesLoop(ctl, gen) {
    let backoffMs = 1000
    while (running && generation === gen && !ctl.signal.aborted) {
      try {
        const res = await ilinkPost('/ilink/bot/getupdates', { get_updates_buf: cred.getUpdatesBuf || '' }, { signal: ctl.signal, timeoutMs: 40_000 })
        backoffMs = 1000
        setState('connected')
        if (typeof res.get_updates_buf === 'string' && res.get_updates_buf !== cred.getUpdatesBuf) {
          cred.getUpdatesBuf = res.get_updates_buf
          persistCred()
        }
        const list = Array.isArray(res.msgs) ? /** @type {Array<Record<string, unknown>>} */ (res.msgs) : []
        for (const m of list) {
          if (!running || generation !== gen || ctl.signal.aborted) break
          await handleInboundMessage(m).catch((err) => log.warn?.('ClawBot 处理消息失败：', errMsg(err)))
        }
      } catch (error) {
        if (!running || generation !== gen || ctl.signal.aborted) break
        lastError = errMsg(error)
        if (error && typeof error === 'object' && 'authExpired' in error && error.authExpired) {
          log.warn?.('微信 ClawBot 登录已失效，停止后台轮询')
          running = false
          setState('paused')
          return
        }
        setState('connecting')
        await sleep(backoffMs, ctl.signal)
        backoffMs = Math.min(30_000, backoffMs * 2)
      }
    }
  }

  const channel = {
    platform: PLATFORM,
    label: '微信 ClawBot',
    caps: WECHAT_CAPS,
    l2Caps: WECHAT_L2_CAPS,
    ready: () => {
      loadCred()
      return state === 'connected' && Boolean(activeToken())
    },
    state: () => state,
    selfId: () => {
      loadCred()
      return cred.botId || cred.ilinkUserId || ''
    },
    on: (/** @type {(ev: Record<string, unknown>) => void} */ fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    start: async () => {
      loadCred()
      const c = cfg()
      if (!c.globalEnabled || !c.enabled || !activeToken()) {
        setState('stopped')
        return
      }
      if (running) return
      lastError = ''
      running = true
      const gen = ++generation
      const ctl = new AbortController()
      pollCtl = ctl
      setState('connecting')
      void pollUpdatesLoop(ctl, gen)
    },
    stop: () => {
      running = false
      generation += 1
      try { pollCtl?.abort() } catch {}
      pollCtl = null
      setState('stopped')
    },
    restart: async () => {
      channel.stop()
      await channel.start()
    },
    dispose: () => {
      channel.stop()
      try { qrFor?.(PLATFORM)?.dispose?.() } catch {}
      dedupe.clear()
      contextTokens.clear()
      listeners.clear()
    },
    status: async () => {
      loadCred()
      return {
        state,
        login: activeToken() ? { uin: cred.botId || 'clawbot', nickname: cred.ilinkUserId || cred.botId || '已扫码微信 Bot' } : null,
        endpoint: { apiBase: cfg().apiBase },
        problem: state === 'connected' ? '' : (activeToken() ? lastError : '微信 ClawBot 尚未扫码登录'),
      }
    },
    /** @param {'start' | 'poll' | 'cancel' | 'logout'} action @param {Record<string, unknown>} [body] */
    async qrAction(action, body = {}) {
      loadCred()
      const qr = qrFor?.(PLATFORM)
      if (action === 'logout') {
        channel.stop()
        try { qr?.dispose?.() } catch {}
        cred = { botToken: '', botId: '', baseUrl: '', ilinkUserId: '', getUpdatesBuf: '', updatedAt: 0 }
        credLoaded = true
        const f = authFilePath()
        if (f && existsSync(f)) { try { unlinkSync(f) } catch {} }
        return { ok: true, message: '已退出微信 ClawBot 登录并清除本地凭据' }
      }
      if (!qr) throw new Error('宿主未注入平台 core.qr 扫码管理器')
      if (action === 'start') {
        const c = cfg()
        const qrUrl = `${c.apiBase}/ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(c.botType)}`
        await checkPublicUrl(qrUrl)
        const res = await fetchImpl(qrUrl, { method: 'GET', signal: AbortSignal.timeout(15_000) })
        const json = /** @type {{ qrcode?: string, qrcode_img_content?: string, errmsg?: string }} */ (await res.json().catch(() => ({})))
        const qrcode = String(json.qrcode || '').trim()
        const scanUrl = String(json.qrcode_img_content || '').trim()
        if (!res.ok || !qrcode || !scanUrl) throw new Error(`获取微信 ClawBot 二维码失败：${json.errmsg || `HTTP ${res.status}`}`)

        const session = qr.create({
          provider: PLATFORM,
          url: scanUrl,
          ttlMs: 180_000,
          meta: { source: 'ilink-bot' },
          pollFn: async () => {
            const pollUrl = `${c.apiBase}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`
            await checkPublicUrl(pollUrl)
            const pr = await fetchImpl(pollUrl, {
              method: 'GET',
              headers: { 'iLink-App-ClientVersion': '1' },
              signal: AbortSignal.timeout(15_000),
            })
            if (!pr.ok) return { status: 'error', message: `轮询扫码状态失败（HTTP ${pr.status}）` }
            const pj = /** @type {{ status?: string, bot_token?: string, ilink_bot_id?: string, baseurl?: string, ilink_user_id?: string }} */ (
              await pr.json().catch(() => ({}))
            )
            if (pj.status === 'wait') return { status: 'pending', message: '请用微信扫描二维码' }
            if (pj.status === 'scaned') return { status: 'scanned', message: '已扫码，请在微信上确认登录' }
            if (pj.status === 'expired') return { status: 'expired', message: '二维码已过期，请刷新' }
            if (pj.status === 'confirmed' && pj.bot_token) {
              const rawBase = String(pj.baseurl || '').trim()
              const parsedBase = rawBase ? URL.parse(rawBase) : null
              const safeBase = parsedBase && parsedBase.protocol === 'https:' && !parsedBase.username && !parsedBase.password
                ? parsedBase.toString().replace(/\/+$/, '')
                : ''
              return {
                status: 'confirmed',
                message: '微信 ClawBot 扫码登录成功',
                meta: { botId: String(pj.ilink_bot_id || ''), userId: String(pj.ilink_user_id || '') },
                credential: {
                  botToken: String(pj.bot_token),
                  botId: String(pj.ilink_bot_id || ''),
                  baseUrl: safeBase,
                  ilinkUserId: String(pj.ilink_user_id || ''),
                },
              }
            }
            return { status: 'pending', message: '等待扫码结果' }
          },
          onConfirmed: async (/** @type {{ credential?: Record<string, unknown> }} */ resObj) => {
            const cc = resObj?.credential
            if (!cc?.botToken) return
            cred = {
              botToken: String(cc.botToken),
              botId: String(cc.botId || ''),
              baseUrl: String(cc.baseUrl || ''),
              ilinkUserId: String(cc.ilinkUserId || ''),
              getUpdatesBuf: '',
              updatedAt: now(),
            }
            credLoaded = true
            persistCred()
            const curCfg = cfg()
            if (curCfg.globalEnabled && curCfg.enabled) await channel.restart()
          },
        })
        return { ok: true, session }
      }
      if (action === 'poll') {
        const id = String(body.id || '').trim()
        if (!id) return { ok: false, message: '缺少扫码会话 id' }
        const session = await qr.poll(id)
        return { ok: true, session, loggedIn: Boolean(activeToken()) }
      }
      if (action === 'cancel') {
        const id = String(body.id || '').trim()
        if (!id) return { ok: false, message: '缺少扫码会话 id' }
        return { ok: true, session: qr.cancel(id) }
      }
      return { ok: false, message: '未知扫码动作' }
    },
    send: async (/** @type {string} */ chatId, /** @type {Array<Record<string, unknown>>} */ segments) => {
      loadCred()
      const target = parseChat(chatId)
      if (!target || target.platform !== PLATFORM) throw new Error(`不是微信 ClawBot 会话：${chatId}`)
      const { text, image, files } = extractOutboundParts(segments)
      /** @type {Array<Record<string, unknown>>} */
      const itemList = []
      if (text) itemList.push({ type: 1, text_item: { text } })
      if (image) {
        const m = await resolveMediaBuffer(image, { fetchImpl, checkPublicUrl })
        if (m) itemList.push({ type: 2, image_item: { data: m.buffer.toString('base64') } })
      }
      for (const f of files) {
        const m = await resolveMediaBuffer(f, { fetchImpl, checkPublicUrl })
        if (m) itemList.push({ type: 4, file_item: { file_name: m.filename, data: m.buffer.toString('base64') } })
      }
      if (!itemList.length) return { messageId: '' }
      const clientId = `aurabot-${randomUUID().slice(0, 12)}`
      const ctxTok = contextTokens.get(chatId) || ''
      const res = await ilinkPost('/ilink/bot/sendmessage', {
        msg: {
          from_user_id: '',
          to_user_id: target.id,
          client_id: clientId,
          message_type: 2,
          message_state: 2,
          ...(ctxTok ? { context_token: ctxTok } : {}),
          item_list: itemList,
        },
      })
      return { messageId: String(res.msg_id || clientId) }
    },
    sendFile: async (/** @type {string} */ chatId, /** @type {string} */ file, /** @type {string} */ name = 'file.bin') =>
      channel.send(chatId, [{ type: 'file', data: { file, name } }]),
    quote: async (/** @type {{ chatId: string, messageId?: string }} */ msg, /** @type {Array<Record<string, unknown>>} */ segs) =>
      channel.send(msg.chatId, segs),
    meta: () => ({ id: PLATFORM, label: '微信 ClawBot', caps: WECHAT_CAPS, l2Caps: WECHAT_L2_CAPS }),
  }

  loadCred()
  return channel
}

/** @param {Parameters<typeof createWeChatClawBotChannel>[0]} [ctx] */
export function createWeChatClawBotAdapter(ctx = {}) {
  return createPlatformAdapter({ platform: PLATFORM, label: '微信 ClawBot', transport: createWeChatClawBotChannel(ctx) })
}
