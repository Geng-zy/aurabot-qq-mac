// 会话策略：注意力设置、心情/身体影响、换会话判断、历史种子和最近管理员原话。
/**
 * @param {{
 *   mind: ReturnType<typeof import('../mind/index.js').createMind>,
 *   now: () => number,
 *   debug: () => boolean,
 *   isOwnerChat: (chatId: string) => boolean,
 *   ownerOf: () => string,
 *   notRemembered: (id: unknown) => boolean,
 *   parseChat: (chatId: string) => { kind: string, id: string, platform?: string } | null,
 *   personIn: (chatId: string, userId: string) => string,
 *   refOfChat: (chatId: string) => string,
 *   windowOf: (chatId: string) => string,
 *   getConfig?: () => { chat?: { compaction?: { triggerRatio?: unknown } } } | undefined,
 * }} deps
 */
export function createTurnPolicy({ mind, now, debug, isOwnerChat, ownerOf, notRemembered, parseChat, personIn, refOfChat, windowOf, getConfig }) {
  /** @param {string} chatId @param {string} senderId */
  function canSeedHistory(chatId, senderId) {
    const chat = parseChat(chatId)
    return Boolean(chat) && Boolean(senderId) &&
      !(chat !== null && chat.kind === 'private' && notRemembered(refOfChat(chatId))) &&
      !notRemembered(personIn(chatId, senderId))
  }

  /** @param {{ chatId?: string }} chat @param {unknown} currentText */
  function recentUserMessages(chat, currentText) {
    const chatId = windowOf(chat?.chatId || '')
    if (debug() || !isOwnerChat(chatId)) return []
    const current = new Set(String(currentText || '').split('\n').map((line) => line.trim()))
    return mind.history(chatId, { since: now() - 30 * 60_000, limit: 32 })
      .filter((row) => row.dir === 'in' && row.who === ownerOf() && !notRemembered(row.who) && !current.has(String(row.text || '').trim()))
      .slice(-8).map((row) => ({ speakerId: String(row.who || ''), at: Number(row.at), text: String(row.text || '').slice(0, 300) }))
  }

  function shouldRotate({ lastInput = 0, lastAt = 0, contextWindow = 0 } = {}) {
    const cfgRatio = Number(getConfig?.()?.chat?.compaction?.triggerRatio)
    const ratio = Number.isFinite(cfgRatio) && cfgRatio > 0
      ? Math.min(0.9, Math.max(0.1, cfgRatio))
      : (Number(mind.setting('session.rotateRatio')) || 0.5)
    const limit = Math.floor((contextWindow > 0 ? contextWindow : 128000) * ratio)
    if (lastInput > 0 && lastInput >= limit) return `上下文到了 ${lastInput} tokens（换新线 ${limit}）`
    const idleH = Number(mind.setting('session.idleNewSceneHours')) || 6
    if (lastAt > 0 && now() - lastAt >= idleH * 3600000) return `停了 ${Math.round((now() - lastAt) / 3600000)} 小时，开始新的一段`
    return ''
  }

  function attention() {
    return { single: mind.setting('attention.single') !== false, ownerCuts: mind.setting('attention.ownerCutsQueue') !== false }
  }

  function effects() {
    try { return mind.emotion.effects(mind.body.state({ persist: false })) } catch { return null }
  }

  return { canSeedHistory, recentUserMessages, shouldRotate, attention, effects }
}
