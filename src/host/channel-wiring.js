// @ts-check
// 平台连接管理器装配、入站事件串行分发与宿主模型列表缓存（从 src/host.js 拆出）。

import { createChannelManager } from '../channels/manager.js'
import { createPlatformChannels } from '../channels/registry.js'
import { modelReasoning, modelVision } from '../core/llm.js'

/** @typedef {Record<string, unknown>} DynamicRecord */

/**
 * 创建并接线多平台渠道管理器、兼容 onebot 表面与模型能力缓存。
 * @param {object} deps
 * @param {DynamicRecord} deps.ctx
 * @param {() => DynamicRecord} deps.getConfig
 * @param {{ child: (name: string) => unknown }} deps.logger
 * @param {{ info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, debug: (...a: unknown[]) => void, error: (...a: unknown[]) => void }} deps.log
 * @param {() => DynamicRecord | null} deps.getHub
 * @param {() => { emit: (ev: string, ...args: unknown[]) => void } | null} deps.getMods
 * @param {() => { handleReply: (chatId: string, userId: string, text: string) => boolean } | null} deps.getDangerGuard
 * @param {() => { handleReply: (chatId: string, userId: string, text: string) => boolean } | null} deps.getApprovalRelay
 */
export function createHostChannels({
  ctx,
  getConfig,
  logger,
  log,
  getHub,
  getMods,
  getDangerGuard,
  getApprovalRelay,
}) {
  const managerFactory = /** @type {(opts: Record<string, unknown>) => DynamicRecord} */ (createChannelManager)
  const channels = managerFactory({ log: logger.child('platforms') })
  const addChannel = /** @type {(ch: unknown) => void} */ (channels.add)
  for (const channel of createPlatformChannels({
    getConfig,
    log: logger,
    canReplayDelivery: (/** @type {unknown} */ item) => /** @type {{ canReplayDelivery?: (x: unknown) => boolean } | null} */ (getHub())?.canReplayDelivery?.(item) === true,
  })) {
    addChannel(channel)
  }

  const getChannel = /** @type {(id: string) => Record<string, unknown>} */ (channels.get)
  const qq = /** @type {{ call: (a: string, p?: unknown, o?: unknown) => Promise<unknown>, state: () => string, start: () => void, stop: () => void, restart: () => void, resetInbox: () => void, resetAccount: () => void, outbox: unknown, setOutboxBarrier?: (fn: (chatId: string) => Promise<unknown>) => void }} */ (getChannel('qq'))
  /** @type {Map<string, Promise<void>>} */
  const inboundChains = new Map()
  const onebot = {
    /** @param {string} a @param {unknown} [p] @param {unknown} [o] */
    call: (a, p, o) => qq.call(a, p, o),
    get state() { return qq.state() },
    start: () => qq.start(),
    stop: () => qq.stop(),
    restart: () => qq.restart(),
  }

  const subscribe = /** @type {(fn: (e: DynamicRecord) => void) => void} */ (channels.on)
  subscribe((e) => {
    const mods = getMods()
    if (e.type === 'state') {
      mods?.emit('platform/state', { platform: e.platform, state: e.state })
      if (e.platform === 'qq') mods?.emit('onebot/state', e.state)
      return
    }
    if (e.type === 'raw') {
      mods?.emit('platform/raw', { platform: e.platform, event: e.event })
      if (e.platform === 'qq') mods?.emit('onebot', e.event)
      return
    }
    const hub = /** @type {{ onMessage: (m: DynamicRecord) => Promise<void>, onPoke: (p: unknown) => Promise<void>, onNotice: (n: unknown) => Promise<void>, onDelivered: (e: unknown) => void } | null} */ (getHub())
    if (!hub) return
    if (e.type === 'message') {
      const msg = /** @type {DynamicRecord & { chatId: string, kind?: string, recovered?: boolean, userId: string, raw?: { message?: { type?: string, data?: { text?: unknown } }[] } }} */ (e.msg)
      const dangerGuard = getDangerGuard()
      if (dangerGuard && msg.kind === 'private' && !msg.recovered) {
        const raw = msg.raw
        const text = Array.isArray(raw?.message)
          ? raw.message.filter((seg) => seg && seg.type === 'text').map((seg) => String(seg.data?.text || '')).join('')
          : ''
        if (dangerGuard.handleReply(msg.chatId, msg.userId, text)) return
        if (getApprovalRelay()?.handleReply(msg.chatId, msg.userId, text)) return
      }
      const key = msg.chatId
      const previous = inboundChains.get(key) || Promise.resolve()
      const run = previous.then(() => hub.onMessage(msg)).catch((err) => {
        const error = err instanceof Error ? err : new Error(String(err))
        log.error(
          `处理消息出错（${msg?.chatId || '?'}）：`,
          error.message,
          String(error.stack || '').split('\n').slice(1, 4).map((l) => l.trim()).join(' | '),
        )
      })
      const tail = run.finally(() => { if (inboundChains.get(key) === tail) inboundChains.delete(key) })
      tail.catch(() => {})
      inboundChains.set(key, tail)
    } else if (e.type === 'poke') {
      hub.onPoke(e.poke).catch((err) => log.error('处理戳一戳出错：', err instanceof Error ? err.message : String(err)))
    } else if (e.type === 'notice') {
      hub.onNotice(e.notice).catch((err) => log.debug('处理通知出错：', err instanceof Error ? err.message : String(err)))
    } else if (e.type === 'delivered') {
      hub.onDelivered(e)
    }
  })

  /** @type {{ provider: string, model: string, name: string, reasoning: unknown, vision: unknown }[] | null} */
  let modelCache = null

  async function listModels() {
    const getFn = /** @type {((name: string) => unknown) | undefined} */ (ctx.get)
    const llm = /** @type {{ listProviders: () => unknown[], listModels: (p: string) => Promise<{ id?: string, model?: string, name?: string }[]> }} */ (ctx.llm || getFn?.call(ctx, 'llm'))
    /** @type {{ provider: string, model: string, name: string, reasoning: unknown, vision: unknown }[]} */
    const out = []
    for (const p of llm.listProviders() || []) {
      const providerObj = typeof p === 'string' ? null : /** @type {{ provider?: string, id?: string, name?: string }} */ (p)
      const provider = typeof p === 'string' ? p : String(providerObj?.provider || providerObj?.id || providerObj?.name || '')
      try {
        for (const m of (await llm.listModels(provider)) || []) {
          const model = String(m.id || m.model || '')
          out.push({
            provider,
            model,
            name: m.name || model,
            reasoning: await modelReasoning(ctx, provider, model),
            vision: await modelVision(ctx, provider, model),
          })
        }
      } catch {}
    }
    if (out.length) modelCache = out
    return out
  }
  setTimeout(() => { listModels().catch(() => {}) }, 3000).unref?.()

  return {
    channels,
    qq,
    onebot,
    outbox: qq.outbox,
    listModels,
    availableModels: () => modelCache,
  }
}

/**
 * 为聊天中枢创建表情库与语音模块代理：模块未开启时安全返回空或明确提示。
 * @param {(id: string) => Record<string, (...a: unknown[]) => unknown> | null} use
 */
export function createMediaProxies(use) {
  const stickers = {
    match: (/** @type {unknown} */ q) => use('stickers')?.match?.(q) ?? null,
    segmentFor: (/** @type {unknown} */ it) => use('stickers')?.segmentFor?.(it) ?? null,
    markUsed: (/** @type {unknown} */ md5) => use('stickers')?.markUsed?.(md5),
    pickForReply: (/** @type {unknown} */ t) => use('stickers')?.pickForReply?.(t) ?? null,
    collect: async (/** @type {unknown} */ s, /** @type {unknown} */ chatId) => (
      use('stickers')?.collect ? use('stickers')?.collect(s, chatId) : { ok: false, reason: '表情包模块关着' }
    ),
    library: () => use('stickers')?.library?.() ?? { items: [] },
  }
  const tts = {
    speak: async (/** @type {string} */ text) => {
      const v = use('voice')
      if (!v?.speak) throw new Error('语音模块关着')
      return v.speak(text)
    },
  }
  return { stickers, tts }
}

/**
 * 构造消息中枢扩展钩子表（隔离对 mods / bridge 的延迟读取）。
 * @param {object} deps
 * @param {() => { claim: (e: string, ...a: unknown[]) => unknown, filter: (e: string, v: unknown, ...a: unknown[]) => unknown, filterSync: (e: string, v: unknown, ...a: unknown[]) => unknown, emit: (e: string, ...a: unknown[]) => void } | null} deps.getMods
 * @param {() => { deniedTools: () => string[] } | null} deps.getBridge
 */
export function createHubHooks({ getMods, getBridge }) {
  return {
    message: (/** @type {unknown} */ msg) => getMods()?.claim('message', msg),
    reply: (/** @type {unknown} */ text, /** @type {unknown} */ info) => getMods()?.filter('reply', text, info),
    secrets: () => [],
    deniedTools: () => getBridge()?.deniedTools() || [],
    groupDecide: (/** @type {unknown} */ decision, /** @type {unknown} */ info) => getMods()?.filter('group/decide', decision, info),
    prompt: (/** @type {unknown} */ content, /** @type {unknown} */ info) => getMods()?.filter('prompt', content, info),
    items: (/** @type {unknown} */ items, /** @type {unknown} */ info) => getMods()?.filter('reply/items', items, info),
    send: (/** @type {unknown} */ message, /** @type {unknown} */ info) => getMods()?.filter('send', message, info),
    model: (/** @type {unknown} */ sel, /** @type {unknown} */ chat) => getMods()?.filterSync('model', sel, chat),
    poke: (/** @type {unknown} */ ev) => getMods()?.claim('poke', ev),
    journal: (/** @type {unknown} */ row) => getMods()?.emit('chat/log', row),
  }
}
