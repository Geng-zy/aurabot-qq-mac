// Fish Audio HTTP TTS 合成与钱包余额查询（接入多 Key 轮询冷却池，零运行时依赖）。
// 官方接口：POST https://api.fish.audio/v1/tts （model 头 + Bearer 鉴权 + reference_id 音色参数）
// 余额查询：GET  https://api.fish.audio/wallet/{user_id}/api-credit

import { createKeyPool, parseKeyList, withPooledKey } from './key-pool.js'
import { assertPublicUrl } from '../core/net.js'

export const FISH_DEFAULT_URL = 'https://api.fish.audio'
export const FISH_MODELS = ['s2.1-pro', 's2.1-pro-free', 's2-pro', 'drama-3', 'speech-1.6', 'speech-1.5']

/** 按配置内容签名复用的全局 Key 池，使连续失败的冷却状态在多次合成之间生效。 @type {Map<string, ReturnType<typeof createKeyPool>>} */
const poolRegistry = new Map()

/** @param {unknown} rawKeys @returns {ReturnType<typeof createKeyPool>} */
function getFishPool(rawKeys) {
  const keys = parseKeyList(rawKeys)
  const signature = keys.join('\n')
  let pool = poolRegistry.get(signature)
  if (!pool) {
    if (poolRegistry.size > 32) poolRegistry.clear()
    pool = createKeyPool({ keys })
    poolRegistry.set(signature, pool)
  }
  return pool
}

/** @param {FishConfig} [c] */
function combinedFishKeys(c = {}) {
  return [...parseKeyList(c.keys), ...parseKeyList(c.apiKey)]
}

/** @param {unknown} e */
const errMsg = (e) => (e instanceof Error ? e.message : String(e))

/**
 * @typedef {{
 *   url?: string,
 *   apiKey?: string,
 *   keys?: string | string[],
 *   userId?: string,
 *   referenceId?: string,
 *   model?: string,
 *   format?: 'mp3' | 'wav' | 'opus' | string,
 *   sampleRate?: number,
 *   timeoutMs?: number,
 * }} FishConfig
 * @param {string} text
 * @param {FishConfig} c
 * @param {{ saveAudio: (buf: Buffer, rate: number) => string, fetchImpl?: typeof fetch, checkPublicUrl?: (url: string) => Promise<void> }} deps
 * @returns {Promise<string>}
 */
export async function fishSynth(text, c, deps) {
  const base = String(c.url || FISH_DEFAULT_URL).trim().replace(/\/+$/, '')
  const checkPublic = deps.checkPublicUrl || assertPublicUrl
  await checkPublic(base)

  const pool = getFishPool(combinedFishKeys(c))
  if (!pool.size()) throw new Error('Fish Audio 未配置 API Key')

  const model = String(c.model || 's2.1-pro').trim()
  const referenceId = String(c.referenceId || '').trim()
  const format = ['mp3', 'wav', 'opus'].includes(String(c.format)) ? String(c.format) : 'mp3'
  const rate = Number(c.sampleRate) || 24000
  const timeoutMs = Math.max(3000, Math.min(180_000, Number(c.timeoutMs) || 45_000))
  const fetchImpl = deps.fetchImpl || globalThis.fetch

  /** @type {Record<string, unknown>} */
  const bodyObj = { text, format }
  if (referenceId) bodyObj.reference_id = referenceId
  const bodyJson = JSON.stringify(bodyObj)

  const audioBuf = await withPooledKey(pool, async (key) => {
    let r
    try {
      r = await fetchImpl(`${base}/v1/tts`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          model,
        },
        body: bodyJson,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error',
      })
    } catch (error) {
      throw Object.assign(new Error(`Fish Audio 连不上：${errMsg(error)}`), { status: 503, retryable: true })
    }
    if (!r.ok) {
      const detail = (await r.text().catch(() => '')).slice(0, 160)
      const hint = r.status === 401 ? '：Key 无效' : r.status === 402 ? '：额度不足' : r.status === 429 ? '：请求过快' : ''
      throw Object.assign(new Error(`Fish Audio HTTP ${r.status}${hint}${detail ? '：' + detail : ''}`), {
        status: r.status,
        retryable: [401, 402, 403, 429, 500, 502, 503].includes(r.status),
      })
    }
    const ctype = String(r.headers.get('content-type') || '').toLowerCase()
    if (/text\/html|text\/plain|application\/json/i.test(ctype)) {
      const detail = (await r.text().catch(() => '')).slice(0, 160)
      throw new Error(`Fish Audio 未返回音频（${ctype}）：${detail}`)
    }
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length < 400) throw new Error(`Fish Audio 返回音频过短：${buf.length} 字节`)
    return buf
  })

  return deps.saveAudio(audioBuf, rate)
}

/**
 * 查询 Fish Audio 账户 API 额度与当前多 Key 池健康状态。
 * @param {FishConfig} [c]
 * @param {{ fetchImpl?: typeof fetch, checkPublicUrl?: (url: string) => Promise<void> }} [opts]
 */
export async function fishBalance(c = {}, opts = {}) {
  const keys = combinedFishKeys(c)
  const pool = getFishPool(keys)
  const poolStatus = pool.status()
  if (!keys.length) return { ok: false, hasKey: false, credit: null, poolStatus, note: '未填写 Fish Audio API Key' }

  const base = String(c.url || FISH_DEFAULT_URL).trim().replace(/\/+$/, '')
  const userId = encodeURIComponent(String(c.userId || 'self').trim() || 'self')
  const checkPublic = opts.checkPublicUrl || assertPublicUrl
  const fetchImpl = opts.fetchImpl || globalThis.fetch
  try {
    await checkPublic(base)
    const credit = await withPooledKey(pool, async (key) => {
      let r
      try {
        r = await fetchImpl(`${base}/wallet/${userId}/api-credit`, {
          method: 'GET',
          headers: { authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(12_000),
          redirect: 'error',
        })
      } catch (error) {
        throw Object.assign(new Error(`连不上余额接口：${errMsg(error)}`), { status: 503, retryable: true })
      }
      if (!r.ok) {
        throw Object.assign(new Error(`查询额度失败（HTTP ${r.status}）`), {
          status: r.status,
          retryable: [401, 402, 403, 429, 500, 502, 503].includes(r.status),
        })
      }
      const data = /** @type {Record<string, unknown>} */ (await r.json().catch(() => ({})))
      return data.credit ?? data.balance ?? null
    })
    return { ok: true, hasKey: true, credit, poolStatus: pool.status(), note: '' }
  } catch (error) {
    return { ok: false, hasKey: true, credit: null, poolStatus: pool.status(), note: errMsg(error) }
  }
}
