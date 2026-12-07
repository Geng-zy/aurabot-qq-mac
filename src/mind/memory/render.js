// 按想起的清楚程度给出她脑子里的样子。
import { sanitizeMemoryGist } from './text.js'

/**
 * @typedef {import('../../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode
 * @param {{
 *   memorySummary: (e: MindEpisode, text: string) => string,
 *   pendingLabel: (e: MindEpisode) => string,
 *   KINDS: Record<string, string>,
 * }} deps
 */
export function createRender({ memorySummary, pendingLabel, KINDS }) {
  /** @param {MindEpisode} e @param {'clear' | 'vague' | 'tip' | string} level @param {boolean} [compact] */
  return function render(e, level, compact = false) {
    const kind = String(e.data.kind || '')
    const tag = kind === 'pending' ? pendingLabel(e) : KINDS[kind] && kind !== 'event' && kind !== 'experience' ? `（${KINDS[kind]}）` : ''
    const gist = memorySummary(e, sanitizeMemoryGist(e.gist) || e.gist)
    if (e.data.outdated && level !== 'tip') return `以前：${gist}${tag}——后来变了：${e.data.outdated.now}`
    if (level === 'clear') return `${gist}${!compact && e.detail ? '——' + memorySummary(e, e.detail) : ''}${tag}`
    if (level === 'vague' || kind === 'pending') return `好像有这么回事：${gist}${tag}`
    const chars = [...gist]
    return `${chars.slice(0, Math.max(4, Math.ceil(chars.length * 0.4))).join('')}……（一下想不全）`
  }
}
