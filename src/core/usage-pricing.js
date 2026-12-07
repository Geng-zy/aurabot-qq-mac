// token 计费与模块归属：价目表、模型匹配、花费换算、工具→模块映射。
// 从 core/usage.js 拆出（2026-11-30 R3 第二刀）：这部分是纯查表与换算，存储与聚合仍留在 usage.js。
import { isPeak } from './offpeak.js'

export const DEFAULT_PRICING = {
  currency: '元',
  fx: 7.2, // 美元价 → 人民币用的汇率，只影响下面按 USD 收录的条目
  models: {
    // ── DeepSeek（官方价，带峰谷）───────────────────────────────
    'deepseek-pro': { match: 'deepseek.*pro|v4-pro', in: 4.5, out: 13.5, cached: 0.15, peak: { in: 9, out: 27, cached: 0.3 }, note: '官方价，峰时翻倍' },
    'deepseek-flash': { match: 'deepseek', in: 1, out: 4, cached: 0.02, peak: { in: 2, out: 8, cached: 0.04 }, note: '官方价，峰时翻倍' },
    // ── OpenAI（USD 折元）─────────────────────────────────────
    'gpt-5.6': { match: 'gpt-5\\.6', in: 28.8, out: 144, cached: 2.88 },
    'gpt-5.5': { match: 'gpt-5\\.5', in: 36, out: 216, cached: 3.6 },
    'gpt-5.4': { match: 'gpt-5\\.4', in: 18, out: 108, cached: 1.8 },
    'gpt-5.2': { match: 'gpt-5\\.2', in: 12.6, out: 100.8, cached: 1.26 },
    'gpt-5': { match: 'gpt-5', in: 9, out: 72, cached: 0.9 },
    'gpt-4.1': { match: 'gpt-4\\.1', in: 14.4, out: 57.6, cached: 3.6 },
    'gpt-4o-mini': { match: 'gpt-4o-mini', in: 1.08, out: 4.32, cached: 0.54 },
    'gpt-4o': { match: 'gpt-4o', in: 18, out: 72, cached: 9 },
    // ── Anthropic ────────────────────────────────────────────
    'claude-opus': { match: 'claude.*opus', in: 36, out: 180, cached: 3.6 },
    'claude-sonnet': { match: 'claude.*sonnet', in: 21.6, out: 108, cached: 2.16 },
    'claude-haiku': { match: 'claude.*haiku', in: 7.2, out: 36, cached: 0.72 },
    // ── Google Gemini ────────────────────────────────────────
    'gemini-3.1-pro': { match: 'gemini-3(\\.1)?-pro', in: 14.4, out: 86.4, cached: 1.44 },
    'gemini-3-flash': { match: 'gemini-3.*flash', in: 3.6, out: 21.6, cached: 0.36 },
    'gemini-2.5-pro': { match: 'gemini-2\\.5-pro', in: 9, out: 72, cached: 0.9 },
    'gemini-2.5-flash': { match: 'gemini-2\\.5-flash', in: 2.16, out: 18, cached: 0.22 },
    // ── 月之暗面 Kimi ─────────────────────────────────────────
    'kimi-k3': { match: 'kimi-k3|moonshot.*k3', in: 21.6, out: 108, cached: 2.16 },
    'kimi-k2.6': { match: 'kimi-k2\\.6', in: 6.84, out: 28.8, cached: 1.15 },
    'kimi-k2.5': { match: 'kimi-k2\\.5', in: 4.32, out: 21.6, cached: 0.72 },
    'kimi': { match: 'kimi|moonshot', in: 6.84, out: 28.8, cached: 1.15 },
    // ── 智谱 GLM ─────────────────────────────────────────────
    'glm-5.3': { match: 'glm-5\\.3(?!-flash)', in: 8.23, out: 28.8, cached: 2.06 },
    'glm-5-flash': { match: 'glm-5.*flash', in: 0.82, out: 2.88, cached: 0.24 },
    'glm-4': { match: 'glm-4', in: 4.32, out: 15.84, cached: 0.86 },
    // ── 阿里通义千问 ──────────────────────────────────────────
    'qwen-max': { match: 'qwen.*max', in: 12.17, out: 36.5, cached: 1.22 },
    'qwen-plus': { match: 'qwen.*plus', in: 2.03, out: 8.12, cached: 0.41 },
    'qwen-flash': { match: 'qwen.*flash', in: 0.81, out: 2.74, cached: 0.1 },
    'qwen': { match: 'qwen', in: 2.03, out: 8.12, cached: 0.41 },
    // ── 字节豆包 ─────────────────────────────────────────────
    'doubao-pro': { match: 'doubao.*(pro|seed-2-0-pro)', in: 3.47, out: 17.36, cached: 0.69 },
    'doubao': { match: 'doubao', in: 0.65, out: 3.91, cached: 0.13 },
    // ── 其它常见开源/国产 ─────────────────────────────────────
    'minimax': { match: 'minimax', in: 2.13, out: 8.52, cached: 0.43 },
    'ernie': { match: 'ernie', in: 4.06, out: 18.25, cached: 4.06 },
    'step': { match: 'step-', in: 1.58, out: 9.5, cached: 0.32 },
  },
}

// 旧行没记模型名时按这个估（他们当时只用过 DeepSeek flash）
const ASSUMED_MODEL = 'deepseek-flash'

/** @typedef {{ match: string, in: number, out: number, cached: number, peak?: { in: number, out: number, cached: number } }} PricingModelEntry */
/** @typedef {{ currency: string, fx: number, models: Record<string, PricingModelEntry> }} PricingTable */

/** @type {PricingTable} */
let pricing = DEFAULT_PRICING
/** @type {string[]} */
let holidays = []

/**
 * 由 core/usage.js 在 initUsage 时注入面板里配置的价目与法定节假日。
 * 价目决定「算多少钱」，节假日决定「此刻算不算高峰价」；两者都只是查表输入，状态留在使用方。
 * @param {PricingTable | null | undefined} p
 * @param {string[]} [holidayList]
 */
export function setPricing (p, holidayList = []) {
  pricing = p && typeof p === 'object' ? p : DEFAULT_PRICING
  holidays = Array.isArray(holidayList) ? holidayList : []
}


/** @type {Map<string, RegExp | null>} */
const reCache = new Map()
/** 条目里的 match 是字符串形式的正则（这样 config.json 里也能加），编译一次缓存起来。 @param {PricingModelEntry} entry @param {string} name */
function matches(entry, name) {
  if (!entry || !entry.match) return false
  let re = reCache.get(entry.match)
  if (re === undefined) {
    try { re = new RegExp(entry.match, 'i') } catch { re = null }
    reCache.set(entry.match, re)
  }
  return Boolean(re && re.test(name))
}

/** 找模型对应的价目：先同名，再按定义顺序试 match；都认不出返回 null（= 未定价）。 @param {PricingTable} p @param {string} model */
function priceEntry(p, model) {
  const name = String(model || '').trim().toLowerCase()
  if (!name) return null
  if (p.models[name]) return p.models[name]
  for (const entry of Object.values(p.models)) if (matches(entry, name)) return entry
  return null
}

/** 一次调用的单价（按时刻区分峰谷，只有写了 peak 的（DeepSeek）才有峰谷价）；未定价返回 null。 @param {string} model @param {number | Date} [at] @param {PricingTable} [p] */
export function priceOf(model, at = Date.now(), p = pricing) {
  const entry = priceEntry(p, model)
  if (!entry) return null
  const src = isPeak(at, { holidays }) && entry.peak ? entry.peak : entry
  return { in: Number(src.in) || 0, out: Number(src.out) || 0, cached: Number(src.cached) || 0, peak: Boolean(src === entry.peak) }
}

// 记账用的模块名：模块 id → 中文；system:xxx 的后台轮次标成「xxx（后台）」
/** @type {Record<string, string>} */
const MODULE_LABELS = {
  memory: '记忆', mood: '心情', diary: '空间日记', purpose: '目的引擎', 'purpose-nudge': '目的引擎（追问）',
  stickers: '表情包', imagegen: '生图', video: '生视频', bili: 'Bilibili',
  voice: '语音', song: '翻唱', profile: '改资料', contacts: '好友申请',
  'qq-tools': 'QQ 工具', 'qq-api': 'QQ 接口', 'group-admin': '群管', 'qzone-social': '空间互动',
  // 心智核心的后台用途（记经历、睡觉整理、做梦、深想……），见 src/mind-adapter 的 EFFORT
  'mind:record': '心智核心（记经历）', 'mind:consolidate': '心智核心（睡觉整理）', 'mind:reconsolidate': '心智核心（记忆改写）',
  'mind:dream': '心智核心（做梦）', 'mind:deep': '心智核心（深想）', 'mind:think': '心智核心（念头）',
  'mind:traits': '心智核心（推性格）', 'mind:selfstory': '心智核心（写自己的故事）', 'mind:outreach': '心智核心（主动找你）', 'mind:permission': '心智核心（申请权限）',
  speakup: '主动搭话', bridge: '联动接口', persona: '人格生成', 'model-ping': '模型测试', notice: 'QQ 里提醒你（授权 / 提问）',
  'chat-secretary': '群聊秘书', 'image-recovery': '图片纠偏', 'input-rejection-notice': '内容审核提示', background: '其他后台任务',
}

/**
 * 聊天轮次里「是某个工具干的活」时，把这一步的用量记到工具所属模块名下，别全算成「聊天」。
 * 例：聊天里让她生图 → 她调 `qq_draw_image` → 下一步处理工具结果的调用算「生图」。
 * 返回 '' 表示这个工具不属于任何记账模块（就还按「聊天」算）。
 * @param {string} name
 */
export function moduleOfTool(name) {
  const n = String(name || '').trim().toLowerCase()
  if (!n) return ''
  // 名字前缀猜归属（imagegen_draw → imagegen）；前缀不是模块 id 的，再看这两张表
  const owner = TOOL_MODULES[n] || n.split('_')[0]
  return MODULE_LABELS[owner] || ''
}

// 工具名 → 模块 id：只收「前缀猜不出来」和「前缀会猜错」的，其余走前缀
/** @type {Record<string, string>} */
const TOOL_MODULES = {
  draw_image: 'imagegen',
  qq_draw_image: 'imagegen',
  song_cover: 'song',
  qq_song_cover: 'song',
  group_admin: 'group-admin',
  qq_group_admin: 'group-admin',
  generate_video: 'video',
  qq_generate_video: 'video',
  qq_send_sticker: 'stickers',
  qq_collect_sticker: 'stickers',
  qq_add_sticker: 'stickers',
  qq_edit_sticker: 'stickers',
  qq_save_sticker: 'stickers',
  qq_import_qq_stickers: 'stickers',
}

/**
 * 把「聊天 id」或「模块 id」变成记账用的名字。
 *   group:123 / private:456 → 聊天
 *   system:diary → 空间日记（后台）
 *   memory / mood / … → 记忆 / 心情 …
 * @param {unknown} key
 */
export function moduleLabel(key) {
  const s = String(key || '').trim()
  if (!s) return '其他后台任务'
  if (s.startsWith('system:')) {
    const id = s.slice(7).replace(/^ext-/, '')
    return (MODULE_LABELS[id] || id) + '（后台）'
  }
  if (s.startsWith('group:') || s.startsWith('private:')) return '聊天'
  return MODULE_LABELS[s] || s
}

export const OTHER_BACKGROUND = '其他后台任务'
/** @type {Record<string, string>} */
const LEGACY_MODULES = {
  后台任务: OTHER_BACKGROUND,
  后台会话: OTHER_BACKGROUND,
  其它后台: OTHER_BACKGROUND,
  其他后台: OTHER_BACKGROUND,
  '旧数据（未分模块）': OTHER_BACKGROUND, // 之前那版归置时写进文件的，统一收回来
}

/** 一行记录该归到哪个模块名下（兼容旧标签；认不出的一律「其他后台任务」）。 @param {{ module?: unknown, model?: unknown } | null | undefined} row */
export function moduleOf(row) {
  const m = String(row?.module || '').trim()
  if (!m) return OTHER_BACKGROUND
  if ((m === '后台任务' || m === '后台会话') && row?.model) return '记忆（回查）'
  return LEGACY_MODULES[m] || m
}

/**
 * 一次调用的花费（元）：新输入 / 缓存命中 / 输出三段分开算，峰谷按时刻取价。
 * @param {{ in?: unknown, out?: unknown, cached?: unknown, model?: unknown, at?: number } | null | undefined} row
 * @param {number} [at]
 * @returns {{cost:number, fresh:number, cached:number, output:number, unpriced:boolean, peak:boolean}}
 */
export function costOf(row, at = row?.at) {
  const fresh = Number(row?.in) || 0
  const out = Number(row?.out) || 0
  const cached = Number(row?.cached) || 0
  // 没记模型名的（旧版本记下来的行）按默认模型估，别让它变成「未定价」白用 token；真认不出的模型名仍算未定价
  const price = priceOf(String(row?.model || '').trim() || ASSUMED_MODEL, at)
  if (!price) return { cost: 0, fresh: 0, cached: 0, output: 0, unpriced: true, peak: false }
  const freshCost = (fresh / 1_000_000) * price.in
  const cachedCost = (cached / 1_000_000) * price.cached
  const outputCost = (out / 1_000_000) * price.out
  return { cost: freshCost + cachedCost + outputCost, fresh: freshCost, cached: cachedCost, output: outputCost, unpriced: false, peak: price.peak }
}
