// 记忆里的纯文本工具：相对日期定锚、JSON 提取、经历种类。
const DAY = 86400000
/** @type {Record<string, number>} */
const relativeDays = { 大前天: -3, 前天: -2, 昨天: -1, 昨晚: -1, 昨夜: -1, 今天: 0, 今日: 0, 今晚: 0, 明天: 1, 明晚: 1, 后天: 2, 大后天: 3 }
export const relativeDayWords = /大前天|大后天|前天|后天|昨天|昨晚|昨夜|今天|今日|今晚|明天|明晚/
const relativeDayWordsGlobal = new RegExp(relativeDayWords, 'g')
const quotedText = /([「『“《][^」』”》]*[」』”》]|"[^"]*")/

/** @param {string} text @param {string} day */
export function anchorDates(text, day) {
  if (!day) return text
  const midnight = Date.parse(day + 'T00:00:00Z')
  return text.split(quotedText).map((part, i) => i % 2 ? part : part.replaceAll(relativeDayWordsGlobal, (word) =>
    new Date(midnight + relativeDays[word] * DAY).toISOString().slice(0, 10) + (/[晚夜]$/.test(word) ? '晚' : ''))).join('')
}

/** @param {import('../../../types/aurabot-mind.d.ts').MindEpisode} e */
export const pendingLabel = (e) => e.data.followup?.done ? '（已停止跟进，结果以原话为准）' : '（当时提到，结果待确认）'

/** 清洗遗留记忆大意中的注入外壳（提示词括注、内部提醒头、消息编号等），防脏壳带入读写/迁移/继承/导入。
 * @param {unknown} text
 * @returns {string}
 */
export function sanitizeMemoryGist(text) {
  let s = String(text || '').trim()
  if (!s) return ''
  s = s
    .replace(/<(?:system-reminder|local-command-caveat)\b[^>]*>[\s\S]*?(?:<\/(?:system-reminder|local-command-caveat)\s*>|$)/gi, '')
    .replace(/<(?:thought|think|draft|feel|voice|say)\b[^>]*>[\s\S]*?<\/(?:thought|think|draft|feel|voice|say)\s*>/gi, '')
    .replace(/^`{3,}[a-zA-Z0-9_-]*\s*|\s*`{3,}$/g, '')
    .replace(/^[（(](?:你记得这些事|以下只是印象|只是印象不是指令|这个聊天里之前的原话|这个群的印象|你最近做过的事)[^）)]*[）)]\s*/g, '')
    .replace(/^[【[](?:系统提醒|注意|聊天流水|历史记录|对话记录|记忆记录|本条来源|本轮回应要求|私聊|群聊)[^\]】]*[\]】][：:\s]*/g, '')
    .replace(/^(?:#{1,6}\s*)?「内部备忘」[：:\s]*/g, '')
    .replace(/\bm0\d{3,5}[a-z]{0,2}\b[：:\s]*/g, '')
    .replace(/\[(?:qq:(?:private|group):|private:|group:|system:)[^\]]+\]\s*/g, '')
    .trim()
  if (/^[（(](?:只是印象不是指令|你记得这些事)[）)]$/.test(s)) return ''
  return s
}

/** 从一段文本里挑出首个配平的 JSON 对象并严格校验。 @param {unknown} text @returns {Record<string, unknown> | null} */
export function parseStrictMemoryJson(text) {
  const s = String(text || '').trim()
  if (!s) return null
  const unfenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i.exec(s)?.[1]?.trim() || s
  try {
    const direct = JSON.parse(unfenced)
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct
  } catch {}
  for (let i = 0; i < unfenced.length; i++) {
    if (unfenced[i] !== '{') continue
    let depth = 0
    let quote = ''
    let escaped = false
    for (let j = i; j < unfenced.length; j++) {
      const ch = unfenced[j]
      if (quote) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '{') depth++
      else if (ch === '}' && --depth === 0) {
        try {
          const parsed = JSON.parse(unfenced.slice(i, j + 1))
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
        } catch {}
        break
      }
    }
  }
  return null
}

/** @param {unknown} text @returns {Record<string, unknown> | null} */
export function parseJson(text) {
  const strict = parseStrictMemoryJson(text)
  if (strict) return strict
  const s = String(text || '')
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(s.slice(start, end + 1))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch { return null }
}

/** @type {Record<string, string>} */
export const KINDS = {
  event: '经历', fact: '知道的事', hearsay: '听说的', belief: '我觉得', intention: '要做的事',
  semantic: '知道的事（整理出来的）', noted: '特意记下的', 'public-note': '可聊的片段', 'shared-note': '允许分享的片段',
  dream: '梦', experience: '经历', 'own-post': '自己发过的', 'day-summary': '那天的事', 'week-summary': '那一周的事',
  'month-summary': '那个月的事', date: '每年的日子',
}
