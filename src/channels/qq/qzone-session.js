// @ts-check
// QZone 会话凭据缓存与实例级串行限速 HTTP 传输（消除模块全局并发尾链状态）。

import { setTimeout as sleep } from 'node:timers/promises'
import {
  bknFromJar,
  checkResponse,
  cookieHeader,
  cookieJar,
  isAuthFailure,
  normalizeUin,
} from './qzone-parse.js'

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
const DEFAULT_TIMEOUT_MS = 20_000
const CREDENTIAL_TTL_MS = 5 * 60_000
const DEFAULT_MIN_INTERVAL_MS = 1_500
const DEFAULT_POST_WAIT_MS = 350

/**
 * @typedef {{ warn?: (...args: unknown[]) => void }} QzoneLogger
 * @typedef {{ call: (action: string, params?: Record<string, unknown>, options?: Record<string, unknown>) => Promise<Record<string, unknown>> }} OneBotCaller
 * @typedef {(ms: number) => Promise<void>} SleepFn
 * @typedef {(input: string | URL | Request, init?: RequestInit) => Promise<Response>} FetchFn
 * @typedef {{ at: number, jar: Record<string, string>, uin: string, cookie: string, bkn: string }} QzoneCredential
 * @typedef {{ schedule: <T>(task: () => Promise<T>) => Promise<T> }} QzoneRateLimiter
 * @typedef {ReturnType<typeof createQzoneSession>} QzoneSession
 */

/**
 * 创建可共享或独占的串行请求节流器：保证连续请求间留出间隔且不并发。
 * @param {object} [options]
 * @param {number} [options.minIntervalMs]
 * @param {number} [options.postWaitMs]
 * @param {SleepFn} [options.sleepImpl]
 * @param {() => number} [options.nowImpl]
 * @returns {QzoneRateLimiter}
 */
export function createQzoneRateLimiter({
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  postWaitMs = DEFAULT_POST_WAIT_MS,
  sleepImpl = sleep,
  nowImpl = () => Date.now(),
} = {}) {
  let lastNetworkAt = 0
  /** @type {Promise<void>} */
  let tail = Promise.resolve()

  return {
    /**
     * @template T
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    schedule(task) {
      const queued = tail.then(async () => {
        const wait = minIntervalMs - (nowImpl() - lastNetworkAt)
        if (wait > 0) await sleepImpl(wait)
        lastNetworkAt = nowImpl()
        try {
          return await task()
        } finally {
          if (postWaitMs > 0) await sleepImpl(postWaitMs)
        }
      })
      tail = queued.then(() => {}, () => {})
      return queued
    },
  }
}

/**
 * 创建 QZone 会话传输层：管理 5 分钟凭据缓存、鉴权失效清缓存与节流 HTTP 请求。
 * @param {object} options
 * @param {OneBotCaller} options.onebot
 * @param {QzoneLogger} [options.log]
 * @param {FetchFn} [options.fetchImpl]
 * @param {SleepFn} [options.sleepImpl]
 * @param {number} [options.minIntervalMs]
 * @param {number} [options.postWaitMs]
 * @param {number} [options.timeoutMs]
 * @param {QzoneRateLimiter} [options.limiter]
 */
export function createQzoneSession({
  onebot,
  log = console,
  fetchImpl = (input, init) => globalThis.fetch(input, init),
  sleepImpl = sleep,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  postWaitMs = minIntervalMs === 0 ? 0 : DEFAULT_POST_WAIT_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  limiter,
}) {
  /** @type {QzoneCredential | null} */
  let cache = null
  const rateLimiter = limiter || createQzoneRateLimiter({ minIntervalMs, postWaitMs, sleepImpl })

  function invalidate() {
    cache = null
  }

  /**
   * 校验 CGI 响应并在鉴权失效时主动清理凭据缓存。
   * @param {Record<string, unknown>} data
   * @param {string} what
   */
  function assertResponse(data, what) {
    if (isAuthFailure(data)) invalidate()
    checkResponse(data, what)
  }

  /**
   * 获取或复用 QZone Cookie / bkn 凭据（TTL 5 分钟）。
   * @returns {Promise<QzoneCredential>}
   */
  async function credential() {
    if (cache && Date.now() - cache.at < CREDENTIAL_TTL_MS) return cache
    /** @type {Record<string, unknown>} */
    let data
    try {
      data = await onebot.call('get_credentials', { domain: 'qzone.qq.com' }, { timeoutMs: 15_000 })
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      log?.warn?.('QZone 取凭据失败，尝试 get_cookies/get_csrf_token：', error.message)
      const cookieResult = await onebot.call('get_cookies', { domain: 'qzone.qq.com' }, { timeoutMs: 15_000 })
      const tokenResult = await onebot.call('get_csrf_token', {}, { timeoutMs: 15_000 })
      data = {
        cookies: cookieResult?.cookies ?? cookieResult,
        token: tokenResult?.token ?? tokenResult?.csrf_token ?? tokenResult,
      }
    }
    const jar = cookieJar(data?.cookies)
    const uin = normalizeUin(jar.uin || data?.uin)
    if (!uin) throw new Error('QZone 凭据缺少 uin')
    if (!jar.p_skey && !jar.skey) throw new Error('QZone 凭据缺少 p_skey/skey')
    cache = {
      at: Date.now(),
      jar,
      uin,
      cookie: cookieHeader(jar),
      bkn: bknFromJar(jar),
    }
    return cache
  }

  /**
   * 带凭据与实例节流发送 QZone HTTP 请求，返回响应文本。
   * @param {string} url
   * @param {{ method?: string, body?: string, referer?: string, headers?: Record<string, string> }} [options]
   * @returns {Promise<string>}
   */
  async function requestText(url, { method = 'GET', body, referer, headers = {} } = {}) {
    const cred = await credential()
    return rateLimiter.schedule(async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetchImpl(url, {
          method,
          headers: {
            Cookie: cred.cookie,
            'User-Agent': USER_AGENT,
            ...(referer ? { Referer: referer } : {}),
            ...headers,
          },
          body,
          signal: controller.signal,
        })
        const text = await response.text()
        if (response.status === 401 || response.status === 403) invalidate()
        if (!response.ok) throw new Error(`QZone HTTP ${response.status}: ${text.slice(0, 200)}`)
        return text
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw new Error('QZone 请求超时')
        throw err
      } finally {
        clearTimeout(timer)
      }
    })
  }

  return { credential, invalidate, requestText, assertResponse, sleep: sleepImpl }
}
