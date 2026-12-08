// 看到别人发的表情要不要收：按 collectMode（auto 全收 / ask 她挑 / owner 只听管理员）决定，
// 并返回本次「她可能会收」的编号。从 chat/on-message.js 拆出（2026-11-30 R3 第五刀）。

/**
 * @param {{
 *   msg: { chatId: string, kind: string, userId: string, stickers: unknown[] },
 *   cfg: { stickers?: { collectMode?: string, collect?: boolean, fromGroups?: boolean, fromPrivate?: boolean } } & Record<string, unknown>,
 *   allowed: { allowed: boolean },
 *   isOwner: (cfg: Record<string, unknown>, userId: string, chatId: string) => boolean,
 *   stickers: { collect: (seg: unknown, chatId: string) => Promise<{ ok: boolean, reason?: string }> },
 *   stickerStash: { remember: (chatId: string, stickers: unknown[]) => number },
 *   log: { debug: (...a: unknown[]) => void },
 * }} opts
 */
export function collectStickers({ msg, cfg, allowed, isOwner, stickers, stickerStash, log }) {
    // 偷表情：只从白名单里的会话偷；按 collectMode 分三种
    //   auto  = 全都偷（看到就收）
    //   ask   = 她挑（先记着，给她一句轻提示，她喜欢才凭编号收）
    //   owner = 只听管理员的：先记着，但只有管理员发来的表情才提示她收；
    //           真正能不能收由工具那边再按「这一轮说话的全是管理员」把关
    let stickerPick = 0
    const collectMode = cfg.stickers?.collectMode || 'auto'
    if (allowed.allowed && msg.stickers.length && cfg.stickers?.collect) {
      const okSrc = msg.kind === 'group' ? cfg.stickers.fromGroups : cfg.stickers.fromPrivate
      if (okSrc) {
        if (collectMode === 'auto') {
          for (const s of msg.stickers) stickers.collect(s, msg.chatId).then((r) => { if (!r.ok) log.debug('没收这张表情：', r.reason) }).catch(() => {})
        } else {
          stickerPick = stickerStash.remember(msg.chatId, msg.stickers)
          // 只听管理员的：别人发的先悄悄记着（管理员之后说「收下那张」还能用），但不提示她
          if (collectMode === 'owner' && !isOwner(cfg, msg.userId, msg.chatId)) stickerPick = 0
        }
      }
    }
  return stickerPick
}
