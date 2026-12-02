// @ts-check
// 出站文本清洗：洗 Markdown、剥掉模型漏出的工具调用/泄漏标记、按长度上限截断。
// 协议与 JSON 调用识别下沉至 security/tool-text-guard.js，本模块负责统合清洗、提示词防漏与段/字数规整。

import { contextInjectionRanges, currentPromptSources, promptFingerprint, promptTextRanges } from './leak-guard.js'
import { stripHtmlFragments } from './html-fragments.js'
import {
  codeRanges,
  insideCode,
  mergeRanges,
  stripMarkdown,
  stripToolText,
  toolTextRanges,
  withoutToolRanges,
} from './tool-text-guard.js'

export { codeRanges, insideCode, stripMarkdown, stripToolText }

export const SILENCE = '[沉默]'

// 模型偶尔把自己那边的内部语法漏进正文，这些都不能发到 QQ，得在解析入口洗掉：
//   - 工具调用的收尾标记，比如 </｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>（全角竖线包着关键字）
//   - 上下文插件给历史消息挂的编号（m00896 / m00896b），提示词里说了不许抄，但它会抄
// 编号是 5 位起（补零写法 m00xxx）；4 位的 m1005、m1136 是打印机型号，不能误伤。
const SPECIAL_TOKEN = /<\/?[｜|]{1,2}\s*[A-Za-z_]+\s*[｜|]{1,2}[^<>]*>/g
const CONTEXT_REF = '(?:m0\\d{3,5}|m[1-9]\\d{4,6})[a-z]{0,2}'
const REF_AT_HEAD = new RegExp(`^[ \\t]*(?:${CONTEXT_REF})[ \\t]*[，,：:、]?[ \\t]*`)
const REF_INLINE = new RegExp(`(?<![A-Za-z0-9])(?:${CONTEXT_REF})(?![A-Za-z0-9])`, 'g')
const REF_IN_BAD_TAG = new RegExp(`<reply\\s*[:：]\\s*(?:${CONTEXT_REF})\\s*>`, 'gi')

/**
 * 洗掉模型漏出来的内部标记与消息编号：行首连标点一起清，行中行尾留个空格；洗完是空的就当「这次不说话」。
 * @param {unknown} text
 */
export function stripModelArtifacts(text) {
  const cleaned = String(text || '')
    .replace(SPECIAL_TOKEN, '')
    .replace(REF_IN_BAD_TAG, '')
    .split('\n')
    .map((line) => line.replace(REF_AT_HEAD, '').replace(REF_INLINE, ''))
    .join('\n')
  // 收空格只在代码块外面做：YAML/Python 里的缩进是内容，不能被压扁。
  const code = codeRanges(cleaned)
  /** @param {string} chunk */
  const squeeze = (chunk) => chunk.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n')
  if (!code.length) return squeeze(cleaned).trim()
  let out = ''
  let last = 0
  for (const range of code) {
    out += squeeze(cleaned.slice(last, range.start)) + cleaned.slice(range.start, range.end)
    last = range.end
  }
  return (out + squeeze(cleaned.slice(last))).trim()
}

/** 是不是「这次不说话」。 @param {unknown} text */
export function isSilence(text) {
  const t = String(text || '').trim()
  return t === '' || t === SILENCE || t === '［沉默］' || t === '(沉默)' || t === '（沉默）'
}

/** @param {string} text */
function visibleContent(text) {
  const content = stripMarkdown(text)
    .replace(/<\/?(?:voice|reply|at|poke|sticker|face)\b[^>]*>/gi, '')
    .replace(/[@＠][^\s@＠<>|｜]+/g, '')
    .replace(/\|\|\|/g, '')
    .trim()
  return isSilence(content) ? '' : content.replace(/^[\s\p{P}]*|[\s\p{P}]*$/gu, '').trim()
}

/**
 * @typedef {{
 *   warn?: (msg: string) => void,
 *   promptSources?: string[],
 *   fingerprint?: ReturnType<typeof promptFingerprint>,
 *   userText?: string,
 *   ownerPrivate?: boolean,
 *   allowPromptEcho?: boolean,
 *   onPromptDecision?: (kept: boolean) => void,
 *   onRanges?: (ranges: Array<{ start: number, end: number }>) => void,
 *   protectedText?: (text: string) => boolean,
 * }} CleanOutboundOptions
 */

/**
 * 所有投递路径共用这一份清洗，区间也交给消息段出口使用。
 * @param {unknown} text
 * @param {CleanOutboundOptions} [opts]
 */
export function cleanOutboundText(text, { warn, promptSources, fingerprint, userText, ownerPrivate = false, allowPromptEcho = false, onPromptDecision, onRanges, protectedText } = {}) {
  const active = currentPromptSources()
  const sources = promptSources ?? [...(active?.system.values() || []), active?.context || '', ...(active?.memory || [])]
  const raw = String(text || '')
  if (raw && protectedText?.(raw)) {
    warn?.('消息含其他会话的私密内容，已拦下')
    onRanges?.([{ start: 0, end: raw.length }])
    return ''
  }
  const { cuts: htmlCuts } = stripHtmlFragments(raw)
  const tools = [...toolTextRanges(raw, { ownerPrivate }), ...contextInjectionRanges(raw)]
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const baseRanges = mergeRanges([...tools, ...htmlCuts])
  const toolClean = withoutToolRanges(raw, baseRanges)
  const prompts = (allowPromptEcho ? [] : promptTextRanges(toolClean, fingerprint || promptFingerprint(sources, userText ?? active?.userText ?? '')))
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const promptClean = withoutToolRanges(toolClean, prompts)
  const removePrompts = Boolean(prompts.length && (!ownerPrivate || isSilence(visibleContent(promptClean))))
  onPromptDecision?.(Boolean(ownerPrivate && prompts.length && !removePrompts))
  let ranges = baseRanges
  if (removePrompts) {
    /** @type {number[]} */
    const offsets = []
    let r = 0
    for (let i = 0; i < raw.length; i++) {
      while (r < baseRanges.length && baseRanges[r].end <= i) r++
      if (r < baseRanges.length && baseRanges[r].start <= i) continue
      offsets.push(i)
    }
    ranges = mergeRanges([...baseRanges, ...prompts.map((p) => ({ start: offsets[p.start], end: offsets[p.end - 1] + 1 }))])
  }
  let clean = withoutToolRanges(raw, ranges)
  if (ranges.length && isSilence(visibleContent(clean))) {
    warn?.(removePrompts ? '模型输出整段都是提示词复读，已拦下并按沉默处理' : '模型输出整段都是工具调用文字，已拦下并按沉默处理')
    clean = ''
  }
  onRanges?.(ranges)
  return clean
}

/**
 * 最终平台出口：合并检查整条消息的文字段，避免调用被拆段绕过；引用、@ 和媒体段原样保留。
 * @template {{ type: string, data?: Record<string, unknown> }} TSeg
 * @param {TSeg[]} message
 * @param {CleanOutboundOptions} [options]
 * @returns {TSeg[]}
 */
export function cleanOutboundSegments(message, options) {
  const texts = message.filter((seg) => seg.type === 'text')
  const raw = texts.map((seg) => String(seg.data?.text || '')).join('')
  if (options?.protectedText) {
    const embedded = message.flatMap((seg) => seg.type === 'text' ? [] : ['title', 'summary', 'desc', 'content', 'text', 'name', 'data']
      .map((key) => seg.data?.[key]).filter((value) => typeof value === 'string'))
    if ([raw, ...embedded].some(options.protectedText)) {
      options.warn?.('已拦下疑似包含私密记忆的回复')
      return []
    }
  }
  if (!texts.length) return message
  /** @type {Array<{ start: number, end: number }>} */
  let ranges = []
  const clean = cleanOutboundText(raw, { ...options, onRanges: (value) => { ranges = value } })
  if (clean === raw) return message
  let offset = 0
  const result = message.flatMap((seg) => {
    if (seg.type !== 'text') return [seg]
    const start = offset
    offset += String(seg.data?.text || '').length
    const value = clean ? withoutToolRanges(raw, ranges, start, offset) : ''
    return value ? [{ ...seg, data: { ...seg.data, text: value } }] : []
  })
  return result.some((seg) => seg.type === 'text' ? String(seg.data?.text || '').trim() : !['reply', 'at'].includes(seg.type)) ? result : []
}

export const MAX_OUTBOUND_CHARS = 1500

/**
 * 限制所有文字段的总长度，保留段落顺序和其余字段。
 * @template TPart
 * @param {TPart[]} parts
 * @param {(part: TPart) => unknown} textOf
 * @param {(part: TPart, nextText: string) => TPart} replaceText
 * @param {number} [limit]
 * @returns {TPart[]}
 */
export function capOutboundText(parts, textOf, replaceText, limit = MAX_OUTBOUND_CHARS) {
  let left = limit
  return parts.flatMap((part) => {
    const text = textOf(part)
    if (typeof text !== 'string') return [part]
    const chars = Array.from(text)
    if (chars.length <= left) {
      left -= chars.length
      return [part]
    }
    if (!left) return []
    const clipped = chars.slice(0, left - 1).join('') + '…'
    left = 0
    return [replaceText(part, clipped)]
  })
}
