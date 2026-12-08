// 「对方正在输入」的心跳：只对私聊、开着、非试运行、且渠道声明支持 typing 的会话生效；
// 每 15 秒 ping 一次，最长 6 分钟自动停。从 chat/hub.js 拆出（2026-11-30 R3 第七刀）。

/**
 * @param {{
 *   getConfig: () => { enabled?: boolean, dryRun?: boolean },
 *   channelOf: (chatId: string) => { typing?: (chatId: string) => Promise<unknown>, caps?: { typing?: boolean } } | null | undefined,
 *   isDisposed: () => boolean,
 * }} deps
 */
export function createTypingIndicator({ getConfig, channelOf, isDisposed }) {
  /** @type {Map<string, ReturnType<typeof setInterval>>} */
  const typing = new Map() // sessionKey → timer
  /** @param {string} key @param {{ kind: string, chatId: string }} chat */
  function startTyping(key, chat) {
    if (isDisposed()) return
    const cfg = getConfig()
    if (chat.kind !== 'private' || !cfg.enabled || cfg.dryRun || typing.has(key)) return
    const channel = channelOf(chat.chatId)
    if (!channel?.typing || !channel.caps?.typing) return
    const ping = () => { if (!isDisposed()) channel.typing?.(chat.chatId).catch(() => {}) }
    ping()
    const started = Date.now()
    const t = setInterval(() => {
      if (Date.now() - started > 6 * 60_000) return stopTyping(key)
      ping()
    }, 15_000)
    t.unref?.()
    typing.set(key, t)
  }
  /** @param {string} key */
  function stopTyping(key) {
    const t = typing.get(key)
    if (t) clearInterval(t)
    typing.delete(key)
  }

  /** 卸载时把所有还在跳的心跳停掉（原来是 hub 里遍历 Map 逐个 stopTyping）。 */
  function stopAll() {
  for (const key of typing.keys()) stopTyping(key)
  }

  return { startTyping, stopTyping, stopAll, typing }
}
