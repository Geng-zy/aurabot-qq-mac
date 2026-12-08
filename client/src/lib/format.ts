import type { AurabotConfig } from '../types'
import { clipboard } from './api'

export const clone = <T>(o: T): T => (o === undefined ? o : JSON.parse(JSON.stringify(o)) as T)

export const getPath = (obj: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj)

export const setPath = <T extends object>(obj: T, path: string, value: unknown): T => {
  const next = clone(obj)
  let cur = next as Record<string, unknown>
  const ks = path.split('.')
  for (let i = 0; i < ks.length - 1; i++) {
    const key = ks[i]
    if (!key) continue
    const child = cur[key]
    cur = (child && typeof child === 'object' ? child : (cur[key] = {})) as Record<string, unknown>
  }
  const last = ks[ks.length - 1]
  if (last) cur[last] = value
  return next
}

export const cx = (...a: Array<string | false | null | undefined>): string => a.filter(Boolean).join(' ')

/** token 数量用 K / M / B 表示：1234 → 1.2K；1234567 → 1.23M；1234567890 → 1.23B */
export const fmtTokens = (n: unknown): string => {
  const v = Math.round(Number(n) || 0)
  if (v < 1000) return String(v)
  if (v < 1_000_000) return (v / 1000).toFixed(v < 100_000 ? 1 : 0) + 'K'
  if (v < 1_000_000_000) return (v / 1_000_000).toFixed(v < 10_000_000 ? 2 : 1) + 'M'
  return (v / 1_000_000_000).toFixed(2) + 'B'
}

/**
 * 花费：「0.05 元」——「元」放后面（中文习惯），货币符号（¥ / $）才放前面。
 * 小于 1 分保留 4 位并去掉多余的 0（0.008 元），别显示成 0.00。
 */
export const fmtCost = (n: unknown, currency = '元'): string => {
  const v = Number(n) || 0
  const text = v === 0 ? '0' : v < 0.01 ? v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : v.toFixed(2)
  return /[\u3400-\u9fff]/.test(String(currency)) ? text + ' ' + currency : String(currency) + text
}

/** chatId → 好认的名字：group:602656027 → 「群 602656027」，system:diary → 「后台 · diary」 */
export const chatLabel = (k: unknown): string => {
  if (!k || k === '（未知）') return '其他后台任务'
  const [kind, id] = String(k).split(':')
  if (kind === 'group') return '群 ' + id
  if (kind === 'private') return '私聊 ' + id
  if (kind === 'system') return '后台 · ' + String(id || '').replace(/^ext-/, '')
  return String(k)
}

const BJ_OFFSET = 8 * 3600_000
const pad2 = (n: number): string => String(n).padStart(2, '0')
const bjPartsOf = (ms: number) => {
  const d = new Date(ms + BJ_OFFSET)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay() }
}

export const fmtNextChange = (at: number, now: number): string => {
  const bj = new Date(at + BJ_OFFSET)
  const hm = pad2(bj.getUTCHours()) + ':' + pad2(bj.getUTCMinutes())
  const a = bjPartsOf(at)
  const n = bjPartsOf(now)
  const days = Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(n.y, n.m - 1, n.d)) / 86400_000)
  if (days <= 0) return hm
  if (days === 1) return '明天 ' + hm
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][a.dow] + ' ' + hm
}

export const pct = (v: unknown): number => Math.round((Number(v) || 0) * 100)

export const REACT_MOOD_BANDS: Array<[string, number]> = [
  ['85 以上', 1.6],
  ['70–84', 1.25],
  ['50–69', 1],
  ['35–49', 0.5],
  ['35 以下', 0.3],
]

export const pitchNum = (s: unknown): number => {
  const m = /^([+-]?\d+)Hz$/i.exec(String(s || ''))
  return m ? Math.max(-80, Math.min(80, Number(m[1]))) : 0
}
export const pitchText = (n: number): string => (n < 0 ? '-' : '+') + Math.abs(n) + 'Hz'
export const pitchLabel = (n: number): string => (n === 0 ? '正常（+0Hz）' : (n > 0 ? '+' : '') + n + ' Hz')

export const timeAgo = (t: number | undefined | null): string => {
  if (!t) return '—'
  const s = Math.round((Date.now() - t) / 1000)
  if (s < 60) return '刚刚'
  if (s < 3600) return Math.floor(s / 60) + ' 分钟前'
  if (s < 86400) return Math.floor(s / 3600) + ' 小时前'
  return new Date(t).toLocaleDateString()
}

export const runMode = (cfg: Pick<AurabotConfig, 'debug' | 'dryRun'> | null | undefined): string =>
  (cfg?.debug ? '调试模式' : cfg?.dryRun ? '试运行' : '正式模式')
export const personaDraftKey = (id: string): string => 'aurabot.persona.draft.' + id

export type ToastFn = (msg: unknown, kind?: 'ok' | 'err' | '') => void

export const copy = (text: string, toast: ToastFn, msg?: string): void => {
  Promise.resolve().then(() => clipboard(text)).then(
    () => { if (msg) toast(msg, 'ok') },
    () => toast('复制失败，手动选中复制吧', 'err'),
  )
}

export const MIND_KIND: Record<string, string> = {
  event: '经历', experience: '看过的', fact: '知道的事', hearsay: '听说的', belief: '我觉得',
  intention: '要做的事', semantic: '整理出来的', noted: '特意记下的', 'public-note': '可聊的片段',
  'shared-note': '允许分享的片段', dream: '梦', 'own-post': '自己发过的', pending: '惦记别人的事',
  date: '每年的日子', 'day-summary': '那天的回顾', 'week-summary': '那一周的回顾', 'month-summary': '那个月的回顾',
}
export const MIND_LEVEL: Record<string, string> = {
  clear: '记得清楚',
  vague: '只记得大概',
  tip: '要很强的线索才想得起',
}

export const mindDay = (at: number | undefined | null): string => {
  if (!at) return '时间未知'
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export const AUDIENCE_OPTIONS = [
  { value: 'all', label: '所有人可见' },
  { value: 'friends', label: '好友可见' },
  { value: 'selected', label: '部分好友可见' },
  { value: 'excluded', label: '部分好友不可见' },
  { value: 'self', label: '仅自己可见' },
]
export const AUDIENCE_LABEL: Record<string, string> = Object.fromEntries(AUDIENCE_OPTIONS.map((o) => [o.value, o.label]))
export const SOCIAL_KIND: Record<string, string> = { reply: '回复评论', comment: '评论', like: '点赞' }

export const PSEC_HEAD = /^【([^】\n]{1,30})】\s*$/
export const PSEC_SUGGEST = ['你的样子', '性格', '打字习惯', '情绪是活的', '你的生活', '和管理员的关系', '绝对禁止']
export const PSEC_COLORS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => 'var(--ab-psec-' + n + ')')

export interface PersonaSec {
  k: number
  title: string | null
  text: string
}

let psecSeq = 0
export const psec = (title: string | null, text: string): PersonaSec => ({ k: ++psecSeq, title, text })

export const splitPersona = (body: unknown): PersonaSec[] => {
  const first = psec(null, '')
  const out = [first]
  let cur = first
  let buf: string[] = []
  const flush = () => {
    cur.text = buf.join('\n').replace(/^\n+/, '').replace(/\s+$/, '')
    buf = []
  }
  for (const line of String(body || '').replace(/\r\n/g, '\n').split('\n')) {
    const m = PSEC_HEAD.exec(line.replace(/[\u200B-\u200D\uFEFF]/g, '').trim())
    if (m) {
      flush()
      cur = psec((m[1] || '').trim(), '')
      out.push(cur)
    } else {
      buf.push(line)
    }
  }
  flush()
  return out
}

export const joinPersona = (secs: PersonaSec[]): string => secs
  .map((s) => (s.title === null ? s.text.trim() : '【' + (s.title.trim() || '未命名') + '】\n' + s.text.replace(/\s+$/, '')))
  .filter(Boolean)
  .join('\n\n')

export const autoRows = (text: unknown): number => Math.min(22, Math.max(3, String(text || '').split('\n').length + 1))

export const fmtBytes = (n: number): string => (n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + ' GB' : (n / 1024 ** 2).toFixed(n >= 100 * 1024 ** 2 ? 0 : 1) + ' MB')

export const fmtDur = (ms: number): string => {
  const sec = Math.max(0, Math.round(ms / 1000))
  return sec >= 60 ? Math.floor(sec / 60) + ' 分 ' + (sec % 60) + ' 秒' : sec + ' 秒'
}

export const isEnterSubmit = (e: { key: string; nativeEvent?: { isComposing?: boolean; keyCode?: number }; isComposing?: boolean; keyCode?: number }): boolean => {
  const composing = Boolean(e.nativeEvent?.isComposing ?? e.isComposing)
  const keyCode = e.nativeEvent?.keyCode ?? e.keyCode
  return e.key === 'Enter' && !composing && keyCode !== 229
}
