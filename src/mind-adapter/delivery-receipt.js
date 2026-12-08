// @ts-check
// 主动联系与约定提醒的投递回执分类（delivered / silent / not-sent / unknown）及带 fsync 的原子待发标记。

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * @typedef {'delivered' | 'silent' | 'not-sent' | 'unknown'} DeliveryReceiptStatus
 * @typedef {{ status: DeliveryReceiptStatus, tokens: number, delivered: boolean }} ClassifiedReceipt
 */

const STATUSES = new Set(['delivered', 'silent', 'not-sent', 'unknown'])

/**
 * 将底层发送/会话回执统一归类为四种可观测结果。
 * @param {unknown} receipt
 * @returns {ClassifiedReceipt}
 */
export function classifyDeliveryReceipt(receipt) {
  if (receipt === true) return { status: 'delivered', tokens: 0, delivered: true }
  if (receipt === false) return { status: 'not-sent', tokens: 0, delivered: false }
  if (!receipt || typeof receipt !== 'object') return { status: 'unknown', tokens: 0, delivered: false }
  const obj = /** @type {Record<string, unknown>} */ (receipt)
  const tokens = Math.max(0, Number(obj.tokens) || 0)
  const rawStatus = typeof obj.status === 'string' ? obj.status : ''
  if (STATUSES.has(rawStatus)) {
    const status = /** @type {DeliveryReceiptStatus} */ (rawStatus)
    return { status, tokens, delivered: status === 'delivered' }
  }
  if (obj.delivered === true) return { status: 'delivered', tokens, delivered: true }
  if (obj.silent === true || obj.reason === 'silent') return { status: 'silent', tokens, delivered: false }
  if (obj.uncertain === true || Number(obj.unconfirmed) > 0 || Number(obj.queued) > 0) return { status: 'unknown', tokens, delivered: false }
  if (obj.notSent === true || obj.blocked === true || Number(obj.simulated) > 0 || (Number(obj.failed) > 0 && Number(obj.unconfirmed) === 0)) {
    return { status: 'not-sent', tokens, delivered: false }
  }
  if (obj.delivered === false && tokens > 0) return { status: 'silent', tokens, delivered: false }
  return { status: 'unknown', tokens, delivered: false }
}

/**
 * 用 temp + fsync + rename 写入原子 pending 标记，防止断电或崩溃导致重启后重复发送。
 * @param {string} markerPath
 * @param {Record<string, unknown>} payload
 */
export function writeAtomicPendingMarker(markerPath, payload) {
  if (!markerPath) return
  const dir = dirname(markerPath)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`)
  const content = Buffer.from(JSON.stringify(payload), 'utf8')
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeSync(fd, content, 0, content.length)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, markerPath)
  try {
    const dfd = openSync(dir, 'r')
    try { fsyncSync(dfd) } finally { closeSync(dfd) }
  } catch {}
}

/**
 * @param {string} markerPath
 * @returns {Record<string, unknown> | null}
 */
export function readAtomicPendingMarker(markerPath) {
  if (!markerPath || !existsSync(markerPath)) return null
  try {
    const parsed = JSON.parse(readFileSync(markerPath, 'utf8'))
    return parsed && typeof parsed === 'object' ? /** @type {Record<string, unknown>} */ (parsed) : null
  } catch {
    return null
  }
}

/** @param {string} markerPath */
export function clearAtomicPendingMarker(markerPath) {
  if (!markerPath) return
  try { unlinkSync(markerPath) } catch {}
}
