// 面板里的「调试对话」：走正常的管理员私聊链路（带此刻、记忆、心情、眼前的人），
// 调试模式下不发 QQ、不写心智，回复只交回面板。从 chat/hub.js 拆出（2026-11-30 R3 第十三刀）。
// debugWaiters 由调用方传入并在卸载时清理。

/**
 * @param {{
 *   getConfig: () => { debug?: boolean, ownerQQ?: unknown },
 *   ownerLabel: () => string,
 *   isBusy: (chatId: string) => boolean,
 *   log: { info: (...a: unknown[]) => void },
 *   debugWaiters: Map<string, (out: string) => void>,
 *   busy: Map<string, number>,
 *   pushToSession: (chat: { kind: string, chatId: string, userId: string, groupId: string, nickname: string }, content: Array<{ type: string, text: string }>, uid: string, opts: { queryText: string }) => Promise<unknown>,
 *   release: (chatId: string) => void,
 * }} deps
 */
export function createDebugSay({ getConfig, ownerLabel, isBusy, log, debugWaiters, busy, pushToSession, release }) {
  /** @param {unknown} text @param {{ timeoutMs?: number }} [opts] */
  async function debugSay(text, { timeoutMs = 180000 } = {}) {
    const cfg = getConfig()
    if (!cfg.debug) return { ok: false, message: '没开调试模式' }
    if (!cfg.ownerQQ) return { ok: false, message: '还没填管理员 QQ' }
    const say = String(text || '').trim().slice(0, 2000)
    if (!say) return { ok: false, message: '说点什么吧' }
    const owner = String(cfg.ownerQQ)
    const chat = { kind: 'private', chatId: `private:${owner}`, userId: owner, groupId: '', nickname: ownerLabel() }
    if (isBusy(chat.chatId)) return { ok: false, message: '她还在回上一句，等一下' }
    log.info(`[调试] 面板 → ${chat.chatId}：${say.slice(0, 300)}`)
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer
    /** @type {Promise<string>} */
    const reply = new Promise((resolve, reject) => {
      debugWaiters.set(chat.chatId, resolve)
      timer = setTimeout(() => { debugWaiters.delete(chat.chatId); reject(new Error(`等太久了（超过 ${Math.round(timeoutMs / 1000)} 秒）`)) }, timeoutMs)
    }).finally(() => clearTimeout(timer))
    try {
      busy.set(chat.chatId, Date.now())
      await pushToSession(chat, [{ type: 'text', text: `【私聊】${chat.nickname}(${owner})：${say}` }], owner, { queryText: say })
      const out = await reply
      log.info(`[调试] bot → 面板：${String(out || '（她没说话）').slice(0, 300)}`)
      return { ok: true, text: out }
    } catch (error) {
      debugWaiters.delete(chat.chatId)
      release(chat.chatId)
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  }

  return debugSay
}
