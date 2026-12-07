// 零依赖 Node 24 原生 WebSocket 长连接引擎：支持动态地址/鉴权头、心跳保活、指数退避重连、并发防重与错误脱敏。

import { redact } from '../../core/redact.js'

/** @param {unknown} error */
const errMsg = (error) => redact(error instanceof Error ? error.message : String(error))

/**
 * @typedef {{
 *   readyState: number,
 *   send: (data: string | Uint8Array) => void,
 *   close: (code?: number, reason?: string) => void,
 *   addEventListener?: (type: string, listener: (ev: Record<string, unknown>) => void) => void,
 *   onopen?: ((ev: unknown) => void) | null,
 *   onmessage?: ((ev: { data?: unknown }) => void) | null,
 *   onclose?: ((ev: { code?: number, reason?: string }) => void) | null,
 *   onerror?: ((ev: { message?: unknown, error?: unknown }) => void) | null,
 * }} WsLike
 * @typedef {{
 *   url: string | (() => string | Promise<string>),
 *   headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>),
 *   protocols?: string | string[],
 *   heartbeatIntervalMs?: number,
 *   handshakeTimeoutMs?: number,
 *   livenessTimeoutMs?: number,
 *   sleepJumpMs?: number,
 *   minDelayMs?: number,
 *   maxDelayMs?: number,
 *   jitterRatio?: number,
 *   wsFactory?: (url: string, opts: { headers?: Record<string, string>, protocols?: string | string[] }) => WsLike,
 *   onBuildHeartbeat?: () => string | Uint8Array | null | undefined,
 *   onOpen?: (ws: WsLike) => void | Promise<void>,
 *   onMessage?: (data: unknown, ws: WsLike) => void | Promise<void>,
 *   onClose?: (info: { code: number, reason: string, willReconnect: boolean }) => void,
 *   onError?: (message: string) => void,
 *   onState?: (next: 'stopped' | 'connecting' | 'connected' | 'reconnecting') => void,
 *   log?: { info?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void, debug?: (...a: unknown[]) => void },
 *   random?: () => number,
 *   now?: () => number,
 * }} WsClientOptions
 */

/**
 * 默认使用 Node 24+ 原生 globalThis.WebSocket（支持 `{ headers }` 握手参数）。
 * @param {string} url
 * @param {{ headers?: Record<string, string>, protocols?: string | string[] }} opts
 * @returns {WsLike}
 */
function defaultWsFactory(url, { headers, protocols }) {
  const WS = /** @type {new (u: string, init?: unknown) => WsLike} */ (/** @type {unknown} */ (globalThis.WebSocket))
  if (typeof WS !== 'function') throw new Error('当前 Node 运行时缺少原生 WebSocket')
  if (protocols !== undefined || (headers && Object.keys(headers).length > 0)) {
    const init = /** @type {Record<string, unknown>} */ ({})
    if (protocols !== undefined) init.protocols = protocols
    if (headers && Object.keys(headers).length > 0) init.headers = headers
    return new WS(url, init)
  }
  return new WS(url)
}

/**
 * 创建具备重连与心跳管理的长连接客户端。
 * @param {WsClientOptions} opts
 */
export function createReconnectingWsClient(opts) {
  const {
    url,
    headers,
    protocols,
    heartbeatIntervalMs = 25_000,
    handshakeTimeoutMs = 10_000,
    livenessTimeoutMs = 0,
    sleepJumpMs,
    minDelayMs = 1500,
    maxDelayMs = 30_000,
    jitterRatio = 0.2,
    wsFactory = defaultWsFactory,
    onBuildHeartbeat,
    onOpen,
    onMessage,
    onClose,
    onError,
    onState,
    log,
    random = Math.random,
    now = () => Date.now(),
  } = opts

  /** @type {'stopped' | 'connecting' | 'connected' | 'reconnecting'} */
  let state = 'stopped'
  let stopped = true
  let generation = 0
  let attempt = 0
  let connecting = false
  let lastActivityAt = now()
  let lastTickAt = now()
  /** @type {WsLike | null} */
  let socket = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let hbTimer = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let hsTimer = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let retryTimer = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let wakeTimer = null

  /** @param {'stopped' | 'connecting' | 'connected' | 'reconnecting'} next */
  function setState(next) {
    if (state === next) return
    state = next
    try { onState?.(next) } catch {}
  }

  function clearTimers() {
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null }
    if (hsTimer) { clearTimeout(hsTimer); hsTimer = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null }
  }

  function closeSocketQuiet() {
    const cur = socket
    socket = null
    if (!cur) return
    try {
      cur.onopen = null
      cur.onmessage = null
      cur.onclose = null
      cur.onerror = null
      if (cur.readyState === 0 || cur.readyState === 1) cur.close(1000, 'client stop')
    } catch {}
  }

  /** @param {WsLike} ws */
  function sendHeartbeatOn(ws) {
    if (!onBuildHeartbeat || ws.readyState !== 1) return false
    try {
      const payload = onBuildHeartbeat()
      if (payload === null || payload === undefined) return false
      ws.send(payload)
      return true
    } catch (error) {
      log?.debug?.('WS 发送心跳失败：', errMsg(error))
      return false
    }
  }

  /** @param {WsLike} ws @param {number} gen @param {string} reason */
  function dropZombie(ws, gen, reason) {
    if (stopped || gen !== generation || socket !== ws) return
    log?.warn?.(`WS 连接活性超时（${reason}），主动断开并重连`)
    clearTimers()
    try { ws.close(4001, reason) } catch {}
    closeSocketQuiet()
    connecting = false
    setState('reconnecting')
    try { onError?.(reason) } catch {}
    try { onClose?.({ code: 4001, reason, willReconnect: true }) } catch {}
    scheduleReconnect(gen)
  }

  /** @param {number} gen */
  function scheduleReconnect(gen) {
    if (stopped || gen !== generation) return
    if (retryTimer) return
    const exp = Math.min(maxDelayMs, Math.max(10, minDelayMs) * (2 ** Math.min(attempt, 8)))
    const ratio = Math.max(0, Math.min(0.5, jitterRatio))
    const jitter = (random() * 2 - 1) * exp * ratio
    const delayMs = Math.max(10, Math.round(exp + jitter))
    attempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (!stopped && gen === generation) void connectOnce(gen)
    }, delayMs)
    retryTimer.unref?.()
  }

  /** @param {number} gen */
  async function connectOnce(gen) {
    if (stopped || gen !== generation || connecting) return
    connecting = true
    setState('connecting')
    clearTimers()
    closeSocketQuiet()

    try {
      const resolvedUrl = String(typeof url === 'function' ? await url() : url || '').trim()
      if (!resolvedUrl) throw new Error('WebSocket 连接地址为空')
      const resolvedHeaders = typeof headers === 'function' ? await headers() : headers
      if (stopped || gen !== generation) { connecting = false; return }

      const ws = wsFactory(resolvedUrl, { headers: resolvedHeaders, protocols })
      socket = ws

      if (handshakeTimeoutMs > 0) {
        hsTimer = setTimeout(() => {
          if (gen !== generation || socket !== ws || ws.readyState === 1) return
          const msg = 'WebSocket 握手超时'
          log?.warn?.(msg)
          try { onError?.(msg) } catch {}
          try { ws.close(4000, 'handshake timeout') } catch {}
          closeSocketQuiet()
          connecting = false
          setState('reconnecting')
          scheduleReconnect(gen)
        }, handshakeTimeoutMs)
        hsTimer.unref?.()
      }

      ws.onopen = () => {
        if (stopped || gen !== generation || socket !== ws) return
        if (hsTimer) { clearTimeout(hsTimer); hsTimer = null }
        connecting = false
        attempt = 0
        lastActivityAt = now()
        lastTickAt = lastActivityAt
        setState('connected')
        const interval = Math.max(1000, heartbeatIntervalMs)
        const jumpThreshold = typeof sleepJumpMs === 'number' && sleepJumpMs > 0 ? sleepJumpMs : interval + 15_000
        if (heartbeatIntervalMs > 0 && (onBuildHeartbeat || livenessTimeoutMs > 0)) {
          hbTimer = setInterval(() => {
            if (stopped || gen !== generation || socket !== ws) return
            const cur = now()
            const elapsed = cur - lastTickAt
            lastTickAt = cur
            if (livenessTimeoutMs > 0 && cur - lastActivityAt > livenessTimeoutMs) {
              dropZombie(ws, gen, '心跳活跃超时')
              return
            }
            if (elapsed > jumpThreshold) {
              const probeAt = cur
              const ok = sendHeartbeatOn(ws)
              if (!ok && onBuildHeartbeat) {
                dropZombie(ws, gen, '睡眠唤醒后心跳发送失败')
                return
              }
              if (onBuildHeartbeat && !wakeTimer) {
                const grace = Math.min(5000, Math.max(1500, handshakeTimeoutMs || 5000))
                wakeTimer = setTimeout(() => {
                  wakeTimer = null
                  if (lastActivityAt < probeAt) dropZombie(ws, gen, '睡眠唤醒后连接无响应')
                }, grace)
                wakeTimer.unref?.()
              }
              return
            }
            sendHeartbeatOn(ws)
          }, interval)
          hbTimer.unref?.()
        }
        void (async () => onOpen?.(ws))().catch((err) => {
          log?.warn?.('WS onOpen 回调异常：', errMsg(err))
        })
      }

      ws.onmessage = (ev) => {
        if (stopped || gen !== generation || socket !== ws) return
        lastActivityAt = now()
        if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null }
        void (async () => onMessage?.(ev?.data, ws))().catch((err) => {
          log?.warn?.('WS onMessage 回调异常：', errMsg(err))
        })
      }

      ws.onerror = (ev) => {
        if (stopped || gen !== generation || socket !== ws) return
        const msg = errMsg(ev?.error ?? ev?.message ?? 'WebSocket 连接异常')
        log?.debug?.('WS 连接错误：', msg)
        try { onError?.(msg) } catch {}
      }

      ws.onclose = (ev) => {
        if (socket === ws) socket = null
        if (hsTimer) { clearTimeout(hsTimer); hsTimer = null }
        if (hbTimer) { clearInterval(hbTimer); hbTimer = null }
        connecting = false
        if (stopped || gen !== generation) return
        const code = Number(ev?.code || 1006)
        const reason = redact(String(ev?.reason || ''))
        setState('reconnecting')
        try { onClose?.({ code, reason, willReconnect: true }) } catch {}
        scheduleReconnect(gen)
      }
    } catch (error) {
      connecting = false
      if (stopped || gen !== generation) return
      const msg = errMsg(error)
      log?.warn?.('WS 建立连接失败：', msg)
      setState('reconnecting')
      try { onError?.(msg) } catch {}
      scheduleReconnect(gen)
    }
  }

  return {
    start() {
      if (!stopped && (connecting || socket || retryTimer)) return
      stopped = false
      generation += 1
      attempt = 0
      void connectOnce(generation)
    },
    stop() {
      stopped = true
      generation += 1
      connecting = false
      clearTimers()
      closeSocketQuiet()
      setState('stopped')
    },
    restart() {
      this.stop()
      this.start()
    },
    /** @param {string | Uint8Array} data */
    send(data) {
      if (!socket || socket.readyState !== 1) return false
      try {
        socket.send(data)
        return true
      } catch (err) {
        log?.debug?.('WS 发送失败：', errMsg(err))
        return false
      }
    },
    /** @param {unknown} obj */
    sendJson(obj) {
      return this.send(JSON.stringify(obj))
    },
    sendHeartbeatNow() {
      return socket ? sendHeartbeatOn(socket) : false
    },
    isOpen: () => Boolean(socket && socket.readyState === 1),
    state: () => state,
    attempt: () => attempt,
    touch() {
      lastActivityAt = now()
      if (wakeTimer) { clearTimeout(wakeTimer); wakeTimer = null }
    },
  }
}
