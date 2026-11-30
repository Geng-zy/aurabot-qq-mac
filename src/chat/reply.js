// 把模型的一轮回复拆成要发到 QQ 的「一条条消息」。
//
// 模型输出约定（写在人格卡里）：
//   - `|||` 分隔多条气泡
//   - `<voice>…</voice>` 包住的内容发成语音
//   - `<sticker:标签>` 发一张表情（可写 `<sticker:标签></sticker>`）
//   - `<poke>` = 戳一戳对方
//   - `<reply:编号>` 写在某句前面 = 这句以「引用回复」发出（群聊里引用提示词中带编号的那条消息）
//   - 整轮只输出 `[沉默]`（或空）= 这次不说话（群聊插话用）
// 另外顺手把模型偶尔漏出来的 Markdown 洗掉——QQ 不渲染 Markdown。


// 出站文本清洗在 chat/outbound-clean.js（纯字符串处理）；这里保留解析与投递，并把清洗接口原样再导出。
import { codeFences } from './output-guard.js'
import { SILENCE, capOutboundText, cleanOutboundSegments, cleanOutboundText, codeRanges, insideCode, isSilence, stripMarkdown, stripModelArtifacts, stripToolText } from './outbound-clean.js'
export { SILENCE, stripMarkdown, stripModelArtifacts, isSilence, stripToolText, cleanOutboundText, cleanOutboundSegments, capOutboundText } from './outbound-clean.js'

export function parseReply(text, options) {
  // 模型偶尔把换行写成 HTML `<br>`：当真正的换行处理；代码示例里的字面量保留。
  // 先按工具 / 提示词复读清洗，再剥掉模型漏进来的特殊 token 和消息编号（m12345 这种）。
  // 顺序不能反：特殊 token 先剥会把 DSML 工具调用拆碎，工具清洗就认不出来了
  const sanitized = cleanOutboundText(text, options)
  const fenced = []
  let masked = ''
  let cursor = 0
  let prefix = '\uE000code'
  while (sanitized.includes(prefix)) prefix += 'x'
  for (const span of codeFences(sanitized)) {
    masked += sanitized.slice(cursor, span.start) + prefix + fenced.length + '\uE001'
    fenced.push(sanitized.slice(span.start, span.end))
    cursor = span.end
  }
  const cleaned = stripModelArtifacts(masked + sanitized.slice(cursor))
  const code = codeRanges(cleaned)
  const raw = cleaned.replace(/<br\s*\/?>/gi, (tag, offset) => insideCode(code, offset, offset + tag.length) ? tag : '\n').trim()
  if (isSilence(raw)) return { silent: true, items: [] }
  const items = []
  let replyTo = '' // 等着挂到下一条气泡上的「引用回复」编号
  const attach = (from) => {
    if (replyTo && items.length > from) {
      items[from].replyTo = replyTo
      replyTo = ''
    }
  }
  for (const bubble of raw.split('|||')) {
    const part = bubble.trim()
    if (!part) continue
    // 依次切出 reply / voice / sticker / markdown 图片，其余是文字
    const re = /<poke\s*\/?>|<reply:\s*(\d+)\s*>|<voice>([\s\S]*?)<\/voice>|<sticker:([^>]+?)>(?:\s*<\/sticker>)?|!\[[^\]]*\]\(\s*([^)\s]+)\s*\)/g
    let last = 0
    let m
    while ((m = re.exec(part)) !== null) {
      let from = items.length
      pushText(items, part.slice(last, m.index))
      attach(from)
      from = items.length
      if (m[0].startsWith('<poke')) {
        if (!items.some((i) => i.kind === 'poke')) items.push({ kind: 'poke', value: '' })
      } else if (m[1] !== undefined) {
        replyTo = m[1]
      } else if (m[2] !== undefined) {
        const v = stripMarkdown(m[2])
        if (v) items.push({ kind: 'voice', value: v })
      } else if (m[3] !== undefined) {
        const v = m[3].trim()
        if (v) items.push({ kind: 'sticker', value: v })
      } else if (m[4] !== undefined) {
        items.push({ kind: 'image', value: m[4] })
      }
      attach(from)
      last = re.lastIndex
    }
    const from = items.length
    pushText(items, part.slice(last))
    attach(from)
  }
  // 一轮最多引用一次，多的去掉（大多数时候正常发就好）
  let quoted = false
  for (const it of items) {
    if (!it.replyTo) continue
    if (quoted) delete it.replyTo
    quoted = true
  }
  if (items.length === 0) return { silent: true, items: [] }
  for (const item of items) {
    if (item.kind !== 'text' && item.kind !== 'voice') continue
    const value = item.value.replace(new RegExp(prefix + '(\\d+)\uE001', 'g'), (_, i) => fenced[Number(i)])
    if (value !== item.value) {
      item.kind = 'text'
      item.value = value
      item.code = true
    }
  }
  return { silent: false, items: capBubbles(items) }
}

const MAX_BUBBLES = 5

/** 文字气泡最多 5 条，多出来的并进最后一条（防止刷屏）。 */
function capBubbles(items) {
  const texts = items.filter((i) => i.kind === 'text')
  if (texts.length <= MAX_BUBBLES) return items
  const keep = new Set(texts.slice(0, MAX_BUBBLES - 1))
  const tail = texts.slice(MAX_BUBBLES - 1)
  const merged = { kind: 'text', value: tail.map((t) => t.value).join('\n') }
  const out = []
  let placed = false
  for (const it of items) {
    if (it.kind !== 'text' || keep.has(it)) out.push(it)
    else if (!placed) { out.push(merged); placed = true }
  }
  return out
}

/**
 * 一段文字拆成几条气泡：真人打字是一行一条发出去的。
 * 有代码块、或者是长篇内容（比如帮管理员查东西的结果）就整段发，不拆。
 */
export function splitLines(text) {
  const t = String(text || '').trim()
  if (!t) return []
  if (t.includes('```') || t.length > 240) return [t]
  const lines = t.split(/\n+/).map((s) => s.trim()).filter(Boolean)
  if (lines.length <= 1) return lines
  // 像列表 / 步骤的多行内容（一大半以数字或符号开头）也整段发
  const listy = lines.filter((l) => /^(\d+[.、)]|[-*•·])/.test(l)).length
  if (listy >= Math.ceil(lines.length / 2)) return [t]
  return lines
}

/**
 * 把这一轮真发出去的东西写成一行（聊天流水、记忆、下次交给她时「我说过什么」都看这行）。
 * 表情必须留名字：只写 `[sticker]` 的话，她事后认不出自己发的是哪一张——
 * 被说「乱贴表情」时连自查都做不到。
 */
export function itemsToLine(items, resolveSticker = () => null) {
  return (items || [])
    .map((i) => {
      if (!i) return ''
      if (i.kind === 'text' || i.kind === 'voice' || i.kind === 'mention') return String(i.value ?? '')
      if (i.kind === 'sticker') {
        const item = i.value && typeof i.value === 'object' ? i.value : resolveSticker(i.value)
        const name = item?.name || (item?.md5 ? String(item.md5).slice(0, 8) : '')
        return name ? `[表情：${name}]` : '[表情]'
      }
      return `[${i.kind}]`
    })
    .filter((s) => s !== '')
    .join(' ')
}

/** 只把网关收到的消息段还原为流水正文。 */
export function deliveredItems(message, { transcript, sticker } = {}) {
  return message.flatMap(({ type, data }) => {
    if (type === 'reply') return []
    if (type === 'text') return data?.text?.trim() ? [{ kind: 'text', value: data.text }] : []
    if (type === 'at') return [{ kind: 'mention', value: '@' + (data?.name || data?.qq || '') }]
    if (type === 'record' && transcript) return [{ kind: 'voice', value: transcript }]
    if (type === 'image' && sticker) {
      const source = sticker.segment.data
      if (source.file && data?.file === source.file
        || source.emoji_id && data?.emoji_id === source.emoji_id && data?.emoji_package_id === source.emoji_package_id) {
        return [{ kind: 'sticker', value: sticker.item }]
      }
    }
    return [{ kind: type }]
  })
}

/** 给工具和联动接口同一套回执语义。 */
export { describeDelivery } from '../core/delivery-text.js'

function pushText(items, s) {
  const t = stripMarkdown(String(s || '').replace(/<\/?reply[^>]*>/g, '')) // 写坏的引用标签直接去掉
  if (!t || isSilence(t)) return
  for (const line of splitLines(t)) if (!isSilence(line)) items.push({ kind: 'text', value: line })
}

/** 对方是不是明确要她发语音（「用语音说」「发个语音」「语音回我」……）。 */
export function wantsVoice(text) {
  const t = String(text || '')
  if (t.includes('不要语音') || t.includes('别发语音')) return false
  return /(用|发|来|给我|录)[^，。？！\n]{0,4}语音|语音[^，。？！\n]{0,4}(说|发|讲|回|念|唱)/.test(t)
}

/**
 * 发下一条之前停多久（毫秒）：按「打字速度」算——下一条越长停越久，再加一点随机抖动。
 * @param {string} [next] 下一条要发的内容
 */
export function bubbleDelay(next = '', rand = Math.random) {
  if (typeof next === 'function') { rand = next; next = '' }
  const len = String(next || '').length
  const typing = 350 + len * 110 // 大约每秒 9 个字
  return Math.round(Math.min(4500, Math.max(700, typing)) * (0.8 + rand() * 0.5))
}
