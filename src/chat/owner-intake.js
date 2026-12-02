// @ts-check
// 外部入口（已鉴权管理员消息）摄入：复用已有聊天会话、语音转写、心智感知、聊天流水与入队逻辑。

import { mimeOf } from '../core/image-info.js'

/**
 * @typedef {Record<string, unknown>} DynamicRecord
 */

/**
 * 构造 `receiveOwnerMessage`：接收入站管理员文本 / 图片 / 语音，校验会话并送入对应 DSH 会话。
 * @param {object} deps
 * @param {() => DynamicRecord} deps.getConfig
 * @param {() => void} deps.assertActive
 * @param {() => { chats: Record<string, { sessionId?: string }> }} deps.map
 * @param {() => string} deps.ownerLabel
 * @param {(cfg: DynamicRecord, chat: { kind: 'group' | 'private', userId: string, groupId: string }) => { allowed: boolean }} deps.checkAllowed
 * @param {((chatId: string) => boolean) | undefined} deps.isMuted
 * @param {(msg: { records: unknown[], chatId?: string }, wav: Buffer | null) => Promise<string>} deps.transcribe
 * @param {(image: Buffer) => Promise<Buffer>} deps.fitForModel
 * @param {() => { perceive?: (info: { chatId: string, userId: string, kind?: string, nickname?: string, text?: unknown, images?: unknown[], messageId?: unknown }) => void } | null | undefined} deps.getMind
 * @param {{ debug: (...a: unknown[]) => void }} deps.log
 * @param {(chatId: string, who: string, text: string, uid: string, meta?: DynamicRecord) => void} deps.logChat
 * @param {(at: number, ownerChatId: string, owner: string) => void} deps.touchOwnerActivity
 * @param {((ev: DynamicRecord) => void) | undefined} deps.onActivity
 * @param {(chat: { chatId: string, kind: 'group' | 'private', userId: string, groupId: string, nickname: string }, content: { type: string, text?: string }[], senderId: string, opts: DynamicRecord) => Promise<unknown>} deps.pushToSession
 * @param {Map<string, number>} deps.running
 * @param {Map<string, { st?: { rewriting?: boolean } }>} deps.turnEpochs
 */
export function createOwnerIntake({
  getConfig,
  assertActive,
  map,
  ownerLabel,
  checkAllowed,
  isMuted,
  transcribe,
  fitForModel,
  getMind,
  log,
  logChat,
  touchOwnerActivity,
  onActivity,
  pushToSession,
  running,
  turnEpochs,
}) {
  /**
   * 已验证管理员身份的外部入口；复用已有聊天、心智核心、转写和投递路径。调用方负责鉴权（移植自原项目 5cdbcd4）。
   * @param {string} chatId
   * @param {{ text?: string, image?: unknown, wav?: unknown, via?: string, originId?: string, assertAuthorized?: () => void }} [options]
   */
  return async function receiveOwnerMessage(chatId, { text = '', image, wav, via = 'external', originId, assertAuthorized = () => {} } = {}) {
    const owner = String(getConfig().ownerQQ || '')
    const validate = () => {
      assertActive()
      assertAuthorized()
      const cfg = getConfig()
      if (!cfg.enabled || !owner || String(cfg.ownerQQ || '') !== owner) {
        throw Object.assign(new Error('请先启用 Aurabot 并配置管理员身份'), { status: 503, code: 'not_ready' })
      }
      const match = /^(private|group):(\d+)$/.exec(String(chatId))
      if (!map().chats[chatId]?.sessionId || !match) {
        throw Object.assign(new Error('会话不存在'), { status: 404, code: 'chat_not_found' })
      }
      const kind = /** @type {'private' | 'group'} */ (match[1])
      const chat = { chatId, kind, userId: kind === 'private' ? match[2] : owner, groupId: kind === 'group' ? match[2] : '', nickname: ownerLabel() }
      if (!checkAllowed(cfg, chat).allowed || isMuted?.(chatId)) {
        throw Object.assign(new Error('这个聊天未开放或已暂停'), { status: 403, code: 'chat_disabled' })
      }
      return chat
    }
    let chat = validate()
    const source = String(via || 'external').replace(/[\r\n【】]/g, '').slice(0, 40)
    if (wav && Buffer.isBuffer(wav)) text = await transcribe({ records: [{ data: {} }] }, wav)
    /** @type {{ type: string, text?: string, data?: string, mediaType?: string, name?: string }[]} */
    const content = [{ type: 'text', text: `【${chat.kind === 'group' ? '群聊' : '私聊'} · ${source}】${chat.nickname}(${owner})：${text || '[图片]'}` }]
    if (Buffer.isBuffer(image)) {
      const bytes = await fitForModel(image)
      content.push({ type: 'image', data: bytes.toString('base64'), mediaType: mimeOf(bytes), name: 'external-image' })
    }
    chat = validate()
    // 心智核心：模块转进来的管理员消息和 QQ 里收到的一样记进她的感知（语音记转出来的字）
    try {
      getMind()?.perceive?.({ ...chat, text: text || '', images: image ? [{}] : [], messageId: originId ? `${source}:${originId}` : '' })
    } catch (err) {
      log.debug('心智感知失败：', err instanceof Error ? err.message : String(err))
    }
    logChat(chatId, chat.nickname, text || '[图片]', owner, { via: source, originId })
    const now = Date.now()
    touchOwnerActivity(now, chatId === `private:${owner}` ? chatId : '', owner)
    onActivity?.({ kind: 'in', chatId, userId: owner, nickname: chat.nickname, text, direct: true, owner: true })
    await pushToSession(chat, content, owner, {
      queryText: text || '[图片]',
      steer: running.has(chatId) && !turnEpochs.get(chatId)?.st?.rewriting,
      assertAuthorized: validate,
    })
    return { ok: true }
  }
}
