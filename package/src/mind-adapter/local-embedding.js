// 随包的 ONNX WebAssembly 在专用线程中运行，安装时无需执行第三方脚本。
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

const REQUIRED = ['model_int8.onnx', 'vocab.txt', 'onnxruntime/ort.wasm.bundle.min.mjs', 'onnxruntime/ort-wasm-simd-threaded.wasm']

/**
 * @param {string} assetsDir
 * @param {{ timeoutMs?: number, maxRestarts?: number, retryBaseMs?: number, now?: () => number, workerFactory?: () => Worker }} [opts]
 */
export function createEmbedder(assetsDir, { timeoutMs = 15_000, maxRestarts = 3, retryBaseMs = 1000, now = () => Date.now(), workerFactory } = {}) {
  /** @type {Worker | undefined} */
  let worker
  let nextId = 0
  let failed = ''
  let closed = false
  let restarts = 0
  let retryAfter = 0
  /** @type {Map<number, { resolve: (vec: number[]) => void, reject: (err: Error) => void, timer: ReturnType<typeof setTimeout> | null }>} */
  const pending = new Map()

  function probe() {
    if (closed) return '离线向量已关闭'
    if (failed) return failed
    return REQUIRED.every((file) => existsSync(join(assetsDir, file))) ? '' : '插件包缺少离线向量模型或运行时'
  }

  /** @param {Error} error @param {boolean} [recoverable] */
  function fail(error, recoverable = false) {
    const stale = worker
    worker = undefined
    if (stale) { try { stale.terminate().catch(() => {}) } catch {} }
    for (const request of pending.values()) {
      if (request.timer) clearTimeout(request.timer)
      request.reject(error)
    }
    pending.clear()
    if (closed) return
    if (recoverable && restarts < maxRestarts) {
      restarts += 1
      retryAfter = now() + Math.min(30_000, retryBaseMs * (2 ** (restarts - 1)))
      return
    }
    failed = '离线向量加载或运行失败：' + error.message
  }

  function openWorker() {
    const thread = workerFactory
      ? workerFactory()
      : new Worker(new URL('./local-embedding-worker.js', import.meta.url), { workerData: { assetsDir }, execArgv: [] })
    thread.on('message', (/** @type {{ id: number, vector: number[], error?: string }} */ { id, vector, error }) => {
      const request = pending.get(id)
      if (!request) return
      pending.delete(id)
      if (request.timer) clearTimeout(request.timer)
      if (!pending.size) thread.unref?.()
      if (error) {
        request.reject(new Error('离线向量加载或运行失败：' + error))
      } else {
        restarts = 0
        retryAfter = 0
        request.resolve(vector)
      }
    })
    thread.on('error', (error) => {
      if (worker === thread) fail(error instanceof Error ? error : new Error(String(error)), true)
    })
    thread.on('exit', (code) => {
      if (!closed && worker === thread) fail(new Error('向量线程已退出（' + code + '）'), true)
    })
    return thread
  }

  /** @param {unknown} text @param {{ query?: boolean, timeoutMs?: number }} [opts] @returns {Promise<number[]>} */
  async function embed(text, { query = false, timeoutMs: callTimeout = timeoutMs } = {}) {
    const problem = probe()
    if (problem) throw new Error(problem)
    if (retryAfter > 0 && now() < retryAfter) {
      throw new Error('离线向量线程正在退避重启，请稍后再试')
    }
    const activeWorker = (worker ??= openWorker())
    activeWorker.ref?.()
    return new Promise((resolve, reject) => {
      const id = ++nextId
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null
      if (callTimeout > 0) {
        timer = setTimeout(() => {
          if (!pending.has(id)) return
          pending.delete(id)
          const err = new Error(`离线向量推理超时（${Math.round(callTimeout / 1000)}s）`)
          reject(err)
          if (worker === activeWorker) fail(err, true)
        }, callTimeout)
        timer.unref?.()
      }
      pending.set(id, { resolve, reject, timer })
      try { activeWorker.postMessage({ id, text: String(text || '').slice(0, 2000), query }) }
      catch (error) {
        if (timer) clearTimeout(timer)
        pending.delete(id)
        if (!pending.size) activeWorker.unref?.()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  function close() {
    if (closed) return
    closed = true
    fail(new Error('离线向量已关闭'), false)
  }

  return { probe, embed, close }
}
