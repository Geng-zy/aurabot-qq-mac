// @ts-check
// 原生 Node 24 多源断点续传下载器（替代原 src/song/fetch_file.py）。
// 支持 HEAD 探测总长、Range / If-Range / ETag 断点续传、30s 停滞超时、慢镜像切换、
// 流式 SHA-256 校验，以及 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY 环境变量代理。

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import * as http from 'node:http'
import * as https from 'node:https'
import { dirname } from 'node:path'
import { Readable } from 'node:stream'
import * as tls from 'node:tls'

const DEFAULT_STALL_MS = 30_000
const DEFAULT_ROUNDS = 6
const DEFAULT_SLOW_BPS = 150 * 1024
const DEFAULT_SLOW_MS = 45_000
const DEFAULT_PROGRESS_MS = 2_000
const MAX_REDIRECTS = 5

/**
 * @typedef {(input: string, init?: { method?: string, headers?: Record<string, string>, signal?: AbortSignal }) => Promise<{ status: number, headers: Headers, body: ReadableStream<Uint8Array> | null }>} TransportFn
 * @typedef {{ host: string, attempt: number, rounds: number, error: Error, message: string }} RetryInfo
 * @typedef {(done: number, total: number) => void} ProgressCallback
 * @typedef {(info: RetryInfo) => void} RetryCallback
 */

export class TooSlowError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message)
    this.name = 'TooSlowError'
  }
}

/**
 * 流式计算文件 SHA-256 十六进制摘要。
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export async function sha256File(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath, { highWaterMark: 1 << 20 })) {
    hash.update(/** @type {Buffer} */ (chunk))
  }
  return hash.digest('hex')
}

/** @param {string} filePath */
function fileSize(filePath) {
  try { return statSync(filePath, { throwIfNoEntry: false })?.size || 0 } catch { return 0 }
}

/** @param {string} filePath */
function readTrimmed(filePath) {
  try { return readFileSync(filePath, 'utf8').trim() } catch { return '' }
}

/** @param {string} filePath */
function removeQuiet(filePath) {
  try { rmSync(filePath, { force: true }) } catch {}
}

/**
 * @param {string} hostname
 * @param {string} noProxy
 */
function bypassesProxy(hostname, noProxy) {
  const host = hostname.toLowerCase()
  for (const raw of noProxy.split(',')) {
    const rule = raw.trim().toLowerCase().replace(/:\d+$/, '')
    if (!rule) continue
    if (rule === '*') return true
    const clean = rule.startsWith('.') ? rule.slice(1) : rule
    if (host === clean || host.endsWith('.' + clean)) return true
  }
  return false
}

/**
 * @param {URL} targetUrl
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @returns {URL | null}
 */
function resolveProxyUrl(targetUrl, env) {
  const noProxy = env.NO_PROXY || env.no_proxy || ''
  if (noProxy && bypassesProxy(targetUrl.hostname, noProxy)) return null
  const raw = targetUrl.protocol === 'https:'
    ? (env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || '')
    : (env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || '')
  if (!raw.trim()) return null
  const parsed = URL.parse(raw.trim())
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) return null
  return parsed
}

/**
 * @param {URL} proxyUrl
 * @param {string} authority
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<import('node:net').Socket>}
 */
function openConnectTunnel(proxyUrl, authority, signal) {
  return new Promise((resolve, reject) => {
    const isTlsProxy = proxyUrl.protocol === 'https:'
    const mod = isTlsProxy ? https : http
    /** @type {Record<string, string>} */
    const connectHeaders = { Host: authority }
    if (proxyUrl.username || proxyUrl.password) {
      const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
      connectHeaders['Proxy-Authorization'] = `Basic ${Buffer.from(creds).toString('base64')}`
    }
    const req = mod.request({
      hostname: proxyUrl.hostname,
      port: proxyUrl.port || (isTlsProxy ? 443 : 80),
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      signal,
    })
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode}`))
        return
      }
      resolve(socket)
    })
    req.on('error', reject)
    req.end()
  })
}

/**
 * 校验下载/重定向 URL 是否为 HTTP(S)。
 * @param {string | URL} rawUrl
 * @param {URL} [baseUrl]
 * @returns {URL}
 */
function assertHttpUrl(rawUrl, baseUrl) {
  const parsed = rawUrl instanceof URL ? rawUrl : URL.parse(String(rawUrl), baseUrl)
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new Error(`不支持的协议或无效 URL：${parsed?.protocol || String(rawUrl)}`)
  }
  return parsed
}

/**
 * 跟随最多 `redirectsLeft` 跳 HTTP(S) 重定向并按当前 `env` 决定直连或走代理。
 * @param {URL} targetUrl
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{ method?: string, headers?: Record<string, string>, signal?: AbortSignal }} init
 * @param {number} redirectsLeft
 * @returns {Promise<{ status: number, headers: Headers, body: ReadableStream<Uint8Array> | null }>}
 */
async function requestWithRedirectEnv(targetUrl, env, init, redirectsLeft = MAX_REDIRECTS) {
  const safeTarget = assertHttpUrl(targetUrl)
  const proxyUrl = resolveProxyUrl(safeTarget, env)
  if (!proxyUrl) {
    const res = await globalThis.fetch(safeTarget.href, {
      method: init.method || 'GET',
      headers: init.headers,
      signal: init.signal,
      redirect: 'manual',
    })
    const loc = res.headers.get('location')
    if ([301, 302, 303, 307, 308].includes(res.status) && loc && redirectsLeft > 0) {
      try { await res.body?.cancel() } catch {}
      const nextUrl = assertHttpUrl(loc, safeTarget)
      return requestWithRedirectEnv(nextUrl, env, init, redirectsLeft - 1)
    }
    return { status: res.status, headers: res.headers, body: res.body }
  }
  return requestViaProxy(safeTarget, proxyUrl, env, init, redirectsLeft)
}

/**
 * @param {URL} targetUrl
 * @param {URL} proxyUrl
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {{ method?: string, headers?: Record<string, string>, signal?: AbortSignal }} init
 * @param {number} redirectsLeft
 * @returns {Promise<{ status: number, headers: Headers, body: ReadableStream<Uint8Array> | null }>}
 */
async function requestViaProxy(targetUrl, proxyUrl, env, init, redirectsLeft = MAX_REDIRECTS) {
  const isHttpsTarget = targetUrl.protocol === 'https:'
  const headers = { ...init.headers }
  if (!isHttpsTarget && (proxyUrl.username || proxyUrl.password)) {
    const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
    headers['Proxy-Authorization'] = `Basic ${Buffer.from(creds).toString('base64')}`
  }
  /** @type {import('node:http').ClientRequest} */
  let req
  if (isHttpsTarget) {
    const port = targetUrl.port || '443'
    const rawSocket = await openConnectTunnel(proxyUrl, `${targetUrl.hostname}:${port}`, init.signal)
    const tlsSocket = tls.connect({ socket: rawSocket, servername: targetUrl.hostname })
    req = https.request({
      hostname: targetUrl.hostname,
      port,
      method: init.method || 'GET',
      path: `${targetUrl.pathname}${targetUrl.search}`,
      headers,
      createConnection: () => tlsSocket,
      signal: init.signal,
    })
  } else {
    const isTlsProxy = proxyUrl.protocol === 'https:'
    const mod = isTlsProxy ? https : http
    req = mod.request({
      hostname: proxyUrl.hostname,
      port: proxyUrl.port || (isTlsProxy ? 443 : 80),
      method: init.method || 'GET',
      path: targetUrl.href,
      headers: { ...headers, Host: targetUrl.host },
      signal: init.signal,
    })
  }

  /** @type {import('node:http').IncomingMessage} */
  const res = await new Promise((resolve, reject) => {
    req.on('response', resolve)
    req.on('error', reject)
    req.end()
  })

  const status = res.statusCode || 0
  if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
    res.resume()
    const nextUrl = assertHttpUrl(res.headers.location, targetUrl)
    return requestWithRedirectEnv(nextUrl, env, init, redirectsLeft - 1)
  }

  const outHeaders = new Headers()
  for (const [k, v] of Object.entries(res.headers)) {
    if (Array.isArray(v)) outHeaders.set(k, v.join(', '))
    else if (v !== undefined) outHeaders.set(k, v)
  }
  const body = init.method === 'HEAD' ? null : /** @type {ReadableStream<Uint8Array>} */ (Readable.toWeb(res))
  return { status, headers: outHeaders, body }
}

/**
 * 构造传输函数：默认走 Node 24 原生 `fetch`；在宿主未启用 `--use-env-proxy` 且存在环境变量代理时走标准代理通道。
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {boolean} forceCustomEnv
 * @param {TransportFn | undefined} fetchImpl
 * @returns {TransportFn}
 */
function createTransport(env, forceCustomEnv, fetchImpl) {
  if (fetchImpl) return fetchImpl
  const nodeEnvProxy = !forceCustomEnv && (process.allowedNodeEnvironmentFlags?.has('--use-env-proxy') && (process.execArgv.includes('--use-env-proxy') || process.env.NODE_USE_ENV_PROXY === '1'))
  return async (url, init = {}) => {
    const targetUrl = assertHttpUrl(url)
    if (!nodeEnvProxy && resolveProxyUrl(targetUrl, env)) {
      return requestWithRedirectEnv(targetUrl, env, init)
    }
    const res = await globalThis.fetch(targetUrl.href, {
      method: init.method || 'GET',
      headers: init.headers,
      signal: init.signal,
      redirect: 'follow',
    })
    return { status: res.status, headers: res.headers, body: res.body }
  }
}

/**
 * @param {TransportFn} transport
 * @param {string} url
 * @param {number} stallMs
 * @returns {Promise<number>}
 */
async function probeSize(transport, url, stallMs) {
  try {
    const res = await transport(url, {
      method: 'HEAD',
      headers: { 'User-Agent': 'aurabot' },
      signal: AbortSignal.timeout(stallMs),
    })
    if (res.status < 200 || res.status >= 400) return 0
    return Number(res.headers.get('content-length') || 0) || 0
  } catch {
    return 0
  }
}

/**
 * @param {object} opts
 * @param {TransportFn} opts.transport
 * @param {string} opts.url
 * @param {string} opts.part
 * @param {number} opts.want
 * @param {boolean} opts.canSwitch
 * @param {number} opts.stallMs
 * @param {number} opts.slowBps
 * @param {number} opts.slowMs
 * @param {number} opts.progressIntervalMs
 * @param {ProgressCallback | undefined} opts.onProgress
 */
async function downloadAttempt({
  transport,
  url,
  part,
  want: initialWant,
  canSwitch,
  stallMs,
  slowBps,
  slowMs,
  progressIntervalMs,
  onProgress,
}) {
  let want = initialWant
  let have = fileSize(part)
  const sourceFile = part + '.source'
  const etagFile = part + '.etag'
  const oldEtag = readTrimmed(etagFile)
  if (have > 0) {
    let oldSource = ''
    try { oldSource = readFileSync(sourceFile, 'utf8') } catch {}
    if (oldSource !== url || !oldEtag) {
      removeQuiet(part)
      removeQuiet(sourceFile)
      removeQuiet(etagFile)
      have = 0
    }
  }
  if (want > 0 && have >= want) {
    removeQuiet(part)
    have = 0
  }

  /** @type {Record<string, string>} */
  const headers = { 'User-Agent': 'aurabot' }
  if (have > 0) {
    headers.Range = `bytes=${have}-`
    if (oldEtag) headers['If-Range'] = oldEtag
  }

  const controller = new AbortController()
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let stallTimer
  const resetStall = () => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(() => {
      controller.abort(new Error(`${Math.round(stallMs / 1000)} 秒没收到数据，超时`))
    }, stallMs)
    stallTimer.unref?.()
  }

  let writePart = part
  let newEtag = ''
  let oldHave = have
  let committed = 0
  let rangeLen = 0
  let received = 0

  resetStall()
  try {
    const res = await transport(url, { method: 'GET', headers, signal: controller.signal })
    if (res.status !== 200 && res.status !== 206) {
      throw new Error(`HTTP ${res.status}：不是可下载的 200/206 响应`)
    }
    oldHave = have
    const append = have > 0 && res.status === 206
    if (!append) have = 0

    const headerLen = Number(res.headers.get('content-length') || 0) || 0
    if (res.status === 206) {
      const cr = (res.headers.get('content-range') || '').trim()
      const m = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(cr)
      if (!m) throw new Error('206 响应缺少有效的 Content-Range')
      const respEtag = (res.headers.get('etag') || '').trim()
      if (oldEtag && respEtag && respEtag !== oldEtag) {
        removeQuiet(part)
        removeQuiet(etagFile)
        throw new Error('续传对象的 ETag 已变化')
      }
      const start = Number(m[1])
      const end = Number(m[2])
      const total = Number(m[3])
      if (start !== have || end < start) {
        throw new Error(`续传区间不对：请求 ${have}，返回 ${start}-${end}`)
      }
      if (headerLen && headerLen !== end - start + 1) {
        throw new Error(`续传区间长度不对：头 ${headerLen} 字节，区间 ${start}-${end}`)
      }
      want = total
      rangeLen = end - start + 1
    } else if (headerLen > 0) {
      want = have + headerLen
    }

    try {
      writeFileSync(sourceFile, url, 'utf8')
      newEtag = (res.headers.get('etag') || '').trim()
    } catch {
      newEtag = ''
    }

    committed = have
    writePart = !append && oldHave > 0 ? part + '.full' : part
    if (writePart !== part) removeQuiet(writePart)

    const reader = res.body?.getReader()
    if (!reader) throw new Error('响应缺少可读流')

    const handle = await open(writePart, append ? 'a' : 'w')
    let lastPrint = 0
    let windowStart = Date.now()
    let windowBytes = 0

    try {
      for (;;) {
        resetStall()
        const { done, value } = await reader.read()
        if (done) break
        if (!value?.byteLength) continue
        await handle.write(value, 0, value.byteLength)
        have += value.byteLength
        received += value.byteLength
        windowBytes += value.byteLength
        const now = Date.now()
        if (progressIntervalMs === 0 || now - lastPrint >= progressIntervalMs) {
          onProgress?.(have, want)
          lastPrint = now
        }
        const elapsedMs = now - windowStart
        if (elapsedMs >= slowMs) {
          const bps = windowBytes / (elapsedMs / 1000)
          if (canSwitch && bps < slowBps) {
            throw new TooSlowError(`${Math.round(bps / 1024)} KB/s`)
          }
          windowStart = now
          windowBytes = 0
        }
      }
      if (want > 0) onProgress?.(have, want)
    } catch (err) {
      try { await reader.cancel() } catch {}
      try { await handle.close() } catch {}
      if (writePart !== part) {
        removeQuiet(writePart)
      } else if (oldHave > 0) {
        try { truncateSync(part, committed) } catch {}
      } else if (newEtag) {
        try { writeFileSync(etagFile, newEtag, 'utf8') } catch {}
      }
      throw controller.signal.aborted && controller.signal.reason instanceof Error
        ? controller.signal.reason
        : err
    }
    await handle.close()

    if (rangeLen && received !== rangeLen) {
      try { truncateSync(part, committed) } catch {}
      throw new Error(`206 正文长度不对：收到 ${received}，声明 ${rangeLen}`)
    }
    if (want && have !== want) {
      if (writePart !== part) removeQuiet(writePart)
      else if (oldHave === 0 && newEtag) {
        try { writeFileSync(etagFile, newEtag, 'utf8') } catch {}
      }
      throw new Error(`下载长度不对：${have}/${want} 字节`)
    }

    if (writePart !== part) {
      removeQuiet(etagFile)
      renameSync(writePart, part)
    }
    if (newEtag) {
      try { writeFileSync(etagFile, newEtag, 'utf8') } catch {}
    } else {
      removeQuiet(etagFile)
    }
    return have
  } catch (err) {
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason
    }
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new Error(`${Math.round(stallMs / 1000)} 秒没收到数据，超时`)
    }
    throw err
  } finally {
    clearTimeout(stallTimer)
  }
}

/**
 * 多源轮询断点续传下载文件，并在完成后校验 SHA-256 与原子落盘。
 * @param {object} options
 * @param {string} options.dest 目标保存路径
 * @param {string[]} options.urls 候选镜像地址（按顺序尝试）
 * @param {string} [options.sha256] 期望 SHA-256 十六进制摘要（可选）
 * @param {ProgressCallback} [options.onProgress]
 * @param {RetryCallback} [options.onRetry]
 * @param {number} [options.stallMs] 单次无数据停滞超时（毫秒，默认 30_000）
 * @param {number} [options.rounds] 所有地址轮询轮数（默认 6）
 * @param {number} [options.slowBps] 慢源判定速度阈值（字节/秒，默认 150 KB/s）
 * @param {number} [options.slowMs] 慢源判定观察窗口（毫秒，默认 45_000）
 * @param {number} [options.progressIntervalMs] 进度回调节流间隔（毫秒，默认 2_000）
 * @param {TransportFn} [options.fetchImpl] 注入自定义传输（测试用）
 * @param {Record<string, string | undefined>} [options.env] 覆盖环境变量（默认 `process.env`）
 * @returns {Promise<{ bytes: number, url: string }>}
 */
export async function fetchFileWithMirrors({
  dest,
  urls,
  sha256 = '',
  onProgress,
  onRetry,
  stallMs = DEFAULT_STALL_MS,
  rounds = DEFAULT_ROUNDS,
  slowBps = DEFAULT_SLOW_BPS,
  slowMs = DEFAULT_SLOW_MS,
  progressIntervalMs = DEFAULT_PROGRESS_MS,
  fetchImpl,
  env,
}) {
  if (!dest || !Array.isArray(urls) || !urls.length) {
    throw new Error('fetchFileWithMirrors 需要目标路径和至少一个下载地址')
  }
  const expect = String(sha256 || '').trim().toLowerCase()
  const transport = createTransport(env || process.env, Boolean(env), fetchImpl)
  const partBase = dest + '.download'
  mkdirSync(dirname(dest) || '.', { recursive: true })
  /** @type {Error | null} */
  let lastError = null

  for (let round = 0; round < rounds; round++) {
    for (const url of urls) {
      const part = `${partBase}.${createHash('sha1').update(url, 'utf8').digest('hex').slice(0, 10)}`
      const sourceFile = part + '.source'
      const etagFile = part + '.etag'
      try {
        const want = await probeSize(transport, url, stallMs)
        const canSwitch = urls.length > 1 && round < rounds - 1
        await downloadAttempt({
          transport,
          url,
          part,
          want,
          canSwitch,
          stallMs,
          slowBps,
          slowMs,
          progressIntervalMs,
          onProgress,
        })
        if (expect) {
          const got = await sha256File(part)
          if (got !== expect) {
            removeQuiet(part)
            removeQuiet(sourceFile)
            removeQuiet(etagFile)
            throw new Error(`校验对不上（${got.slice(0, 12)}…），这个源的文件不对`)
          }
        }
        if (existsSync(dest)) removeQuiet(dest)
        renameSync(part, dest)
        removeQuiet(sourceFile)
        removeQuiet(etagFile)
        return { bytes: fileSize(dest), url }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err))
        lastError = error
        const host = URL.parse(url)?.host || url
        onRetry?.({ host, attempt: round + 1, rounds, error, message: error.message.slice(0, 120) })
      }
    }
  }
  throw lastError || new Error('下载失败')
}
