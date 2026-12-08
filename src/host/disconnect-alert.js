// @ts-check
// QQ 网关断线多渠道告警：仅在启用且非试运行/调试模式下，对 connected -> disconnected|error 做防抖与冷却告警。

import { createHmac } from 'node:crypto'
import { assertPublicUrl } from '../core/net.js'

/** @typedef {Record<string, unknown>} DynRec */

/**
 * 将手填或平台配置的目标标识规范化为渠道 send 可识别的 chatId。
 * @param {'telegram' | 'qqbot'} platform
 * @param {unknown} raw
 * @returns {string}
 */
export function resolveAlertChatId(platform, raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (s.startsWith(`${platform}:private:`) || s.startsWith(`${platform}:group:`)) return s
  if (platform === 'telegram' && s.startsWith('-')) return `telegram:group:${s}`
  return `${platform}:private:${s}`
}

/**
 * 发送单个 HTTPS Webhook 断线告警（强制 HTTPS、SSRF 校验与可选 HMAC 签名）。
 * @param {string} url
 * @param {string} secret
 * @param {DynRec} payload
 * @param {typeof fetch} fetchImpl
 */
async function postWebhookAlert(url, secret, payload, fetchImpl) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:') throw new Error('Webhook 告警地址必须使用 https://')
  await assertPublicUrl(url)
  const body = JSON.stringify(payload)
  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/json' }
  if (secret) {
    const sig = createHmac('sha256', secret).update(body).digest('hex')
    headers['x-aurabot-signature'] = `sha256=${sig}`
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
  })
  if (!res.ok) throw new Error(`Webhook 返回 HTTP ${res.status}`)
}

/**
 * 创建 QQ 断线多渠道告警器（支持 Telegram / QQBot / HTTPS Webhook）。
 * @param {object} deps
 * @param {() => DynRec} deps.getConfig
 * @param {{ get?: (platform: string) => { ready?: () => boolean, send?: (chatId: string, segs: Array<Record<string, unknown>>) => Promise<unknown> } | null | undefined } | null | undefined} deps.channels
 * @param {{ warn?: (...a: unknown[]) => void, debug?: (...a: unknown[]) => void, info?: (...a: unknown[]) => void }} [deps.log]
 * @param {() => number} [deps.now]
 * @param {typeof fetch} [deps.fetchImpl]
 */
export function createDisconnectAlerts({
  getConfig,
  channels,
  log,
  now = Date.now,
  fetchImpl = fetch,
}) {
  let prevState = ''
  let wasConnected = false
  let disposed = false
  let lastSentAt = 0
  /** @type {ReturnType<typeof setTimeout> | null} */
  let pendingTimer = null

  function clearPending() {
    if (pendingTimer !== null) {
      clearTimeout(pendingTimer)
      pendingTimer = null
    }
  }

  /**
   * 实际分发一次断线告警。
   * @param {string} nextState
   * @param {string} detail
   */
  async function dispatchAlert(nextState, detail) {
    if (disposed || prevState === 'connected') return
    const root = getConfig?.() || {}
    const alerts = /** @type {DynRec | undefined} */ (root.alerts)
    const cfg = /** @type {DynRec | undefined} */ (alerts?.disconnect)
    if (!root.enabled || root.dryRun || root.debug || !cfg?.enabled) return

    const cooldownMin = Math.max(0, Number(cfg.cooldownMin ?? 30))
    const ts = now()
    if (lastSentAt > 0 && ts - lastSentAt < cooldownMin * 60_000) {
      log?.debug?.('QQ 断线告警处于冷却期内，已跳过重复发送')
      return
    }

    const platforms = /** @type {DynRec | undefined} */ (root.platforms)
    const qqCfg = /** @type {DynRec | undefined} */ (platforms?.qq)
    const botQQ = String(qqCfg?.botQQ || root.botQQ || '').trim()
    const tgCfg = /** @type {DynRec | undefined} */ (platforms?.telegram)
    const qbCfg = /** @type {DynRec | undefined} */ (platforms?.qqbot)
    const tgTarget = resolveAlertChatId('telegram', cfg.telegramChatId || tgCfg?.ownerQQ)
    const qbTarget = resolveAlertChatId('qqbot', cfg.qqbotTarget || qbCfg?.ownerQQ)
    const webhookUrl = String(cfg.webhookUrl || '').trim()
    const webhookSecret = String(cfg.webhookSecret || '').trim()

    if (!tgTarget && !qbTarget && !webhookUrl) return

    const lines = [
      `⚠️ QQ 网关连接断开（状态：${nextState}）`,
      botQQ ? `机器人账号：${botQQ}` : '',
      detail ? `详情：${detail}` : '',
      `时间：${new Date(ts).toISOString()}`,
    ].filter(Boolean)
    const text = lines.join('\n')

    /** @type {Array<Promise<unknown>>} */
    const deliveries = []
    if (tgTarget) {
      const ch = channels?.get?.('telegram')
      if (ch && typeof ch.send === 'function' && (typeof ch.ready !== 'function' || ch.ready())) {
        deliveries.push(
          ch.send(tgTarget, [{ type: 'text', data: { text } }]).catch((err) => {
            log?.warn?.('Telegram 断线告警发送失败：', err instanceof Error ? err.message : String(err))
            throw err
          }),
        )
      }
    }
    if (qbTarget) {
      const ch = channels?.get?.('qqbot')
      if (ch && typeof ch.send === 'function' && (typeof ch.ready !== 'function' || ch.ready())) {
        deliveries.push(
          ch.send(qbTarget, [{ type: 'text', data: { text } }]).catch((err) => {
            log?.warn?.('QQ 官方 Bot 断线告警发送失败：', err instanceof Error ? err.message : String(err))
            throw err
          }),
        )
      }
    }
    if (webhookUrl) {
      deliveries.push(
        postWebhookAlert(
          webhookUrl,
          webhookSecret,
          { event: 'qq.disconnect', platform: 'qq', state: nextState, detail, botQQ, timestamp: new Date(ts).toISOString() },
          fetchImpl,
        ).catch((err) => {
          log?.warn?.('Webhook 断线告警发送失败：', err instanceof Error ? err.message : String(err))
          throw err
        }),
      )
    }

    if (!deliveries.length) return
    lastSentAt = ts
    await Promise.allSettled(deliveries)
  }

  /**
   * 处理平台状态事件。
   * @param {{ platform?: unknown, state?: unknown, problem?: unknown, detail?: unknown } | null | undefined} ev
   */
  function handleStateEvent(ev) {
    if (disposed || !ev || ev.platform !== 'qq') return
    const nextState = String(ev.state || '').trim()
    if (!nextState) return

    if (nextState === 'connected') {
      prevState = 'connected'
      wasConnected = true
      clearPending()
      return
    }

    const fromConnected = prevState === 'connected' || wasConnected
    prevState = nextState
    if (!fromConnected) return
    if (nextState !== 'disconnected' && nextState !== 'error') return

    const root = getConfig?.() || {}
    const alerts = /** @type {DynRec | undefined} */ (root.alerts)
    const cfg = /** @type {DynRec | undefined} */ (alerts?.disconnect)
    if (!root.enabled || root.dryRun || root.debug || !cfg?.enabled) return

    const cooldownMin = Math.max(0, Number(cfg.cooldownMin ?? 30))
    if (lastSentAt > 0 && now() - lastSentAt < cooldownMin * 60_000) return

    const detail = String(ev.problem || ev.detail || '').trim()
    const debounceSec = Math.max(0, Number(cfg.debounceSec ?? 30))
    if (pendingTimer !== null) return

    if (debounceSec === 0) {
      wasConnected = false
      void dispatchAlert(nextState, detail)
      return
    }
    pendingTimer = setTimeout(() => {
      pendingTimer = null
      wasConnected = false
      void dispatchAlert(nextState, detail)
    }, debounceSec * 1000)
    pendingTimer.unref?.()
  }

  function dispose() {
    disposed = true
    clearPending()
  }

  return { handleStateEvent, dispose }
}
