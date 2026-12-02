// QQ 历史消息：只封装 OneBot 的 get_group_msg_history / get_friend_msg_history。
/**
 * @param {{
 *   call: (action: string, params?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>,
 *   targetOf: (chatId: string) => { kind: string, id: string } | null,
 *   isLegacyDirectRecord: (msg: unknown) => boolean,
 * }} deps
 */
export function createHistoryApi({ call, targetOf, isLegacyDirectRecord }) {
  /** @param {string} chatId @param {number} count @param {{ timeoutMs?: number, retries?: number, anchor?: unknown }} [opts] */
  return async function fetchHistory(chatId, count, { timeoutMs = 8000, retries, anchor } = {}) {
    const tgt = targetOf(chatId)
    if (!tgt) return []
    const base = tgt.kind === 'group' ? { group_id: Number(tgt.id) } : { user_id: Number(tgt.id) }
    const params = anchor ? { ...base, message_id: anchor, count, reverse_order: false } : { ...base, count }
    const rows = await call(tgt.kind === 'group' ? 'get_group_msg_history' : 'get_friend_msg_history', params, { timeoutMs, ...(retries !== undefined ? { retries } : {}) })
    const list = Array.isArray(rows) ? rows : (rows && typeof rows === 'object' && 'messages' in rows && Array.isArray(rows.messages) ? rows.messages : [])
    return list.filter((/** @type {Record<string, unknown> | null | undefined} */ row) => !isLegacyDirectRecord(row?.message ?? row?.raw_message))
  }
}
