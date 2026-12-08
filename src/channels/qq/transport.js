// OneBot v11 transport：HTTP 调接口，WS（Universal）收事件，断线自动重连。
// 只管传输；消息转换和业务在 convert.js / adapter.js。
// 只依赖 Node 自带的 fetch / WebSocket。

const RECONNECT_MIN = 2000
const RECONNECT_MAX = 30000
// 网关短暂不可用（SnowLuma 刚被重启、端口还没释放）时，发消息别直接丢：等一会儿再试
const RETRY_DELAYS = [1000, 3000, 5000]

export class OneBotError extends Error {
  /** @param {string} action @param {Record<string, unknown> | null | undefined} data @param {{ transport?: boolean, uncertain?: boolean }} [opts] */
  constructor(action, data, { transport = false, uncertain = false } = {}) {
    super(`${action} 失败：${data?.message || data?.wording || data?.retcode || '未知错误'}`)
    this.action = action
    this.data = data
    // transport = 根本没连上网关（可以重试）；业务错误（retcode 不为 0、超时但也可能已经发出去）不重试
    this.transport = transport
    this.uncertain = uncertain
  }
}

/** 只有确定没连上或网关明确拒绝时，才能换一种方式发送。 @param {unknown} error */
export function isDefiniteFailure(error) {
  if (error instanceof OneBotError && !error.uncertain && Number(error.data?.retcode || 0) !== 0 && /highway|upload/i.test(String(error.data?.message || error.message))) return true // 语音传不上去，消息肯定没发出去
  if (!(error instanceof OneBotError) || error.uncertain || /超时|timeout|timed?\s*out/i.test(String(error.data?.message || error.message))) return false
  return error.transport || error.data?.status === 'failed' || (error.data?.retcode != null && Number(error.data.retcode) !== 0)
}

// fetch 失败不一定是没连上：连接建立后断开时，网关可能已经收到了请求。
/** @param {unknown} error */
const notConnected = (error) => {
  const err = error && typeof error === 'object' ? /** @type {Record<string, unknown>} */ (error) : null
  const cause = err?.cause && typeof err.cause === 'object' ? /** @type {Record<string, unknown>} */ (err.cause) : null
  return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'].includes(String(cause?.code || ''))
}

/**
 * @typedef {{ httpUrl: string, wsUrl: string, httpToken: string, wsToken: string }} OneBotEndpoint
 * @typedef {{ resolve: (v: unknown) => void, reject: (err: unknown) => void, t: ReturnType<typeof setTimeout>, action: string }} PendingReq
 * @param {object} o
 * @param {() => OneBotEndpoint} o.endpoint 每次连接时现取
 * @param {(event: Record<string, unknown>) => void} o.onEvent
 * @param {(state: string, detail?: string) => void} [o.onState]
 * @param {import('../../../types/aurabot-core.d.ts').Logger} o.log
 * @param {number[]} [o.retryDelays]
 * @param {number} [o.heartbeatIntervalMs]
 * @param {number} [o.livenessTimeoutMs]
 * @param {number} [o.sleepJumpMs]
 * @param {() => number} [o.now]
 */
export function createOneBotClient({ endpoint, onEvent, onState, log, retryDelays = RETRY_DELAYS, heartbeatIntervalMs = 25_000, livenessTimeoutMs = 60_000, sleepJumpMs, now = () => Date.now() }) {
  /** @type {WebSocket | null} */
  let ws = null
  let stopped = true
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let openTimer = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let hbTimer = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let probeTimer = null
  let backoff = RECONNECT_MIN
  let state = 'stopped'
  let echoSeq = 0
  let stopGeneration = 0
  let explicitlyStopped = false // 初次 start 前仍允许调用，stop 后须重新 start
  let lastActivityAt = now()
  let lastTickAt = now()
  /** @type {Map<string, PendingReq>} */
  const pending = new Map()
  /** @type {Set<() => void>} */
  const retryWaits = new Set()

  function clearOpenTimer() { if (openTimer) { clearTimeout(openTimer); openTimer = null } }
  function clearHbTimers() {
    if (hbTimer) { clearInterval(hbTimer); hbTimer = null }
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null }
  }

  /** @param {string} message */
  function clearPending(message) {
    for (const p of pending.values()) {
      clearTimeout(p.t)
      p.reject(new OneBotError(p.action, { message }, { uncertain: true }))
    }
    pending.clear()
  }

  /** @param {string} s @param {string} [detail] */
  const setState = (s, detail) => {
    if (state === s) return
    state = s
    try { onState?.(s, detail) } catch {}
  }

  /** 走一次 HTTP 或 WS；网络层失败标成 transport，业务错误照原样抛。 @param {string} action @param {Record<string, unknown>} params @param {number} timeoutMs @param {number} generation @returns {Promise<unknown>} */
  async function callOnce(action, params, timeoutMs, generation) {
    const ep = endpoint()
    if (ep.httpUrl) {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), timeoutMs)
      try {
        /** @type {Record<string, string>} */
        const headers = { 'content-type': 'application/json' }
        if (ep.httpToken) headers.authorization = `Bearer ${ep.httpToken}`
        const r = await fetch(`${ep.httpUrl.replace(/\/+$/, '')}/${action}`, {
          method: 'POST', headers, body: JSON.stringify(params), signal: ctrl.signal,
        })
        let j
        try { j = await r.json() } catch (error) {
          if (error instanceof Error && error.name === 'AbortError') throw error
          throw new OneBotError(action, { message: `网关响应无法解析（HTTP ${r.status}）` }, { uncertain: true })
        }
        if (j.status === 'ok' || j.retcode === 0) return j.data
        throw new OneBotError(action, j)
      } catch (error) {
        if (error instanceof OneBotError) throw error
        // 超时可能是"已经发出去了只是没等到回执"，重试会重复发消息 —— 不重试
        if (error instanceof Error && error.name === 'AbortError') throw new OneBotError(action, { message: '超时' }, { uncertain: true })
        if (!notConnected(error)) throw new OneBotError(action, { message: describeNetError(error, ep) }, { uncertain: true })
        if (generation !== stopGeneration) throw new OneBotError(action, { message: 'QQ 网关客户端已停止' })
        if (ws && ws.readyState === 1) return callWs(action, params, timeoutMs)
        throw new OneBotError(action, { message: describeNetError(error, ep) }, { transport: true })
      } finally {
        clearTimeout(t)
      }
    }
    return callWs(action, params, timeoutMs)
  }

  /** @param {unknown} error @param {OneBotEndpoint} ep */
  function describeNetError(error, ep) {
    const where = ep.httpUrl || ep.wsUrl || '(没配地址)'
    const err = error && typeof error === 'object' ? /** @type {Record<string, unknown>} */ (error) : null
    const cause = err?.cause && typeof err.cause === 'object' ? /** @type {Record<string, unknown>} */ (err.cause) : null
    const why = cause?.code || cause?.message || err?.message || String(error)
    return `连不上 QQ 网关（${where}）：${why}`
  }

  /** @param {string} action @param {Record<string, unknown>} [params] @param {{ timeoutMs?: number, retries?: number, wsOnly?: boolean }} [opts] */
  async function call(action, params = {}, { timeoutMs = 30000, retries = retryDelays.length, wsOnly = false } = {}) {
    if (explicitlyStopped) throw new OneBotError(action, { message: 'QQ 网关客户端已停止' })
    if (wsOnly) return callWs(action, params, timeoutMs)
    const ep0 = endpoint()
    // 压根没配网关：立即失败，别让调用方白等重试（查群名之类的会立刻回退）
    if (!ep0.httpUrl && !ep0.wsUrl) {
      throw new OneBotError(action, { message: '还没配置 QQ 网关地址' }, { transport: true })
    }
    /** @type {unknown} */
    let lastError = null
    const generation = stopGeneration
    const stoppedError = () => new OneBotError(action, { message: 'QQ 网关客户端已停止' })
    for (let i = 0; i <= retries; i++) {
      if (generation !== stopGeneration) throw stoppedError()
      try {
        return await callOnce(action, params, timeoutMs, generation)
      } catch (error) {
        lastError = error
        if (generation !== stopGeneration) throw stoppedError()
        // 业务错误（比如没权限、参数不对）重试也没用
        if (!(error instanceof OneBotError) || !error.transport) throw error
        if (i === retries) break
        const wait = retryDelays[i] ?? retryDelays[retryDelays.length - 1]
        log?.warn?.(`${action}：网关暂时连不上，${wait / 1000}s 后重试（${i + 1}/${retries}）`)
        if (generation !== stopGeneration) throw stoppedError()
        await new Promise((resolve) => {
          const done = () => { clearTimeout(timer); retryWaits.delete(done); resolve(undefined) }
          const timer = setTimeout(done, wait)
          retryWaits.add(done)
        })
      }
    }
    throw lastError
  }

  /** @param {string} action @param {Record<string, unknown>} params @param {number} timeoutMs */
  function callWs(action, params, timeoutMs) {
    const sock = ws
    if (!sock || sock.readyState !== 1) return Promise.reject(new OneBotError(action, { message: '没连上 QQ 网关' }, { transport: true }))
    const echo = `ab-${Date.now()}-${++echoSeq}`
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        pending.delete(echo)
        reject(new OneBotError(action, { message: '超时' }, { uncertain: true }))
      }, timeoutMs)
      pending.set(echo, { resolve, reject, t, action })
      try { sock.send(JSON.stringify({ action, params, echo })) }
      catch (error) {
        clearTimeout(t)
        pending.delete(echo)
        reject(new OneBotError(action, { message: error instanceof Error ? error.message : String(error) }, { uncertain: true }))
      }
    })
  }

  /** @param {WebSocket} sock @param {string} reason */
  function dropZombieSocket(sock, reason) {
    if (stopped || ws !== sock) return
    log.warn(`OneBot WS ${reason}，关闭半开连接并重连`)
    clearHbTimers()
    clearOpenTimer()
    ws = null
    clearPending(reason)
    try { sock.close() } catch {}
    setState('disconnected', reason)
    schedule()
  }

  /** @param {WebSocket} sock */
  function sendProbe(sock) {
    if (stopped || ws !== sock || sock.readyState !== 1) return
    const probeAt = now()
    try {
      const echo = `ab-hb-${probeAt}-${++echoSeq}`
      sock.send(JSON.stringify({ action: 'get_status', params: {}, echo }))
    } catch {
      dropZombieSocket(sock, '心跳发送失败')
      return
    }
    if (!probeTimer) {
      const grace = Math.min(8000, Math.max(2000, Math.floor((livenessTimeoutMs || 32000) / 4)))
      probeTimer = setTimeout(() => {
        probeTimer = null
        if (lastActivityAt < probeAt) dropZombieSocket(sock, '心跳探测无响应')
      }, grace)
      probeTimer.unref?.()
    }
  }

  function connect() {
    if (stopped) return
    clearHbTimers()
    clearOpenTimer()
    const ep = endpoint()
    if (!ep.wsUrl) {
      setState('unconfigured', '没有 WS 地址')
      schedule()
      return
    }
    setState('connecting')
    let url = ep.wsUrl
    if (ep.wsToken) url += (url.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(ep.wsToken)
    /** @type {WebSocket} */
    let sock
    try {
      sock = new WebSocket(url)
    } catch (error) {
      log.warn('WS 连接失败：', error instanceof Error ? error.message : String(error))
      schedule()
      return
    }
    ws = sock
    openTimer = setTimeout(() => {
      openTimer = null
      if (ws !== sock || sock.readyState === 1) return
      log.warn('WS 连接超时，准备重连')
      try { sock.close() } catch {}
      if (ws === sock) { ws = null; setState('disconnected', '连接超时'); schedule() }
    }, 15_000)
    openTimer.unref?.()
    sock.onopen = () => {
      clearOpenTimer()
      if (ws !== sock) return
      backoff = RECONNECT_MIN
      lastActivityAt = now()
      lastTickAt = lastActivityAt
      clearHbTimers()
      if (heartbeatIntervalMs > 0) {
        const hbMs = Math.max(1000, heartbeatIntervalMs)
        const jumpMs = typeof sleepJumpMs === 'number' && sleepJumpMs > 0 ? sleepJumpMs : hbMs + 15_000
        hbTimer = setInterval(() => {
          if (stopped || ws !== sock || sock.readyState !== 1) return
          const cur = now()
          const elapsed = cur - lastTickAt
          lastTickAt = cur
          if (elapsed > jumpMs || (livenessTimeoutMs > 0 && cur - lastActivityAt >= hbMs)) {
            if (livenessTimeoutMs > 0 && cur - lastActivityAt > livenessTimeoutMs && elapsed <= jumpMs) {
              dropZombieSocket(sock, '连接活跃超时')
              return
            }
            sendProbe(sock)
          }
        }, hbMs)
        hbTimer.unref?.()
      }
      setState('connected')
      log.info('已连上 QQ 网关（WS）')
    }
    sock.onmessage = (ev) => {
      if (ws !== sock) return
      lastActivityAt = now()
      if (probeTimer) { clearTimeout(probeTimer); probeTimer = null }
      /** @type {Record<string, unknown>} */
      let data
      try { data = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')) } catch { return }
      if (data && typeof data.echo === 'string' && data.echo.startsWith('ab-hb-')) return
      if (data && typeof data.echo === 'string' && pending.has(data.echo)) {
        const p = pending.get(data.echo)
        pending.delete(data.echo)
        if (!p) return
        clearTimeout(p.t)
        if (data.status === 'ok' || data.retcode === 0) p.resolve(data.data)
        else p.reject(new OneBotError(p.action, data))
        return
      }
      if (data && data.post_type) {
        try { onEvent(data) } catch (error) { log.warn('处理事件出错：', error instanceof Error ? error.message : String(error)) }
      }
    }
    sock.onclose = (ev) => {
      clearOpenTimer()
      clearHbTimers()
      if (ws !== sock) return
      ws = null
      clearPending('连接断开')
      if (!stopped) {
        setState('disconnected', `code ${ev?.code ?? ''}`)
        schedule()
      }
    }
    sock.onerror = () => { clearOpenTimer() }
  }

  function schedule() {
    if (timer) clearTimeout(timer)
    if (stopped) return
    timer = setTimeout(connect, backoff)
    backoff = Math.min(RECONNECT_MAX, backoff * 2)
  }

  return {
    call,
    start() {
      if (!stopped) return
      explicitlyStopped = false
      stopped = false
      backoff = RECONNECT_MIN
      connect()
    },
    stop() {
      stopped = true
      explicitlyStopped = true
      stopGeneration++
      for (const done of retryWaits) done()
      if (timer) { clearTimeout(timer); timer = null }
      clearOpenTimer()
      clearHbTimers()
      const sock = ws
      ws = null
      clearPending('QQ 网关客户端已停止')
      setState('stopped')
      try { sock?.close() } catch {}
    },
    restart() {
      this.stop()
      this.start()
    },
    get state() {
      return state
    },
  }
}
