// 收到有效回执后的记账：消息 ID、心智发言、投喂回执和回复流水。

/**
 * @param {{
 *   isDisposed: () => boolean,
 *   parseChat: (chatId: string) => { platform: string } | null | undefined,
 *   sentIds: Set<string>,
 *   mind?: { said?: (o: { chatId: string, message: unknown, note?: string, messageId?: unknown, kind?: string }) => void, confirmReplyFeed?: (chatId: string, feed: { food?: string, giver?: string, at?: number }) => void } | null,
 *   log: { debug: (...a: unknown[]) => void, warn: (...a: unknown[]) => void },
 *   recordReply: (chatId: string, items: Array<{ kind: string, value?: unknown }>, opts?: { own?: boolean, userText?: string }) => void,
 *   deliveredItems: typeof import('./reply.js').deliveredItems,
 *   bump: (metric: 'errors' | 'received' | 'sent' | 'stickers' | 'voice') => void,
 * }} deps
 */
export function createOnDelivered({
  isDisposed, parseChat, sentIds, mind, log, recordReply, deliveredItems, bump,
}) {
  /** @param {{ chatId: string, message: Array<{ type: string, data?: Record<string, unknown> }>, note?: string, messageId?: unknown, system?: boolean, replyJournal?: unknown, replyFeed?: unknown }} payload */
  return function onDelivered({ chatId, message, note, messageId, system, replyJournal, replyFeed }) {
    const target = parseChat(chatId)
    if (isDisposed() || !target) return
    if (messageId !== undefined && messageId !== null) {
      sentIds.add(`${target.platform}:${messageId}`)
      const oldest = sentIds.values().next().value
      if (sentIds.size > 500 && oldest !== undefined) sentIds.delete(oldest)
    }
    if (!system) {
      try { mind?.said?.({ chatId, message, note, messageId }) } catch (error) { log.debug('心智记录发言失败：', error instanceof Error ? error.message : String(error)) }
      if (replyFeed) {
        try { mind?.confirmReplyFeed?.(chatId, replyFeed) } catch (error) { log.warn('记录聊天投喂失败：', error instanceof Error ? error.message : String(error)) }
      }
      if (replyJournal) recordReply(chatId, deliveredItems(message), { own: replyJournal === 'own' })
    }
    bump('sent')
    if (Array.isArray(message) && message.some(({ type }) => type === 'record')) bump('voice')
  }
}
