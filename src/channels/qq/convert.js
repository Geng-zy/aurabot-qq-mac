// QQ / OneBot v11 事件 → 统一消息。纯函数。
// 结构对齐 AstrBot 的 aiocqhttp convert_message：只做转换，不触发业务。
// inbound.js 已删除，convert.js 是唯一转换入口。


/**
 * @typedef {{ type?: string, data?: Record<string, unknown> & { raw?: { faceText?: unknown }, text?: unknown, id?: unknown, qq?: unknown, name?: unknown, summary?: unknown, sub_type?: unknown, subType?: unknown, emoji_id?: unknown, emojiId?: unknown, resultId?: unknown, size?: unknown, file_size?: unknown, file_id?: unknown, url?: unknown, file_hash?: unknown, busid?: unknown, file?: unknown, title?: unknown, data?: unknown, res_id?: unknown, forward_id?: unknown } }} QqSeg
 * @typedef {{ message?: unknown, message_type?: string, sub_type?: string, self_id?: unknown, user_id?: unknown, group_id?: unknown, message_id?: unknown, time?: unknown, sender?: { user_id?: unknown, group_id?: unknown, card?: unknown, nickname?: unknown, role?: unknown } }} RawQqEvent
 */

/** 消息段数组（兼容字符串 CQ 码：只取纯文字）。 @param {{ message?: unknown } | null | undefined} event @returns {QqSeg[]} */
export function segmentsOf(event) {
  const m = event && event.message
  if (Array.isArray(m)) return m.filter((s) => s && typeof s === 'object')
  if (typeof m === 'string') return [{ type: 'text', data: { text: m.replace(/\[CQ:[^\]]*\]/g, '') } }]
  return []
}

/** 旧版直出记录曾明确排除在模型历史之外。仅识别旧命令格式和回执标记。 @param {unknown} message */
export function isLegacyDirectRecord(message) {
  const text = segmentsOf({ message }).filter(({ type }) => type === 'text')
    .map(({ data }) => String(data?.text ?? '')).join('').trim()
  return /^[/／]\s*(?:画图|色图)(?:$|[\s:：])/u.test(text) || /^［(?:私聊|群聊)生图］/u.test(text)
}

/** 这个段是不是「表情包」（不是普通照片）。判定必须严格。 @param {QqSeg | null | undefined} seg */
export function isStickerSegment(seg) {
  if (!seg || !seg.data) return false
  if (seg.type === 'mface') return true
  if (seg.type !== 'image') return false
  const d = seg.data
  const sub = String(d.sub_type ?? d.subType ?? '')
  if (sub === '1') return true
  // 带文字说明的表情（比如「[啊？]」）是 sub_type 7；只认有说明的，普通图片的说明是「[图片]」
  if (sub === '7' && d.summary && d.summary !== '[图片]') return true
  if (d.emoji_id || d.emojiId) return true
  return false
}

/**
 * @param {RawQqEvent} event OneBot 消息事件
 * @param {string|number} [selfId] 机器人 QQ
 * @param {{ faceName?: (id: unknown) => string | undefined }} [opts]
 */
export function convertMessageEvent(event, selfId, { faceName } = {}) {
  const self = String(selfId || event.self_id || '')
  const kind = event.message_type === 'group' ? 'group' : 'private'
  const userId = String(event.user_id ?? event.sender?.user_id ?? '')
  const groupId = kind === 'group' ? String(event.group_id ?? '') : ''
  const sender = event.sender || {}
  const sourceGroupId = kind === 'private' && event.sub_type === 'group' && /^\d+$/.test(String(sender.group_id ?? '')) && Number(sender.group_id) > 0 ? String(sender.group_id) : ''
  let mentioned = false
  let atOthers = false // 这一条 @ 了别人（既不是她，也不是全体）
  let replyId = ''
  /** @type {string[]} */
  const texts = []
  /** @type {Set<number>} */
  const atAllIndexes = new Set()
  /** @type {QqSeg[]} */
  const images = []
  /** @type {QqSeg[]} */
  const stickers = []
  /** @type {QqSeg[]} */
  const records = []
  /** @type {string[]} */
  const forwards = [] // 合并转发的 id
  /** @type {Array<{ name: string, size: number, id: string, url: string, hash: string, busid: number }>} */
  const files = []
  const segs = segmentsOf(event)
  for (const seg of segs) {
    const d = seg.data || {}
    switch (seg.type) {
      case 'text':
        texts.push(String(d.text ?? ''))
        break
      case 'at':
        if (String(d.qq) === 'all') { atAllIndexes.add(texts.length); texts.push('@全体成员 ') }
        else if (self && String(d.qq) === self) mentioned = true
        else {
          atOthers = true
          texts.push(`@${d.name || d.qq} `)
        }
        break
      case 'reply':
        replyId = String(d.id ?? '')
        break
      case 'face': {
        // QQ 系统表情按名字给她看（「[捂脸]」），认不出才写「[表情]」
        const name = faceName?.(d.id)
        const label = String(d.id) === '358' ? '骰子' : String(d.id) === '359' ? '猜拳' : name || String(d.raw?.faceText || '').replace(/^\[|\]$/g, '') || '表情'
        texts.push(d.resultId !== undefined && d.resultId !== null && String(d.resultId) !== '' ? `[${label}：${String(d.resultId)}]` : name ? `[${name}]` : String(d.raw?.faceText || '[表情]'))
        break
      }
      case 'image':
      case 'mface':
        if (isStickerSegment(seg)) {
          stickers.push(seg)
          texts.push(d.summary ? `${d.summary}` : '[表情包]')
        } else {
          images.push(seg)
          texts.push('[图片]')
        }
        break
      case 'record':
        records.push(seg)
        break
      case 'video':
        texts.push('[视频]')
        break
      case 'file':
        texts.push(`[文件 ${d.name || d.file || ''}]`)
        files.push({ name: String(d.name || d.file || ''), size: Number(d.size ?? d.file_size) || 0, id: String(d.id ?? d.file_id ?? ''), url: String(d.url || ''), hash: String(d.file_hash || ''), busid: Number(d.busid) || 0 })
        break
      case 'flash_file':
        texts.push(d.title ? `[闪传文件：${String(d.title)}]` : '[闪传文件]')
        break
      case 'json':
        texts.push(cardText(d.data))
        break
      case 'xml':
        texts.push('[卡片消息]')
        break
      case 'poke':
        texts.push('[戳一戳]')
        break
      case 'forward': {
        // 合并转发：先放个占位，收到后再去拉里面的聊天记录展开
        const id = String(d.id ?? d.res_id ?? d.forward_id ?? '')
        if (id) forwards.push(id)
        texts.push('[合并转发]')
        break
      }
      default:
        break
    }
  }
  const text = texts.join('').replace(/\s+\n/g, '\n').trim()
  const wakeText = atAllIndexes.size ? texts.filter((_t, i) => !atAllIndexes.has(i)).join('').replace(/\s+\n/g, '\n').trim() : text
  return {
    platform: 'qq',
    kind,
    chatId: kind === 'group' ? `group:${groupId}` : `private:${userId}`,
    userId,
    groupId,
    sourceGroupId,
    nickname: String(sender.card || sender.nickname || userId),
    role: String(sender.role || ''),
    messageId: String(event.message_id ?? ''),
    time: Number(event.time) || undefined,
    text,
    wakeText,
    mentioned,
    atOthers,
    replyId,
    images,
    stickers,
    records,
    forwards,
    files,
    subType: String(event.sub_type || ''),
    selfId: self,
    segments: segs,
    raw: event,
  }
}

/** QQ 链接分享卡片里认出标题和链接；认不出就是「[卡片消息]」。 @param {unknown} raw */
export function cardText(raw) {
  try {
    const j = typeof raw === 'string' ? JSON.parse(raw) : raw
    const obj = j && typeof j === 'object' ? /** @type {Record<string, unknown>} */ (j) : {}
    const meta = (obj.meta && typeof obj.meta === 'object' ? /** @type {Record<string, Record<string, unknown>>} */ (obj.meta) : {})
    if (obj.app === 'com.tencent.map' && meta.Location) {
      const parts = [meta.Location.title, meta.Location.address].filter((x) => typeof x === 'string' && x.trim()).map((x) => String(x).trim())
      return `[位置${parts.length ? '：' + parts.join(' ') : ''}]`
    }
    if (obj.app === 'com.tencent.contact.lua' && meta.contact) {
      const id = meta.contact.id
      return `[联系人${id !== undefined && id !== null && String(id).trim() ? '：' + String(id).trim() : ''}]`
    }
    const m = meta.detail_1 || meta.news || meta.music || Object.values(meta)[0] || {}
    const title = String(m.desc || m.title || obj.prompt || '').trim()
    const url = String(m.qqdocurl || m.jumpUrl || m.url || '').trim()
    const from = String(m.title && m.desc ? m.title : m.tag || '').trim()
    if (!title && !url) return '[卡片消息]'
    return `[分享卡片${from ? '（' + from + '）' : ''}：${title}${url ? ' ' + url : ''}]`
  } catch { 
    return '[卡片消息]'
   }
}

/** 兼容旧调用方。 */
export const parseMessageEvent = convertMessageEvent
