// 通用多 Key 轮询与冷却池：支持轮询调度、连续失败指数冷却退避、健康状态查询与密钥脱敏。

import { redact } from '../core/redact.js'

const DEFAULT_COOLDOWN_MS = 60_000
const MAX_COOLDOWN_MS = 15 * 60_000
const DEFAULT_FAIL_THRESHOLD = 2

/**
 * 解析逗号 / 换行分隔或数组形式的多 Key 输入，自动去空并去重。
 * @param {unknown} raw
 * @returns {string[]}
 */
export function parseKeyList(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\r\n,;]+/)
  /** @type {string[]} */
  const out = []
  const seen = new Set()
  for (const item of arr) {
    const k = String(item ?? '').trim()
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(k)
  }
  return out
}

/**
 * 对密钥做稳定不可逆掩码，仅用于状态面板与日志，绝不输出全文。
 * @param {unknown} key
 * @returns {string}
 */
export function maskKey(key) {
  const s = String(key || '').trim()
  if (!s) return ''
  if (s.length <= 6) return s[0] + '***'
  if (s.length <= 10) return `${s.slice(0, 2)}***`
  return `${s.slice(0, 4)}***${s.slice(-4)}`
}

/**
 * @typedef {{ key: string, mask: string, failures: number, cooldownUntil: number, lastError: string }} KeySlotState
 * @param {{ keys: unknown, cooldownMs?: number, maxCooldownMs?: number, failThreshold?: number, now?: () => number }} opts
 */
export function createKeyPool({ keys, cooldownMs = DEFAULT_COOLDOWN_MS, maxCooldownMs = MAX_COOLDOWN_MS, failThreshold = DEFAULT_FAIL_THRESHOLD, now = () => Date.now() }) {
  const list = parseKeyList(keys)
  /** @type {KeySlotState[]} */
  const slots = list.map((key) => ({
    key,
    mask: maskKey(key),
    failures: 0,
    cooldownUntil: 0,
    lastError: '',
  }))
  let cursor = 0

  /** 按轮询优先选健康 Key；若全部处于冷却则挑最早到期的一个兜底。 */
  function nextKey() {
    if (!slots.length) return ''
    const t = now()
    for (let i = 0; i < slots.length; i++) {
      const idx = (cursor + i) % slots.length
      if (slots[idx].cooldownUntil <= t) {
        cursor = (idx + 1) % slots.length
        return slots[idx].key
      }
    }
    let bestIdx = 0
    for (let i = 1; i < slots.length; i++) {
      if (slots[i].cooldownUntil < slots[bestIdx].cooldownUntil) bestIdx = i
    }
    cursor = (bestIdx + 1) % slots.length
    return slots[bestIdx].key
  }

  /** @param {string} key */
  function markSuccess(key) {
    const slot = slots.find((s) => s.key === key)
    if (!slot) return
    slot.failures = 0
    slot.cooldownUntil = 0
    slot.lastError = ''
  }

  /** @param {string} key @param {unknown} [error] */
  function markFailure(key, error) {
    const slot = slots.find((s) => s.key === key)
    if (!slot) return
    slot.failures += 1
    slot.lastError = error ? redact(String(error instanceof Error ? error.message : error)).slice(0, 120) : ''
    if (slot.failures >= Math.max(1, failThreshold)) {
      const exp = slot.failures - Math.max(1, failThreshold)
      const wait = Math.min(maxCooldownMs, cooldownMs * (2 ** Math.min(exp, 6)))
      slot.cooldownUntil = now() + wait
    }
  }

  function status() {
    const t = now()
    const items = slots.map((s) => {
      const coolingRemainingMs = Math.max(0, s.cooldownUntil - t)
      return {
        mask: s.mask,
        failures: s.failures,
        cooling: coolingRemainingMs > 0,
        cooldownRemainingMs: coolingRemainingMs,
        lastError: s.lastError,
      }
    })
    const cooling = items.filter((i) => i.cooling).length
    return { total: items.length, available: items.length - cooling, cooling, items }
  }

  return { nextKey, markSuccess, markFailure, status, size: () => slots.length }
}

/**
 * 带自动 Key 切换的执行包装：首个可用 Key 遇到可重试错误（鉴权/限流/额度/5xx）时顺移下一个健康 Key。
 * @template T
 * @param {ReturnType<typeof createKeyPool>} pool
 * @param {(key: string, attempt: number) => Promise<T>} fn
 * @param {{ maxAttempts?: number, isRetryable?: (error: unknown) => boolean }} [opts]
 * @returns {Promise<T>}
 */
export async function withPooledKey(pool, fn, { maxAttempts, isRetryable } = {}) {
  const total = pool.size()
  if (!total) throw new Error('未配置任何可用 API Key')
  const attempts = Math.max(1, Math.min(total, maxAttempts ?? total))
  const seen = new Set()
  /** @type {unknown} */
  let lastError
  for (let i = 0; i < attempts; i++) {
    let key = pool.nextKey()
    if (seen.has(key) && seen.size < total) {
      for (let j = 0; j < total; j++) {
        const cand = pool.nextKey()
        if (!seen.has(cand)) { key = cand; break }
      }
    }
    seen.add(key)
    try {
      const res = await fn(key, i)
      pool.markSuccess(key)
      return res
    } catch (error) {
      pool.markFailure(key, error)
      lastError = error
      const rec = error && typeof error === 'object' ? /** @type {{ retryable?: unknown, status?: unknown }} */ (error) : null
      const retry = isRetryable
        ? isRetryable(error)
        : Boolean(rec?.retryable || [401, 402, 403, 429, 500, 502, 503].includes(Number(rec?.status)))
      if (!retry) throw error
    }
  }
  throw lastError
}
