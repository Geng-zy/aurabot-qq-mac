// @ts-check
import { parentPort, workerData } from 'node:worker_threads'
import { computePeopleGraph } from './people-graph.js'

/** 在 worker 线程内安全执行星图计算，捕获异常并回传结构化错误。 */
export function runWorkerTask(data = workerData, port = parentPort) {
  if (!port) return
  try {
    const result = computePeopleGraph(data ?? {})
    port.postMessage({ ok: true, result })
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error))
    const code = /** @type {{ code?: unknown }} */ (err).code
    port.postMessage({
      ok: false,
      error: {
        name: err.name || 'Error',
        message: err.message || '关系星图工作线程计算失败',
        code: typeof code === 'string' ? code : 'GRAPH_WORKER_ERROR',
      },
    })
  }
}

// 宿主路由/测试也会直接或间接索引模块，仅在 worker 线程内自动计算。
if (parentPort) runWorkerTask(workerData, parentPort)
