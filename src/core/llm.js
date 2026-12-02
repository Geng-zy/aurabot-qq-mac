// 直接问一次宿主模型（不进会话）：给表情起备注、心情判断、记忆提炼等后台小任务用。

import { randomUUID } from 'node:crypto'
import { cleanText } from './text.js'
import { recordUsage, moduleLabel } from './usage.js'

/**
 * @typedef {{ provider: string, model: string }} ModelTarget
 * @typedef {{ efforts: string[], default?: string }} ReasoningCaps
 * @typedef {{ model?: { provider?: string, model?: string, vision?: string, visionModel?: { provider?: unknown, model?: unknown }, visionReasoningEffort?: string } } & Record<string, unknown>} LlmCfg
 * @typedef {{
 *   llm?: { resolveModelInfo?: (provider: string, model: string) => Promise<Record<string, unknown> | null>, stream?: (p: Record<string, unknown>) => AsyncIterable<Record<string, unknown>> },
 *   attachments?: { admitPromptContent?: (c: unknown[]) => Promise<unknown[]> },
 *   get: (k: string) => Record<string, unknown> | undefined,
 * }} DshLlmCtx
 */

/** @param {DshLlmCtx} dsh @param {LlmCfg} [cfg] @returns {ModelTarget | null} */
export function defaultModel(dsh, cfg) {
  if (cfg?.model?.provider && cfg?.model?.model) return { provider: cfg.model.provider, model: cfg.model.model }
  try {
    const svc = dsh.get('agentDefaultModel')
    const sel = svc && typeof svc.currentSelection === 'function' ? /** @type {{ provider?: string, model?: string } | null} */ (svc.currentSelection()) : null
    if (sel && sel.provider && sel.model) return { provider: sel.provider, model: sel.model }
  } catch {}
  return null
}

// ---------- 视觉能力 ----------
//
// 模型能不能看图写在 DSH 的模型元数据里（inputModalities，DSH 自己的图片入口也靠它判断）。
// 三态：true = 明确声明支持；false = 明确声明不支持；null = 宿主没说清楚（按现状照发，别乱降级）。
// 明确不支持时还硬塞图片块，整轮请求会被模型拒掉 —— 她就一个字都回不了。

const VISION_TTL = 10 * 60_000
/** @type {Map<string, { at: number, value: boolean | null }>} */
const visionCache = new Map() // `provider::model` → { at, value }

export function clearVisionCache () {
  visionCache.clear()
}

/** 这个模型能看图吗。null = 不知道。 @param {DshLlmCtx} dsh @param {string} provider @param {string} model */
export async function modelVision (dsh, provider, model) {
  const key = `${provider}::${model}`
  const hit = visionCache.get(key)
  if (hit && Date.now() - hit.at < VISION_TTL) return hit.value
  /** @type {boolean | null} */
  let value = null
  try {
    const llm = dsh.llm || /** @type {DshLlmCtx['llm']} */ (dsh.get('llm'))
    if (llm && typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model)
      const mods = info && info.inputModalities
      if (Array.isArray(mods)) value = mods.includes('image')
    }
  } catch {}
  visionCache.set(key, { at: Date.now(), value })
  return value
}

/**
 * 当前设置里的模型能看图吗。面板上「视觉能力」可以手动声明，覆盖元数据。null = 不知道。
 * target 传了就只看这个模型（表情起名可以单独挑模型，管理员对聊天模型的手动声明不该管到它）。
 * @param {DshLlmCtx} dsh @param {LlmCfg} [cfg] @param {Partial<ModelTarget>} [target]
 */
export async function canSeeImages (dsh, cfg, target) {
  if (!(target && target.provider && target.model)) {
    const v = cfg && cfg.model && cfg.model.vision
    if (v === 'on') return true
    if (v === 'off') return false
  }
  const t = target && target.provider && target.model ? /** @type {ModelTarget} */ (target) : defaultModel(dsh, cfg)
  if (!t) return null
  return modelVision(dsh, t.provider, t.model)
}

/** 独立指定的识图模型：{ provider, model } 两个都填了才算；null = 跟着聊天模型。 @param {LlmCfg} [cfg] */
export function visionModelOf (cfg) {
  const v = cfg && cfg.model && cfg.model.visionModel
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const provider = typeof v.provider === 'string' ? v.provider.trim() : ''
  const model = typeof v.model === 'string' ? v.model.trim() : ''
  return provider && model ? { provider, model } : null
}

/** 这次「看图」到底有没有模型可用：配了识图模型就一定算能看，否则看聊天模型自己行不行。 @param {DshLlmCtx} dsh @param {LlmCfg} [cfg] */
export async function canUnderstandImages (dsh, cfg) {
  if (visionModelOf(cfg)) return true
  return canSeeImages(dsh, cfg)
}

// ---------- 思考强度 ----------
//
// 不是所有模型都支持「思考强度」：DSH 里没有推理元数据的模型（本地 Ollama 的那几个、一些手写的
// provider）只要收到 reasoningEffort 就整轮报错 UNSUPPORTED_REASONING_EFFORT。所以传之前先问
// DSH 这个模型支持哪几档，不支持就干脆不传这个参数。

const REASONING_TTL = 10 * 60_000
/** @type {Map<string, { at: number, value: ReasoningCaps | null }>} */
const reasoningCache = new Map() // `provider::model` → { at, value }

export function clearReasoningCache () {
  reasoningCache.clear()
}

/** @param {string} provider @param {string} model @param {ReasoningCaps | null} value */
function cacheReasoning (provider, model, value) {
  reasoningCache.set(`${provider}::${model}`, { at: Date.now(), value })
}

/**
 * 这个模型支持哪些思考强度。
 * @param {DshLlmCtx} dsh @param {string} provider @param {string} model
 * @returns {Promise<ReasoningCaps|null>} 不支持（没有推理元数据）返回 null
 */
export async function modelReasoning (dsh, provider, model) {
  const key = `${provider}::${model}`
  const hit = reasoningCache.get(key)
  if (hit && Date.now() - hit.at < REASONING_TTL) return hit.value
  /** @type {ReasoningCaps | null} */
  let value = null
  try {
    const llm = dsh.llm || /** @type {DshLlmCtx['llm']} */ (dsh.get('llm'))
    if (llm && typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model)
      const r = info && typeof info.reasoning === 'object' && info.reasoning ? /** @type {Record<string, unknown>} */ (info.reasoning) : null
      if (r && Array.isArray(r.efforts) && r.efforts.length) {
        value = {
          efforts: r.efforts.map((/** @type {unknown} */ e) => String(e && typeof e === 'object' && 'id' in e && e.id ? e.id : e)).filter(Boolean),
          ...(r.defaultEffort ? { default: String(r.defaultEffort) } : {}),
        }
        if (!value.efforts.length) value = null
      }
    }
  } catch { 
    value = null // 查不到就当不支持：少传一个参数，总比整轮报错强
   }
  cacheReasoning(provider, model, value)
  return value
}

/** @type {Map<string, { at: number, value: number }>} */
const contextCache = new Map()
/**
 * 这个模型的上下文长度（tokens）。查不到返回 0。
 * DSH 自己按这个长度的 80% 自动压缩会话；心智核心要在那之前换新会话。
 * @param {DshLlmCtx} dsh @param {string} provider @param {string} model
 */
export async function modelContextWindow (dsh, provider, model) {
  const key = `${provider}::${model}`
  const hit = contextCache.get(key)
  if (hit && Date.now() - hit.at < REASONING_TTL) return hit.value
  let value = 0
  try {
    const llm = dsh.llm || /** @type {DshLlmCtx['llm']} */ (dsh.get('llm'))
    if (llm && typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model)
      const ctxInfo = info && typeof info.context === 'object' && info.context ? /** @type {Record<string, unknown>} */ (info.context) : null
      const n = Number(ctxInfo?.contextWindow)
      if (Number.isInteger(n) && n > 0) value = n
    }
  } catch { 
    value = 0
   }
  contextCache.set(key, { at: Date.now(), value })
  return value
}

/** 把想要的档位收敛成这个模型真正支持的；给 '' / 不支持时返回 undefined（= 不传）。 @param {DshLlmCtx} dsh @param {string} provider @param {string} model @param {unknown} want */
export async function pickReasoningEffort (dsh, provider, model, want) {
  const llm = dsh.llm || /** @type {DshLlmCtx['llm']} */ (dsh.get('llm'))
  const canProbe = Boolean(llm && typeof llm.resolveModelInfo === 'function')
  const r = await modelReasoning(dsh, provider, model)
  if (!r) {
    // 宿主根本没有查询接口时（老版本 DSH）维持老行为：照传，由下方的「被拒就重试」兜底。
    // 有接口且查到「不支持」，才真的不传。
    if (!canProbe) return String(want || '') || undefined
    return undefined
  }
  const w = String(want || '')
  if (w && r.efforts.includes(w)) return w
  return r.default && r.efforts.includes(r.default) ? r.default : undefined
}

/** @param {unknown} error */
const isUnsupportedEffort = (error) => {
  const err = error && typeof error === 'object' ? /** @type {Record<string, unknown>} */ (error) : null
  const msg = String((err && (err.message || err.code)) || '')
  return /UNSUPPORTED_REASONING_EFFORT|does not support reasoning effort|reasoning effort/i.test(msg)
}

/** @param {NonNullable<DshLlmCtx['llm']>} llm @param {Record<string, unknown>} params @param {(u: unknown) => void} [onUsage] */
async function runStream (llm, params, onUsage) {
  let out = ''
  /** @type {Record<string, number>} */
  const types = {}
  /** @type {unknown} */
  let usage = null
  try {
    if (!llm.stream) throw new Error('宿主没有 stream 方法')
    for await (const chunk of llm.stream(params)) {
      if (!chunk) continue
      const ctype = String(chunk.type || '')
      types[ctype] = (types[ctype] || 0) + 1
      // 有的适配器会分片上报用量：只留最后一次，保证「一次调用只记一行」，不会重复计费
      if (ctype === 'usage') usage = chunk.usage
      if (ctype === 'text-delta') out += String(chunk.text || '')
      if (ctype === 'finish' && chunk.reason && typeof chunk.reason === 'object' && /** @type {Record<string, unknown>} */ (chunk.reason).kind === 'error') {
        const reason = /** @type {Record<string, unknown>} */ (chunk.reason)
        const f = reason.failure && typeof reason.failure === 'object' ? /** @type {Record<string, unknown>} */ (reason.failure) : {}
        const err = Object.assign(new Error('模型报错：' + (f.message || f.code || '未知')), f.code ? { code: f.code } : null)
        throw err
      }
    }
  } finally {
    // 报错也已经计费了，所以在 finally 里记，且一次调用最多一行；记的是数字，不含聊天内容
    if (usage && onUsage) { try { onUsage(usage) } catch {} }
  }
  return out.trim()
}

/**
 * @param {DshLlmCtx} dsh 宿主 ctx
 * @param {{system?:string, text:string, images?:Array<{data:string, mediaType:string}>, maxTokens?:number, temperature?:number, reasoningEffort?:string, cfg?:LlmCfg, model?:Partial<ModelTarget>, signal?:AbortSignal, module?:string, onUsage?:(u:unknown)=>void, retryEmpty?:boolean}} o
 * @returns {Promise<string>}
 */
export async function askModel (dsh, o) {
  const llm = dsh.llm || /** @type {DshLlmCtx['llm']} */ (dsh.get('llm'))
  if (!llm || typeof llm.stream !== 'function') throw new Error('宿主没有 llm 服务')
  // o.model 指定了就用它（后台小任务可以单独挑便宜 / 能看图的模型）；
  // 没指定且带图时，优先交给面板选好的独立识图模型，并用独立的识图思考强度。
  const explicit = o.model && o.model.provider && o.model.model ? /** @type {ModelTarget} */ (o.model) : null
  const proxyVision = !explicit && Boolean(o.images && o.images.length) && visionModelOf(o.cfg)
  const t = explicit || proxyVision || defaultModel(dsh, o.cfg)
  if (!t) throw new Error('拿不到默认模型')
  /** @type {unknown[]} */
  let content = [{ type: 'text', text: cleanText(o.text) }]
  for (const img of o.images || []) content.push({ type: 'image', data: img.data, mediaType: img.mediaType, name: 'aurabot-image' })
  // 图片要先交给 DSH 的附件服务登记成附件块，模型适配层只认附件
  if (content.length > 1) {
    const att = dsh.attachments || /** @type {DshLlmCtx['attachments']} */ (dsh.get('attachments'))
    if (!att || typeof att.admitPromptContent !== 'function') throw new Error('宿主没有附件服务，看不了图')
    content = await att.admitPromptContent(content)
  }
  const messages = [{ role: 'user', id: randomUUID(), content, source: { kind: 'plugin', plugin: 'aurabot' } }]
  const base = {
    provider: t.provider,
    model: t.model,
    system: cleanText(o.system || ''),
    messages,
    maxTokens: o.maxTokens || 600,
    temperature: o.temperature ?? 0.3,
    ...(o.signal ? { signal: o.signal } : {}),
  }
  const wantEffort = o.reasoningEffort !== undefined
    ? o.reasoningEffort
    : (proxyVision ? (o.cfg?.model?.visionReasoningEffort || 'low') : 'low')
  let effort = await pickReasoningEffort(dsh, t.provider, t.model, wantEffort)
  let widened = false
  // 记用量：模块名由调用方给（模块 API 会自动带上自己的 id），没给就算后台任务
  // 调用方想知道这次实际花了多少（心智核心的每日后台预算按真实用量记）也传给它
  /** @param {unknown} usage */
  const onUsage = (usage) => {
    recordUsage({ module: moduleLabel(o.module || 'background'), model: t.model, usage: /** @type {Record<string, unknown>} */ (usage) })
    if (typeof o.onUsage === 'function') { try { o.onUsage(usage) } catch {} }
  }
  for (let attempt = 0; ; attempt++) {
    try {
      o.signal?.throwIfAborted()
      const out = await runStream(llm, effort ? { ...base, reasoningEffort: effort } : base, onUsage)
      // 推理模型可能把输出预算全花在思考上，一个字没写：放宽预算再试一次
      if (out || widened || o.retryEmpty === false) return out
      widened = true
      base.maxTokens = Math.max(base.maxTokens, Math.min(4000, base.maxTokens * 3))
    } catch (error) {
      // 能力探测没查到 / 模型临时不认：去掉思考强度再来一次
      if (attempt === 0 && effort && isUnsupportedEffort(error)) {
        cacheReasoning(t.provider, t.model, null)
        effort = undefined
        continue
      }
      throw error
    }
  }
}
