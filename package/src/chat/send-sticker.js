// 发表情：平台原生表情优先，否则按普通图片降级；只有收到回执才记使用。

/**
 * @typedef {{ md5: string, name?: string, market?: unknown }} StickerSendItem
 * @param {{
 *   channelOf: (chatId: string) => { caps?: { stickers?: boolean, images?: boolean } } | null | undefined,
 *   getConfig: () => { stickers: { enabled?: boolean } },
 *   stickers: { match: (q: unknown) => StickerSendItem | null, segmentFor: (item: StickerSendItem) => { type: string, data: Record<string, unknown> } | null, markUsed?: (md5: string) => void },
 *   sendSegments: (chatId: string, segs: Array<{ type: string, data: Record<string, unknown> }>, note: string, opts?: Record<string, unknown>) => Promise<{ simulated?: boolean, queued?: boolean } | null | undefined>,
 *   quote: (replyId: unknown) => Array<{ type: string, data: Record<string, unknown> }>,
 *   mention: (userId: unknown) => Array<{ type: string, data: Record<string, unknown> }>,
 *   bump: (metric: 'errors' | 'received' | 'sent' | 'stickers' | 'voice') => void,
 * }} deps
 */
export function createStickerSender({
  channelOf, getConfig, stickers, sendSegments, quote, mention, bump,
}) {
  /** @param {string} chatId @param {unknown} query @param {unknown} [replyId] @param {unknown} [userId] @param {{ detailed?: boolean } & Record<string, unknown>} [opts] */
  return async function sendSticker(chatId, query, replyId, userId, opts = {}) {
    /** @param {string} status */
    const result = (status) => opts.detailed ? status : status === 'delivered' || status === 'simulated'
    const channel = channelOf(chatId)
    const native = channel?.caps?.stickers !== false
    if (!native && channel?.caps?.images === false) return result('disabled')
    if (!getConfig().stickers.enabled) return result('disabled')
    const item = query && typeof query === 'object' ? /** @type {StickerSendItem} */ (query) : stickers.match(query)
    if (!item) return result('missing')
    if (!native && item.market) return result('disabled')
    const seg = stickers.segmentFor(item)
    if (!seg) return result('missing')
    let delivered = false
    const r = await sendSegments(chatId, [...quote(replyId), ...mention(userId), seg], `[表情] ${item.name || item.md5.slice(0, 8)}`, {
      ...opts,
      ...(native ? { sticker: { item, segment: seg } } : {}),
      /** @param {Array<{ kind?: string }>} confirmed */
      onReceipt(confirmed) {
        delivered = confirmed.some(({ kind }) => kind === 'sticker' || (!native && kind === 'image'))
        if (delivered) {
          stickers.markUsed?.(item.md5)
          bump(native ? 'stickers' : 'sent')
        }
      },
    })
    if (r?.simulated) return result('simulated')
    if (r?.queued) return result('queued')
    return result(delivered ? 'delivered' : 'unconfirmed')
  }
}
