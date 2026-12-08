import { fetchImage } from '../../../core/net.js'

// QQ 的轻量动作：贴表情、戳一戳、输入状态、语音转 wav / 转文字。
/**
 * @param {{
 *   call: (action: string, params?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<Record<string, unknown> | null>,
 *   targetOf: (chatId: string) => { kind: string, id: string } | null,
 * }} deps
 */
export function createActionsApi({ call, targetOf }) {
  return {
    /** @param {string} _chatId @param {string | number} messageId @param {string | number} emojiId */
    async react(_chatId, messageId, emojiId) {
      await call('set_msg_emoji_like', { message_id: String(messageId), emoji_id: String(emojiId), set: true }, { timeoutMs: 10000 })
    },

    /** @param {string} chatId @param {string | number} userId */
    async poke(chatId, userId) {
      const tgt = targetOf(chatId)
      await call('send_poke', { user_id: Number(userId), ...(tgt?.kind === 'group' ? { group_id: Number(tgt.id) } : {}) }, { timeoutMs: 10000 })
    },

    /** 撤回自己发的消息：caps.recall 声明的就是它（之前只声明没实现）。 @param {string | number} messageId */
    async recall(messageId) {
      const id = Number(messageId)
      if (!Number.isFinite(id)) throw new Error('撤回需要消息编号')
      await call('delete_msg', { message_id: id }, { timeoutMs: 10000 })
    },

    /** 「对方正在输入」：QQ 只有私聊有。 @param {string} chatId */
    async typing(chatId) {
      const tgt = targetOf(chatId)
      if (!tgt || tgt.kind !== 'private') return
      await call('set_input_status', { user_id: Number(tgt.id), event_type: 1 }, { timeoutMs: 5000 })
    },

    /** 语音条 → wav（原始字节，没转采样率）。QQ 语音是 silk，让网关转。 @param {{ data?: { file?: unknown } }} rec */
    async voiceWav(rec) {
      const info = await call('get_record', { file: rec.data?.file, out_format: 'wav' }, { timeoutMs: 30000 })
      return info?.base64 ? Buffer.from(String(info.base64), 'base64') : await fetchImage(String(info?.file || info?.url || ''), { maxBytes: 30 * 1024 * 1024 })
    },

    /** QQ 自己的语音转文字。 @param {{ messageId?: unknown }} msg */
    async voiceText(msg) {
      const r = await call('fetch_ptt_text', { message_id: Number(msg.messageId) || msg.messageId }, { timeoutMs: 20000 })
      return String(r?.text || '').trim()
    },
  }
}
