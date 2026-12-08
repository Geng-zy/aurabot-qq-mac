// token 用量与花费：按「每次调用一行」存，读的时候再聚合（口径参考 qq-agent-plus）。
//
// 一行 = { at, module, chat, model, provider, in, out, cached }
//   module   记账模块：聊天 / 后台会话 / 记忆 / 日记 / 心情 / 目的引擎……
//   chat     哪个聊天（group:123 / private:456 / system:xxx）；后台任务的 ask 没有这个
//   model    这次实际用的模型（拿不到就空着，按默认价估）
//   in/out   prompt / completion tokens；cached = 其中命中前缀缓存的输入
// 只记数字，不记聊天内容；按北京时间分天，保留 90 天。

import { dataDir, readJson, writeJson } from './store.js'
import { beijingDayKey, isPeak } from './offpeak.js'

export const KEEP_DAYS = 90
const SAVE_DELAY = 1500
const DAY_MS = 86_400_000

// 价目表（元 / 百万 tokens）。单位、口径和 qq-agent-plus 的 prices.json 一致。
//
// 来源（2026-11-06 抓的）：
//   · DeepSeek：官方定价页（元/百万，空闲价；peak 是高峰价，北京时间周一~周五 9:00-12:00、
//     14:00-18:00，周末和法定节假日算空闲）
//   · 其它厂商：LiteLLM 维护的 model_prices_and_context_window.json（USD/百万），按 1 USD = 7.2 元
//     折成人民币；这些厂商没有峰谷价，所以不写 peak。
// 匹配：先按模型的完整名字找同名条目，找不到就按定义顺序试每条的 match 正则（不区分大小写）。
// 认不出来的模型 = 未定价（面板里单列，不计花费）——想加自己的价，在 config.usage.pricing.models
// 里补一条即可（match 写成字符串形式的正则，例如 "^my-llm-"）。
// 计费与模块归属搬到了 core/usage-pricing.js（纯查表），这里保留存储/聚合/报告。
import { DEFAULT_PRICING, costOf, moduleOf, setPricing } from './usage-pricing.js'
export { DEFAULT_PRICING, OTHER_BACKGROUND, costOf, moduleLabel, moduleOf, moduleOfTool, priceOf } from './usage-pricing.js'

// 存储位置与按天分键（只服务本文件的落盘与聚合）
/** @typedef {{ at: number, module: string, chat: string, model: string, provider: string, in: number, out: number, cached: number }} UsageRow */

const file = () => dataDir('usage.json')
/** @param {number} [at] */
const dayKey = (at) => beijingDayKey(Number(at || Date.now()))

/** @type {{ days: Record<string, UsageRow[]> } | null} */
let state = null
/** @type {ReturnType<typeof setTimeout> | null} */
let saveTimer = null
/** @type {string[]} */
let lastHolidays = [] // 报告里的「现在是否高峰价」要用同一份节假日表
/** @type {{ currency?: string } & Record<string, unknown>} */
let lastPricing = DEFAULT_PRICING // 报告里的币种符号（价目表由 initUsage 注入）

function emptyTotals() {
  return {
    runs: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0,
    cost: 0, peakCost: 0, offPeakCost: 0, peakTokens: 0,
    freshCost: 0, cachedCost: 0, outputCost: 0,
    unpricedCalls: 0, unpricedTokens: 0, assumedCalls: 0,
    cacheHitRate: 0, peakRatio: 0,
    /** @type {Array<{ model: string, calls: number, tokens: number }>} */
    unpricedModels: [],
  }
}

/** 把一批调用行汇总成面板要的数字。 @param {UsageRow[]} rows */
function totalsOf(rows) {
  const t = emptyTotals()
  /** @type {Map<string, { model: string, calls: number, tokens: number }>} */
  const unpricedModels = new Map()
  for (const r of rows) {
    // inputTokens 是未命中缓存的输入，命中那部分在 cached 里 —— 总输入要把两段加起来
    const fresh = Number(r.in) || 0
    const out = Number(r.out) || 0
    const cached = Number(r.cached) || 0
    const prompt = fresh + cached
    const tk = prompt + out
    const c = costOf(r)
    t.runs += 1
    t.promptTokens += prompt
    t.completionTokens += out
    t.cachedTokens += cached
    t.totalTokens += tk
    t.cost += c.cost
    t.freshCost += c.fresh
    t.cachedCost += c.cached
    t.outputCost += c.output
    if (c.peak) { t.peakCost += c.cost; t.peakTokens += tk } else t.offPeakCost += c.cost
    if (!String(r.model || '').trim()) t.assumedCalls += 1
    if (c.unpriced) {
      t.unpricedCalls += 1
      t.unpricedTokens += tk
      const key = r.model || '（未知模型）'
      const cur = unpricedModels.get(key) || { model: key, calls: 0, tokens: 0 }
      cur.calls += 1
      cur.tokens += tk
      unpricedModels.set(key, cur)
    }
  }
  t.cacheHitRate = t.promptTokens ? Math.min(1, t.cachedTokens / t.promptTokens) : 0
  t.peakRatio = t.totalTokens ? t.peakTokens / t.totalTokens : 0
  t.unpricedModels = [...unpricedModels.values()].sort((a, b) => b.tokens - a.tokens)
  return t
}

/** 按某个字段分组后各自汇总（按花费从大到小）。 @param {UsageRow[]} rows @param {'module' | 'chat' | 'model'} field @param {number} [limit] */
function groupBy(rows, field, limit = 0) {
  /** @type {Map<string, UsageRow[]>} */
  const map = new Map()
  for (const r of rows) {
    const key = String(r[field] || '（未知）')
    const list = map.get(key) || []
    list.push(r)
    map.set(key, list)
  }
  let out = [...map.entries()].map(([key, list]) => ({ key, ...totalsOf(list) }))
  out.sort((a, b) => b.cost - a.cost || b.totalTokens - a.totalTokens)
  if (limit > 0) out = out.slice(0, limit)
  return out
}

function prune() {
  if (!state) return
  const cut = dayKey(Date.now() - (KEEP_DAYS - 1) * DAY_MS)
  for (const k of Object.keys(state.days)) if (k < cut) delete state.days[k]
}

/** 立刻将当前用量状态原子 + durable 写入磁盘（不吞写盘错误）。 */
export function flushUsage() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (!state) return
  writeJson(file(), state, { durable: true })
}

function saveSoon() {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try { flushUsage() } catch (error) { console.warn('保存用量记录失败：', error instanceof Error ? error.message : String(error)) }
  }, SAVE_DELAY)
  saveTimer.unref?.()
}

/**
 * 启动时调一次：把已经存下来的用量读进内存。
 * @param {Record<string, unknown>} [override] 价格表覆盖（config.usage.pricing）
 * @param {string[]} [holidayList] 中国法定节假日（config.cost.offPeakHolidays）——整天算空闲价
 */
export function initUsage(override, holidayList) {
  const raw = readJson(file(), {})
  /** @type {Record<string, UsageRow[]>} */
  const days = {}
  const rawDays = raw && typeof raw.days === 'object' && raw.days ? /** @type {Record<string, unknown>} */ (raw.days) : {}
  // 老版本存的是「天 → 模块 → 累计 tokens」，读到就按调用次数摊成行，别丢数据
  for (const [day, v] of Object.entries(rawDays)) {
    if (Array.isArray(v)) { days[day] = v; continue }
    /** @type {UsageRow[]} */
    const rows = []
    const legacy = v && typeof v === 'object' ? /** @type {Record<string, { calls?: unknown, in?: unknown, out?: unknown, hit?: unknown }>} */ (v) : {}
    for (const [module, b] of Object.entries(legacy)) {
      const calls = Math.max(1, Number(b?.calls) || 1)
      rows.push({
        at: Date.parse(day + 'T00:00:01+08:00') || Date.now(),
        module,
        chat: '',
        model: '',
        provider: '',
        in: Math.round((Number(b?.in) || 0) / calls),
        out: Math.round((Number(b?.out) || 0) / calls),
        cached: Math.round((Number(b?.hit) || 0) / calls),
      })
    }
    if (rows.length) days[day] = rows
  }
  state = { days }
  const holidays = Array.isArray(holidayList) ? holidayList : []
  lastHolidays = holidays
  const pricingPatch = override && typeof override === 'object'
    ? { ...DEFAULT_PRICING, ...override, models: { ...DEFAULT_PRICING.models, ...(typeof override.models === 'object' && override.models ? /** @type {Record<string, import('./usage-pricing.js').PricingModelEntry>} */ (override.models) : null) } }
    : DEFAULT_PRICING
  setPricing(/** @type {import('./usage-pricing.js').PricingTable} */ (pricingPatch), holidays)
  lastPricing = override && typeof override === 'object' ? { ...DEFAULT_PRICING, ...override } : DEFAULT_PRICING
  return state
}

/**
 * 记一次模型调用。
 * @param {{module?:string, chat?:string, provider?:string, model?:string, usage?:{ inputTokens?: unknown, outputTokens?: unknown, cacheReadTokens?: unknown } | null, at?:number}} o
 */
export function recordUsage({ module = '其它', chat = '', provider = '', model = '', usage, at = Date.now() } = {}) {
  if (!state || !usage) return null
  const prompt = Number(usage.inputTokens) || 0
  const out = Number(usage.outputTokens) || 0
  if (!prompt && !out) return null
  const row = {
    at: Number(at) || Date.now(),
    module,
    chat: String(chat || ''),
    provider: String(provider || ''),
    model: String(model || ''),
    in: prompt,
    out,
    cached: Number(usage.cacheReadTokens) || 0,
  }
  const day = dayKey(row.at)
  ;(state.days[day] || (state.days[day] = [])).push(row)
  prune()
  saveSoon()
  return row
}

/** @param {number} startMs @param {number} endMs */
function rowsBetween(startMs, endMs) {
  /** @type {UsageRow[]} */
  const out = []
  for (const [day, rows] of Object.entries(state?.days || {})) {
    const dayStart = Date.parse(day + 'T00:00:00+08:00')
    if (!Number.isFinite(dayStart) || dayStart > endMs || dayStart + DAY_MS <= startMs) continue
    for (const r of rows) if (r.at >= startMs && r.at <= endMs) out.push(r)
  }
  return out
}

/**
 * 面板要的汇总：ranges 只给总量（今日 / 昨日 / 近 7 天 / 近 30 天），
 * current 给所选区间 + 模块 / 聊天 / 模型三个维度的明细。
 * @param {{now?:number, range?:'today'|'yesterday'|'7'|'30'|'all'}} [o]
 */
export function usageReport({ now = Date.now(), range = '7' } = {}) {
  const todayStart = Date.parse(dayKey(now) + 'T00:00:00+08:00')
  /** @param {ReturnType<typeof totalsOf>} t */
  const slim = (t) => ({
    runs: t.runs,
    promptTokens: t.promptTokens,
    completionTokens: t.completionTokens,
    cachedTokens: t.cachedTokens,
    totalTokens: t.totalTokens,
    cost: t.cost,
    cacheHitRate: t.cacheHitRate,
  })
  const pick = String(range || '7')
  const start = pick === 'today' ? todayStart
    : pick === 'yesterday' ? todayStart - DAY_MS
      : pick === '30' ? todayStart - 29 * DAY_MS
        : pick === 'all' ? 0
          : todayStart - 6 * DAY_MS
  const end = pick === 'yesterday' ? todayStart - 1 : now
  const rows = rowsBetween(start, end)
  return {
    currency: lastPricing.currency || '元',
    peak: Boolean(isPeak(now, { holidays: lastHolidays })),
    days: KEEP_DAYS,
    range: pick,
    ranges: {
      today: slim(totalsOf(rowsBetween(todayStart, now))),
      yesterday: slim(totalsOf(rowsBetween(todayStart - DAY_MS, todayStart - 1))),
      last7: slim(totalsOf(rowsBetween(todayStart - 6 * DAY_MS, now))),
      last30: slim(totalsOf(rowsBetween(todayStart - 29 * DAY_MS, now))),
    },
    current: {
      ...totalsOf(rows),
      byModule: groupBy(rows.map((r) => ({ ...r, module: moduleOf(r) })), 'module'),
      // 「按聊天」只列真正的群聊 / 私聊；后台会话（system:xxx）和没有 chat 的调用在「按模块」里看
      byChat: groupBy(rows.filter((r) => /^(group|private):/.test(String(r.chat || ''))), 'chat', 12),
      byModel: groupBy(rows, 'model'),
    },
  }
}
