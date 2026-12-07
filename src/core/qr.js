// 统一二维码扫码会话基础设施：创建、状态轮询（并发去重）、超时过期、自动清理与防泄漏。
// 零运行时外部依赖，供 B 站及后续多平台扫码接入统一复用。

import { randomUUID } from 'node:crypto'
import { encodeQrSvgDataUrl } from './qr-svg.js'

const DEFAULT_TTL_MS = 180_000
const DEFAULT_POLL_MS = 2000
const DEFAULT_MAX_SESSIONS = 32

/** @param {unknown} error */
const errMsg = (error) => (error instanceof Error ? error.message : String(error))

/**
 * @typedef {'pending' | 'scanned' | 'confirmed' | 'expired' | 'cancelled' | 'error'} QrSessionStatus
 * @typedef {{ status: QrSessionStatus, message?: string, credential?: unknown, meta?: Record<string, unknown> }} QrPollResult
 * @typedef {{
 *   id: string,
 *   provider: string,
 *   url: string,
 *   qrDataUrl: string,
 *   status: QrSessionStatus,
 *   message: string,
 *   meta: Record<string, unknown>,
 *   createdAt: number,
 *   expiresAt: number,
 *   pollCount: number,
 *   hasCredential?: boolean,
 *   credential?: unknown,
 * }} QrSessionSnapshot
 * @typedef {QrSessionSnapshot & {
 *   pollFn?: (ctx: { id: string, session: QrSessionSnapshot }) => Promise<QrPollResult>,
 *   onConfirmed?: (res: QrPollResult & { session: QrSessionSnapshot }) => unknown,
 *   timer?: ReturnType<typeof setInterval> | null,
 *   inFlight?: Promise<QrSessionSnapshot> | null,
 *   confirmedNotified?: boolean,
 * }} QrSessionInternal
 * @param {{ ttlMs?: number, pollIntervalMs?: number, maxSessions?: number, now?: () => number }} [opts]
 */
export function createQrSessionManager({
  ttlMs = DEFAULT_TTL_MS,
  pollIntervalMs = DEFAULT_POLL_MS,
  maxSessions = DEFAULT_MAX_SESSIONS,
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, QrSessionInternal>} */
  const sessions = new Map()
  let disposed = false

  /** @param {QrSessionInternal} s @returns {QrSessionSnapshot} */
  function snapshotOf(s) {
    return {
      id: s.id,
      provider: s.provider,
      url: s.url,
      qrDataUrl: s.qrDataUrl,
      status: s.status,
      message: s.message,
      meta: { ...s.meta },
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      pollCount: s.pollCount,
      ...(s.hasCredential || s.credential !== undefined ? { hasCredential: true } : {}),
      ...(s.credential !== undefined ? { credential: s.credential } : {}),
    }
  }

  /** @param {QrSessionInternal} s */
  function stopTimer(s) {
    if (s.timer) {
      clearInterval(s.timer)
      s.timer = null
    }
  }

  function pruneExpired() {
    const t = now()
    for (const s of sessions.values()) {
      if (['pending', 'scanned'].includes(s.status) && t >= s.expiresAt) {
        s.status = 'expired'
        s.message = s.message || '二维码已过期，请重新获取'
        stopTimer(s)
      }
    }
  }

  /**
   * 创建一个二维码会话（自动淘汰过期的或最早超出上限的会话）。
   * @param {{
   *   id?: string,
   *   provider: string,
   *   url: string,
   *   qrDataUrl?: string,
   *   meta?: Record<string, unknown>,
   *   ttlMs?: number,
   *   autoPoll?: boolean,
   *   pollFn?: QrSessionInternal['pollFn'],
   *   onConfirmed?: QrSessionInternal['onConfirmed'],
   * }} input
   * @returns {QrSessionSnapshot}
   */
  function create(input) {
    if (disposed) throw new Error('QR 会话管理器已关闭')
    pruneExpired()
    while (sessions.size >= Math.max(1, maxSessions)) {
      const oldestKey = sessions.keys().next().value
      if (!oldestKey) break
      const old = sessions.get(oldestKey)
      if (old) stopTimer(old)
      sessions.delete(oldestKey)
    }

    const createdAt = now()
    const lifespan = Math.max(2000, Number(input.ttlMs) || ttlMs)
    const id = String(input.id || randomUUID()).trim()
    if (!id) throw new Error('无效的扫码会话 id')
    if (sessions.has(id)) throw new Error(`扫码会话 ${id} 已存在`)
    const url = String(input.url || '')
    const qrDataUrl = String(input.qrDataUrl || '') || encodeQrSvgDataUrl(url)
    /** @type {QrSessionInternal} */
    const s = {
      id,
      provider: String(input.provider || 'unknown'),
      url,
      qrDataUrl,
      status: 'pending',
      message: '等待扫码',
      meta: input.meta && typeof input.meta === 'object' ? { ...input.meta } : {},
      createdAt,
      expiresAt: createdAt + lifespan,
      pollCount: 0,
      pollFn: input.pollFn,
      onConfirmed: input.onConfirmed,
      timer: null,
      inFlight: null,
      confirmedNotified: false,
    }
    sessions.set(s.id, s)

    if (input.autoPoll && typeof s.pollFn === 'function') {
      const interval = Math.max(500, pollIntervalMs)
      s.timer = setInterval(() => { void poll(s.id) }, interval)
      s.timer.unref?.()
    }
    return snapshotOf(s)
  }

  /**
   * 轮询单个会话状态；自动去重并发请求并在确认/过期/错误时停表。
   * @param {string} id
   * @returns {Promise<QrSessionSnapshot>}
   */
  async function poll(id) {
    const s = sessions.get(String(id || ''))
    if (!s) throw new Error('二维码会话不存在或已清理')
    pruneExpired()
    if (!['pending', 'scanned'].includes(s.status)) return snapshotOf(s)
    if (s.inFlight) return s.inFlight
    const pollFn = s.pollFn
    if (typeof pollFn !== 'function') return snapshotOf(s)

    const job = (async () => {
      s.pollCount += 1
      try {
        const res = await pollFn({ id: s.id, session: snapshotOf(s) })
        if (disposed || !sessions.has(s.id) || !['pending', 'scanned'].includes(s.status)) return snapshotOf(s)
        if (now() >= s.expiresAt) {
          s.status = 'expired'
          s.message = '二维码已过期，请重新获取'
          stopTimer(s)
          return snapshotOf(s)
        }
        const nextStatus = res?.status || 'pending'
        s.status = nextStatus
        if (res?.message) s.message = String(res.message)
        if (res?.meta && typeof res.meta === 'object') s.meta = { ...s.meta, ...res.meta }
        if (res?.credential !== undefined) {
          s.credential = res.credential
          s.hasCredential = true
        }
        if (nextStatus === 'confirmed') {
          stopTimer(s)
          if (!s.confirmedNotified) {
            s.confirmedNotified = true
            await Promise.resolve(s.onConfirmed?.({ ...res, status: 'confirmed', session: snapshotOf(s) })).catch(() => {})
          }
          s.credential = undefined
        } else if (['expired', 'cancelled', 'error'].includes(nextStatus)) {
          stopTimer(s)
          s.credential = undefined
        }
      } catch (error) {
        s.status = 'error'
        s.message = errMsg(error)
        stopTimer(s)
      } finally {
        s.inFlight = null
      }
      return snapshotOf(s)
    })()

    s.inFlight = job
    return job
  }

  /** @param {string} id @returns {QrSessionSnapshot | null} */
  function get(id) {
    pruneExpired()
    const s = sessions.get(String(id || ''))
    return s ? snapshotOf(s) : null
  }

  /** @param {string} id @returns {QrSessionSnapshot | null} */
  function cancel(id) {
    const s = sessions.get(String(id || ''))
    if (!s) return null
    stopTimer(s)
    if (['pending', 'scanned'].includes(s.status)) {
      s.status = 'cancelled'
      s.message = '已取消扫码'
    }
    return snapshotOf(s)
  }

  /** @returns {QrSessionSnapshot[]} */
  function list() {
    pruneExpired()
    return [...sessions.values()].map(snapshotOf)
  }

  function dispose() {
    disposed = true
    for (const s of sessions.values()) {
      s.status = 'cancelled'
      s.credential = undefined
      stopTimer(s)
    }
    sessions.clear()
  }

  return { create, poll, get, cancel, list, dispose }
}
