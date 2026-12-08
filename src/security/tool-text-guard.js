// @ts-check
// 出站协议/工具调用文本防御：识别并剥离 DSML / antml / XML 协议标签、伪装 JSON 调用、自然语言调用语句与通用工具标签，
// 并按解释/示例语境做代码围栏豁免。仅处理安全区间探测，无状态、0 内部依赖。

const ZERO_WIDTH_CHARS = new Set(['\u200B', '\u200C', '\u200D', '\uFEFF', '\u2060'])
/** @param {unknown} s */
const stripZeroWidth = (s) => {
  let out = ''
  for (const ch of String(s || '')) if (!ZERO_WIDTH_CHARS.has(ch)) out += ch
  return out
}
/** @param {unknown} s */
const FULLWIDTH = (s) => String(s || '').replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

/** 去掉 Markdown 痕迹，保留文字本身。 @param {unknown} text */
export function stripMarkdown(text) {
  return String(text || '')
    .replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1$2')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 $2')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// 「解释格式/示例」的上下文：这类回答里的代码块/示例不该被工具删除掏空。
const EXPLAIN_CONTEXT = /(?:例如|比如|示例|例子|举例|解释|说明|格式|写法|怎么写|怎样写|如何写|这样写|这么写|写成|教我|模板|代码如下|代码块|演示|demo|example|提示词|标签)/i
const PROTO_ATTRS = /^(?:name|arguments?|input|id|callid|type|function|parameters?|parameter|prompt|content|text|json|args|new|old|value|tool|query|q)$/
const PROTO_NAMES = ['functioncalls', 'functioncall', 'toolcalls', 'toolcall', 'tooloutputs', 'tooloutput', 'toolsection', 'tooluse', 'parameter', 'parameters', 'invoke', 'calls', 'call', 'prompt']

/**
 * 代码围栏 / 行内代码范围：解释语境下里面的工具示例保留。
 * @param {string} raw
 * @returns {Array<{ start: number, end: number, fence: boolean }>}
 */
export function codeRanges(raw) {
  /** @type {Array<{ start: number, end: number, fence: boolean }>} */
  const ranges = []
  for (const m of raw.matchAll(/```[\s\S]*?```/g)) ranges.push({ start: m.index, end: m.index + m[0].length, fence: true })
  for (const m of raw.matchAll(/`[^`\n]+`/g)) {
    if (ranges.some((r) => m.index >= r.start && m.index < r.end)) continue
    ranges.push({ start: m.index, end: m.index + m[0].length, fence: false })
  }
  return ranges
}

/** @param {Array<{ start: number, end: number }>} code @param {number} start @param {number} end */
export const insideCode = (code, start, end) => code.some((r) => start >= r.start && end <= r.end)

/** 只识别工具协议标签；普通的 <、|、HTML 和聊天控制标签不在这里处理。 @param {string} token */
function toolTag(token) {
  let body = FULLWIDTH(stripZeroWidth(token)).slice(1).replace(/>$/, '').trim()
  if (!body) return null
  // 闭合标签可能是 </invoke>、</|DSML|invoke>、<|DSML|/invoke>：斜杠可能在前缀前或前缀后
  const closing = /^[|｜]*\s*\//.test(body) ||
    /^(?:(?:[|｜]\s*)+d\s*s\s*m\s*l(?=\s|[|｜]|$)\s*(?:[|｜]\s*)+)\s*\//i.test(body) ||
    /^antml\s*:\s*\//i.test(body)
  body = body.replace(/^[|｜]*\s*\/\s*/, '')
  const prefix = /^(?:(?:[|｜]\s*)+d\s*s\s*m\s*l(?=\s|[|｜]|$)\s*(?:[|｜]\s*)*|antml\s*:\s*)/i.exec(body)
  const hadPrefix = Boolean(prefix)
  if (hadPrefix && prefix) body = body.slice(prefix[0].length)
  body = body.replace(/^[|｜]*\s*\/\s*/, '').replace(/\/\s*$/, '')
  const compact = body.replace(/[\s\u3000]+/g, '')
  const boundary = /^(?:[|｜]+)?(tool(?:[▁_]*(?:calls?|outputs?|section))*)[▁_]*(begin|end)(?:[|｜]+)?$/i.exec(compact)
  if (boundary) return { key: boundary[1].toLowerCase().replace(/[▁_]/g, ''), closing: boundary[2].toLowerCase() === 'end' }
  if (/^[|｜]*tool[▁_]*sep[|｜]*$/i.test(compact)) return { key: 'toolsep', closing: true }
  const bare = compact.replace(/^[|｜]+|[|｜]+$/g, '')
  if (/^(?:begin[\s_-]*of[\s_-]*thought|end[\s_-]*of[\s_-]*thought)$/i.test(bare)) return { key: 'thinking', closing: /^end/i.test(bare) }
  if (/^think(?:ing)?$/i.test(bare)) return { key: 'thinking', closing }
  const eq = body.indexOf('=')
  const head = FULLWIDTH(eq >= 0 ? body.slice(0, eq) : body).replace(/[\s\u3000_:-]+/g, '').toLowerCase()
  for (const name of [...PROTO_NAMES].sort((a, b) => b.length - a.length)) {
    if (!head.startsWith(name)) continue
    const rest = head.slice(name.length)
    if (!rest || PROTO_ATTRS.test(rest)) return { key: name, closing }
  }
  if (hadPrefix) return { key: 'protocol:' + compact.toLowerCase(), closing }
  return null
}

/** 单次线性括号扫描：只收集配平的 {…} / […] 区间（含单引号/双引号字符串边界）。 @param {string} raw @param {number} maxLen */
function balancedSpans(raw, maxLen) {
  /** @type {Array<{ start: number, end: number }>} */
  const spans = []
  /** @type {Array<{ i: number, c: string }>} */
  const stack = []
  let quote = ''
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (quote) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === quote) quote = ''
      else if (c === '\n' && quote === "'") quote = ''
      continue
    }
    if ((c === '"' || c === "'") && stack.length > 0) { quote = c; continue }
    if (c === '{' || c === '[') { stack.push({ i, c }); continue }
    if (c === '}' || c === ']') {
      const top = stack.pop()
      if (!top) continue
      if ((c === '}' && top.c !== '{') || (c === ']' && top.c !== '[')) { stack.length = 0; continue }
      const span = { start: top.i, end: i + 1 }
      if (span.end - span.start <= maxLen) spans.push(span)
    }
  }
  return spans
}

/** 严格 JSON 不行时，容忍单引号 / 无引号 key / Python 的 True/False/None。 @param {string} text @returns {unknown} */
function parseJsonLoose(text) {
  try { return JSON.parse(text) } catch {}
  let t = String(text)
  t = t.replace(/'((?:[^'\\]|\\.)*)'/g, (_m, inner) => JSON.stringify(inner.replace(/\\'/g, "'")))
  t = t.replace(/\bTrue\b/g, 'true').replace(/\bFalse\b/g, 'false').replace(/\bNone\b/g, 'null')
  t = t.replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
  try { return JSON.parse(t) } catch { return null }
}

/** @param {unknown} v */
function isToolCallValue(v) {
  /** @param {unknown} name */
  const toolName = (name) => typeof name === 'string' && /^[a-z][a-z0-9_.:-]*$/i.test(name)
  /** @param {unknown} x @returns {boolean} */
  const isCall = (x) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return false
    const obj = /** @type {Record<string, unknown>} */ (x)
    const fc = obj.functionCall && typeof obj.functionCall === 'object' ? /** @type {Record<string, unknown>} */ (obj.functionCall) : null
    return Boolean(
      (toolName(obj.name) && Object.hasOwn(obj, 'arguments') && Object.keys(obj).every((k) => ['name', 'arguments', 'id', 'type'].includes(k))) ||
      (obj.type === 'tool_use' && toolName(obj.name) && Object.hasOwn(obj, 'input')) ||
      (obj.type === 'function' && isCall(obj.function)) || isCall(obj.function_call) ||
      (fc && toolName(fc.name) && Object.hasOwn(fc, 'args')) ||
      (Array.isArray(obj.tool_calls) && obj.tool_calls.length && obj.tool_calls.every(isCall)),
    )
  }
  return Boolean(isCall(v)) || Boolean(Array.isArray(v) && v.length && v.every(isCall))
}

/** 解释/示例语境里，代码块或示例里的工具写法保留；其余照旧删除。 @param {{ start: number, end: number, kind: string, paired: boolean }} range @param {{ explain: boolean, code: Array<{ start: number, end: number }>, ownerPrivate: boolean, raw: string }} ctx */
function rangeExempt(range, { explain, code, ownerPrivate, raw }) {
  const inCode = insideCode(code, range.start, range.end)
  const fenceOnly = /^\s*```[\s\S]*```\s*$/.test(raw)
  if (range.kind === 'tag') {
    if (inCode && (explain || (ownerPrivate && !fenceOnly))) return true
    if (!range.paired && explain && !inCode) return true
    return false
  }
  if (range.kind === 'json') return inCode ? (explain || (ownerPrivate && !fenceOnly)) : (explain && ownerPrivate)
  if (range.kind === 'generic') return inCode && (explain || ownerPrivate)
  return false
}

/**
 * 扫描出站文本中的工具调用及内部推理区间。
 * @param {string} raw
 * @param {{ ownerPrivate?: boolean }} [opts]
 * @returns {Array<{ start: number, end: number }>}
 */
export function toolTextRanges(raw, { ownerPrivate = false } = {}) {
  /** @type {Array<{ start: number, end: number, kind: string, paired: boolean }>} */
  const found = []
  /** @type {Array<{ key: string, start: number }>} */
  const stack = []
  for (const match of raw.matchAll(/[<＜][^<>＜＞]*(?:[>＞]|(?=[<＜])|$)/g)) {
    const tag = toolTag(match[0])
    if (!tag) continue
    const range = { start: match.index, end: match.index + match[0].length, kind: 'tag', paired: false }
    found.push(range)
    if (tag.closing) {
      let hit = -1
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].key === tag.key) { hit = i; break }
      if (hit !== -1) {
        found.push({ start: stack[hit].start, end: range.end, kind: 'tag', paired: true })
        stack.splice(hit)
      }
    } else if (/[>＞]$/.test(match[0]) && !/[/／]\s*[>＞]$/.test(match[0])) {
      stack.push({ key: tag.key, start: range.start })
    }
  }
  for (const open of stack) if (open.key === 'thinking') found.push({ start: open.start, end: raw.length, kind: 'tag', paired: true })
  for (const m of raw.matchAll(/<feel>[\s\S]*?(?:<\/feel>|$)/gi)) found.push({ start: m.index, end: m.index + m[0].length, kind: 'tag', paired: true })

  const budget = { chars: 300_000, parses: 400 }
  /** @type {Array<{ start: number, end: number }>} */
  const parsed = []
  for (const span of balancedSpans(raw, 8000).sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (parsed.some((r) => span.start >= r.start && span.end <= r.end)) continue
    const slice = raw.slice(span.start, span.end)
    if (!/(?:name|arguments|tool_use|function_call|functionCall|tool_calls|input)/.test(slice)) continue
    if (budget.chars < slice.length || budget.parses <= 0) break
    budget.chars -= slice.length
    budget.parses--
    if (!isToolCallValue(parseJsonLoose(slice))) continue
    found.push({ start: span.start, end: span.end, kind: 'json', paired: true })
    parsed.push(span)
  }

  const invocation = stripMarkdown(raw)
    .replace(/<\/?(?:voice|reply|at)\b[^>]*>/gi, '').replace(/\|\|\|/g, '').trim()
    .replace(/^[「“"']+|[」”"']+$/g, '')
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  const call = /^调用工具\s*[a-z][a-z0-9_.:-]*\s*\(/i.exec(invocation)
  if (call) {
    let depth = 1, quote = '', escaped = false
    for (let i = call[0].length; i < invocation.length; i++) {
      const c = invocation[i]
      if (quote) {
        if (escaped) escaped = false
        else if (c === '\\') escaped = true
        else if (c === quote) quote = ''
      } else if (c === '"' || c === "'") quote = c
      else if (c === '(') depth++
      else if (c === ')' && --depth === 0) {
        if (/^[。.!！]?$/.test(invocation.slice(i + 1).trim())) found.push({ start: 0, end: raw.length, kind: 'natural', paired: true })
        break
      }
    }
  }

  for (const match of raw.matchAll(/[<＜]\s*[/／]?\s*(?:tool|function|invoke|param(?:eter)?|antml|dsml|arguments?|call|qq|qzone|song|memory|mood|sticker|diary|video|voice|contact|profile|purpose|speak|draw|image|send|get|set)[_:\s]+[a-z0-9_]+["＂]?\s*[>＞]/gi)) {
    if (toolTag(match[0])) continue
    found.push({ start: match.index, end: match.index + match[0].length, kind: 'generic', paired: false })
  }

  const explain = EXPLAIN_CONTEXT.test(raw)
  const code = codeRanges(raw)
  const ranges = found
    .filter((range) => !rangeExempt(range, { explain, code, ownerPrivate, raw }))
    .map(({ start, end }) => ({ start, end }))

  for (const m of raw.matchAll(/```[a-z0-9_-]*\s*\n?([\s\S]*?)```/gi)) {
    const start = m.index + m[0].indexOf(m[1])
    if (ranges.some((r) => r.start >= start && r.end <= start + m[1].length) && !withoutToolRanges(raw, ranges.sort((a, b) => a.start - b.start || b.end - a.end), start, start + m[1].length).trim()) {
      ranges.push({ start: m.index, end: m.index + m[0].length })
    }
  }
  return ranges.sort((a, b) => a.start - b.start || b.end - a.end)
}

/** @param {string} raw @param {Array<{ start: number, end: number }>} ranges @param {number} [start] @param {number} [end] */
export function withoutToolRanges(raw, ranges, start = 0, end = raw.length) {
  let clean = '', last = start
  for (const range of ranges) {
    if (range.end <= last) continue
    if (range.start >= end) break
    if (range.start > last) clean += raw.slice(last, range.start)
    last = Math.min(end, range.end)
  }
  return clean + raw.slice(last, end)
}

/** 合并区间：排序后重叠/相接的合成一段，避免同一段文字被删两次。 @param {Array<{ start: number, end: number }>} ranges */
export function mergeRanges(ranges) {
  /** @type {Array<{ start: number, end: number }>} */
  const out = []
  for (const r of [...ranges].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else out.push({ start: r.start, end: r.end })
  }
  return out
}

/** @param {unknown} text */
export function stripToolText(text) {
  const raw = String(text || '')
  return withoutToolRanges(raw, toolTextRanges(raw))
}
