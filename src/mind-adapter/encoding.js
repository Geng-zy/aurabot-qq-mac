// 聊天停下来/换会话时，把还没记的经历记进记忆。
/**
 * @param {{
 *   mem: ReturnType<typeof import('../mind/index.js').createMind>['memory'],
 *   log: import('../../types/aurabot-mind.d.ts').MindLog,
 *   opts: { ask?: unknown },
 *   windowOf: (chatId: string) => string,
 *   isClosed: () => boolean,
 *   debug: () => boolean,
 *   canEncodeWindow?: (window: string) => boolean,
 * }} deps
 */
export function createEncoding({ mem, log, opts, windowOf, isClosed, debug, canEncodeWindow = () => true }) {
  /** @type {Promise<unknown> | null} */
  let encodingP = null

  async function encodeTick() {
    if (encodingP || isClosed() || !opts.ask || debug()) return
    encodingP = mem.encodePending({ filter: canEncodeWindow }).catch((error) => log.warn('记经历出错：', error instanceof Error ? error.message : String(error))).finally(() => { encodingP = null })
    await encodingP
  }

  /** 换新会话时：把这个聊天里还没记的马上记成经历（不等聊天停下来）。 @param {string} chatId */
  async function encodeChat(chatId) {
    if (isClosed() || !opts.ask || debug()) return 0
    const window = windowOf(chatId)
    if (!canEncodeWindow(window)) return 0
    const through = mem.pendingThrough(window)
    if (!through) return 0
    while (encodingP) await encodingP.catch(() => {})
    if (isClosed() || debug()) return 0
    const p = mem.encodeThrough(window, through, () => !isClosed() && !debug())
      .catch((error) => { log.warn('换会话时记经历出错：', error instanceof Error ? error.message : String(error)); return 0 })
      .finally(() => { encodingP = null })
    encodingP = p
    return p
  }

  function drain() { return encodingP || Promise.resolve() }

  return { encodeTick, encodeChat, drain }
}
