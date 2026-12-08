// 入站感知和她真正发出去的话。
/**
 * @param {{
 *   mind: ReturnType<typeof import('../mind/index.js').createMind>,
 *   log: import('../../types/aurabot-mind.d.ts').MindLog,
 *   now: () => number,
 *   debug: () => boolean,
 *   syncOwner: () => void,
 *   noteChatActivity: (o: { chatId: string, direct: boolean, owner: boolean }) => void,
 *   notRemembered: (id: unknown) => boolean,
 *   parseChat: (chatId: string) => { kind: string, id: string, platform?: string } | null,
 *   personIn: (chatId: string, userId: string) => string,
 *   refOfChat: (chatId: string) => string,
 *   windowOf: (chatId: string) => string,
 *   isOwnerChat: (chatId: string) => boolean,
 *   segmentsText: (message: unknown, note?: string) => string,
 *   acceptsFood: (text: unknown) => boolean,
 *   getOutreach: () => { noteContact: (at: number) => void, lastContact: () => number } | null,
 *   resolveOwnerAbsence: (at: number) => void,
 *   checkOutreach: (contactAt?: number, live?: boolean) => void,
 *   checkApproval: (msg: { chatId: string, userId: string, text?: unknown }) => unknown,
 *   latestFoodOffer: (window: string, giver: string) => { food: string, at: number } | null,
 *   fedSince: (offer: { at: number }) => boolean,
 *   feed: (food: string, giver?: string, chatId?: string) => unknown,
 * }} deps
 */
export function createPerception({ mind, log, now, debug, syncOwner, noteChatActivity, notRemembered, parseChat, personIn, refOfChat, windowOf, isOwnerChat, segmentsText, acceptsFood, getOutreach, resolveOwnerAbsence, checkOutreach, checkApproval, latestFoodOffer, fedSince, feed }) {
  /** @param {{ chatId: string, userId: string, kind?: string, mentioned?: boolean, addressed?: boolean, time?: unknown, nickname?: string, text?: unknown, images?: unknown[], stickers?: unknown[], messageId?: unknown, recovered?: boolean }} msg */
  function perceive(msg) {
    if (debug()) return false
    try {
      if (!parseChat(msg.chatId)) return false
      const who = personIn(msg.chatId, msg.userId)
      if (notRemembered(who)) return false
      syncOwner()
      if (msg.kind === 'private' || msg.mentioned) noteChatActivity({ chatId: msg.chatId, direct: true, owner: mind.isOwner(who) })
      const receivedAt = now()
      const eventAt = Number(msg.time) * 1000
      const at = Number.isFinite(eventAt) && eventAt > 0 ? Math.min(receivedAt, eventAt) : receivedAt
      const recorded = mind.perceive({
        window: windowOf(msg.chatId),
        who,
        name: msg.nickname || '',
        text: String(msg.text || '').trim() || (msg.images?.length ? '[图片]' : msg.stickers?.length ? '[表情包]' : ''),
        msgId: msg.messageId ? String(msg.messageId) : undefined,
        at,
        addressed: msg.mentioned || msg.addressed,
      })
      const outreach = getOutreach()
      if (isOwnerChat(msg.chatId) && mind.isOwner(who) && recorded && outreach) {
        outreach.noteContact(at)
        resolveOwnerAbsence(msg.recovered ? outreach.lastContact() : receivedAt)
        checkOutreach(outreach.lastContact(), !msg.recovered)
        if (!msg.recovered) checkApproval(msg)
      }
      return recorded
    } catch (error) {
      log.warn('心智没记下这条消息：', error instanceof Error ? error.message : String(error))
      return false
    }
  }

  /** @param {{ chatId?: string, messageId?: unknown } | null | undefined} msg */
  function noteAddressed(msg) {
    if (debug() || !msg?.messageId) return
    const window = windowOf(msg.chatId || '')
    if (window) mind.noteAddressed(window, String(msg.messageId))
  }

  /** @param {{ chatId: string, message: unknown, note?: string, messageId?: unknown, kind?: string }} arg */
  function said({ chatId, message, note, messageId, kind = 'reply' }) {
    if (debug()) return false
    try {
      const target = parseChat(chatId)
      if (!target || (target.kind === 'private' && notRemembered(refOfChat(chatId)))) return false
      noteChatActivity({ chatId, direct: true, owner: isOwnerChat(chatId) })
      const text = segmentsText(message, note)
      if (!text) return false
      const window = windowOf(chatId)
      const recorded = mind.said({ window, text, msgId: messageId !== undefined && messageId !== null ? String(messageId) : undefined, kind })
      if (recorded && kind === 'reply' && isOwnerChat(chatId) && acceptsFood(text)) {
        const giver = refOfChat(window)
        const offer = latestFoodOffer(window, giver)
        if (offer && !fedSince(offer)) feed(offer.food, giver, chatId)
      }
      return recorded
    } catch (error) {
      log.warn('心智没记下她说的话：', error instanceof Error ? error.message : String(error))
      return false
    }
  }

  return { perceive, noteAddressed, said }
}
