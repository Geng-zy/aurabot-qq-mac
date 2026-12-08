// 统一的 PlatformAdapter 外形，参考 AstrBot：
// meta / run / convert / sendBySession / commitEvent + 原有 Channel 生命周期。
// 各平台只负责 transport（收原始事件、发平台消息），不再各自实现一套宿主接口。
const WRAPPER_KEYS = new Set([
  'platform', 'label', 'caps', 'meta', 'run', 'start', 'stop', 'restart', 'ready', 'state',
  'status', 'on', 'convert', 'send', 'sendBySession', 'commitEvent', 'transport',
])

/**
 * @typedef {Record<string, unknown>} FacadeRec
 * @typedef {{
 *   caps?: Record<string, boolean>,
 *   meta?: () => FacadeRec,
 *   start: () => unknown,
 *   stop: () => unknown,
 *   restart?: () => unknown,
 *   ready: () => boolean,
 *   state?: () => string,
 *   status?: () => Promise<FacadeRec>,
 *   on: (fn: (e: FacadeRec) => void) => () => void,
 *   convert?: (raw: FacadeRec) => unknown,
 *   send: (chatId: string, segments: FacadeRec[], opts?: FacadeRec) => Promise<unknown>,
 * } & FacadeRec} AdapterTransport
 * @param {string | { chatId?: unknown, kind?: string, groupId?: unknown, userId?: unknown } | null | undefined} session
 * @param {string} platform
 */
export function sessionChatId(session, platform) {
  if (typeof session === 'string') return session
  if (session?.chatId) return String(session.chatId)
  if (session?.kind === 'group' && session.groupId) return `${platform}:group:${session.groupId}`
  if (session?.kind === 'private' && session.userId) return `${platform}:private:${session.userId}`
  return ''
}

/**
 * @param {{
 *   platform: string,
 *   label: string,
 *   transport: AdapterTransport,
 *   sessionToChatId?: typeof sessionChatId,
 * }} opts
 */
export function createPlatformAdapter({ platform, label, transport, sessionToChatId = sessionChatId }) {
  if (!transport) throw new Error(`${platform} 适配器缺少 transport`)
  /** @type {FacadeRec & { platform: string, label: string, caps: Record<string, boolean>, convert: (raw: FacadeRec) => unknown }} */
  const adapter = {
    platform,
    label,
    caps: transport.caps || {},
    meta: () => transport.meta?.() || ({ id: platform, label, caps: transport.caps || {} }),
    run: () => transport.start(),
    start: () => transport.start(),
    stop: () => transport.stop(),
    restart: () => transport.restart?.(),
    ready: () => transport.ready(),
    state: () => transport.state?.(),
    status: () => transport.status?.(),
    on: (/** @type {(e: FacadeRec) => void} */ fn) => transport.on(fn),
    convert: (/** @type {FacadeRec} */ raw) => transport.convert?.(raw),
    send: (/** @type {string} */ chatId, /** @type {FacadeRec[]} */ segments, /** @type {FacadeRec} */ opts) => transport.send(chatId, segments, opts),
    sendBySession: (/** @type {Parameters<typeof sessionChatId>[0]} */ session, /** @type {FacadeRec[]} */ segments, /** @type {FacadeRec} */ opts) => transport.send(sessionToChatId(session, platform), segments, opts),
    commitEvent: (/** @type {(e: FacadeRec) => void} */ fn) => transport.on(fn),
    transport,
  }
  for (const [key, value] of Object.entries(transport)) {
    if (!WRAPPER_KEYS.has(key)) adapter[key] = value
  }
  return adapter
}
