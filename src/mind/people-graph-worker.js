import { parentPort, workerData } from 'node:worker_threads'
import { computePeopleGraph } from './people-graph.js'

// 宿主路由/测试也会直接或间接索引模块，仅在 worker 线程内自动计算。
if (parentPort) {
  parentPort.postMessage(computePeopleGraph(workerData))
}
