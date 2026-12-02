// 关系星图：她认识的人和他们之间的联系 —— 点是人（越亲近越大），线是「在她的记忆里一起出现过」（次数越多越粗）。
// 只用她自己记得的事，不另外存一份。从 mind/index.js 抽出来，只碰 store 与 relations。

// @ts-check
import { Worker } from 'node:worker_threads'

const GRAPH_CACHE_TTL_MS = 10_000
const GRAPH_WORKER_TIMEOUT_MS = 15_000
const MAX_STARMAP_PEOPLE = 120

/**
 * @typedef {{ id: string, name?: string, closeness: number, owner: boolean, type?: string, typeLabel?: string, noMemory: boolean, lastSeen: number }} GraphPersonNode
 * @typedef {{ a: string, b: string, n: number }} GraphEdge
 * @typedef {{ people: GraphPersonNode[], edges: GraphEdge[], layout?: { size: number, order: string[], positions: Record<string, { x: number, y: number }> } }} PeopleGraphResult
 * 预计算星图节点顺序与极坐标（O(N^2) 聚团排布），可安全运行在 worker 线程中。
 * @param {GraphPersonNode[]} peopleList
 * @param {GraphEdge[]} edges
 * @returns {{ size: number, order: string[], positions: Record<string, { x: number, y: number }> }}
 */
export function computeStarLayout(peopleList, edges) {
  const capped = (peopleList || []).slice(0, MAX_STARMAP_PEOPLE)
  if (!capped.length) return { size: 600, order: [], positions: {} }
  /** @type {Map<string, number>} */
  const w = new Map()
  for (const e of edges || []) {
    w.set(`${e.a}|${e.b}`, e.n)
    w.set(`${e.b}|${e.a}`, e.n)
  }
  const left = [...capped].sort((a, b) => Number(b.owner) - Number(a.owner) || b.closeness - a.closeness)
  const first = left.shift()
  /** @type {GraphPersonNode[]} */
  const order = first ? [first] : []
  while (left.length) {
    const last = order[order.length - 1].id
    let bi = 0
    let best = 0
    for (let i = 0; i < left.length; i++) {
      const n = w.get(`${last}|${left[i].id}`) || 0
      if (n > best) { best = n; bi = i }
    }
    if (!best) {
      for (let i = 0; i < left.length; i++) {
        const pid = left[i].id
        let sum = 0
        for (const o of order) sum += w.get(`${o.id}|${pid}`) || 0
        if (sum > best) { best = sum; bi = i }
      }
    }
    order.push(left.splice(bi, 1)[0])
  }
  const size = 600
  const C = size / 2
  const R = size / 2 - 40
  /** @param {GraphPersonNode} p */
  const near = (p) => Math.max(0, Math.min(1, p.owner ? 0.95 : p.closeness))
  const span = order.map((p) => 1 + 4 * near(p))
  const total = span.reduce((a, b) => a + b, 0)
  let acc = 0
  /** @type {Record<string, { x: number, y: number }>} */
  const positions = {}
  for (let i = 0; i < order.length; i++) {
    const p = order[i]
    const a = ((acc + span[i] / 2) / total) * Math.PI * 2 - Math.PI / 2
    acc += span[i]
    const r = 60 + (1 - near(p)) * (R - 60)
    positions[p.id] = { x: C + r * Math.cos(a), y: C + r * Math.sin(a) }
  }
  return { size, order: order.map((p) => p.id), positions }
}

/** 纯计算入口：根据人物快照和事件 JSON 列表聚合边并可选计算星图布局。
 * @param {{ people?: import('../../types/aurabot-mind.d.ts').MindPerson[], episodeJsons?: string[], limit?: number, includeLayout?: boolean }} [opts]
 * @returns {PeopleGraphResult}
 */
export function computePeopleGraph({ people = [], episodeJsons = [], limit = 150, includeLayout = true } = {}) {
  const limited = people.slice(0, limit)
  const ids = new Set(limited.map((p) => p.id))
  /** @type {Map<string, number>} */
  const pairs = new Map()
  for (const raw of episodeJsons) {
    /** @type {unknown[]} */
    let who = []
    try { who = JSON.parse(raw).who || [] } catch {}
    const list = [...new Set(who.map(String))].filter((x) => ids.has(x)).sort()
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const k = `${list[i]}|${list[j]}`
        pairs.set(k, (pairs.get(k) || 0) + 1)
      }
    }
  }
  const edges = [...pairs]
    .map(([k, n]) => { const [a, b] = k.split('|'); return { a, b, n } })
    .sort((x, y) => y.n - x.n)
    .slice(0, 400)
  const mapped = limited.map((p) => ({
    id: p.id,
    name: p.name,
    closeness: Number(p.rel?.closeness) || 0,
    owner: Boolean(p.owner),
    type: p.type,
    typeLabel: p.typeLabel,
    noMemory: p.noMemory === true,
    lastSeen: p.lastSeen || 0,
  }))
  return includeLayout
    ? { people: mapped, edges, layout: computeStarLayout(mapped, edges) }
    : { people: mapped, edges }
}

/** @param {{ people: import('../../types/aurabot-mind.d.ts').MindPerson[], episodeJsons: string[], limit: number, includeLayout: boolean }} workerData @param {(fn: ((err: Error) => void) | null) => void} onCancel @returns {Promise<PeopleGraphResult>} */
function runGraphWorker(workerData, onCancel) {
  return new Promise((resolve, reject) => {
    const running = new Worker(new URL('./people-graph-worker.js', import.meta.url), {
      workerData,
      execArgv: [],
    })
    let settled = false
    /** @param {Error | null} error @param {PeopleGraphResult} [result] */
    const finish = (error, result) => {
      if (settled) return false
      settled = true
      clearTimeout(timer)
      onCancel(null)
      if (error) reject(error)
      else resolve(/** @type {PeopleGraphResult} */ (result))
      return true
    }
    /** @param {Error} error */
    const cancel = (error) => {
      if (finish(error)) void running.terminate().catch(() => {})
    }
    const timer = setTimeout(() => {
      const error = Object.assign(new Error('关系星图计算超时，请稍后重试'), { code: 'GRAPH_LAYOUT_TIMEOUT' })
      cancel(error)
    }, GRAPH_WORKER_TIMEOUT_MS)
    timer.unref?.()
    onCancel(cancel)
    running.once('message', (payload) => {
      if (payload && typeof payload === 'object' && 'ok' in payload) {
        if (payload.ok) finish(null, payload.result)
        else {
          const err = Object.assign(
            new Error(payload.error?.message || '关系星图计算失败'),
            payload.error?.code ? { code: payload.error.code } : {},
          )
          err.name = payload.error?.name || 'Error'
          finish(err)
        }
        return
      }
      finish(null, payload)
    })
    running.once('messageerror', (error) => finish(error instanceof Error ? error : new Error(String(error))))
    running.once('error', (error) => finish(error instanceof Error ? error : new Error(String(error))))
    running.once('exit', (code) => finish(new Error(code === 0 ? '关系星图工作线程提前结束' : `关系星图工作线程异常退出（code=${code}）`)))
  })
}

/**
 * @param {{
 *   store: import('../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   relations: { list: () => import('../../types/aurabot-mind.d.ts').MindPerson[] },
 * }} deps
 */
export function createPeopleGraph({ store, relations }) {
  const episodeQuery = store.prep(`SELECT json FROM episodes WHERE status = 'live' AND json LIKE '%"who":["%",%'`)
  const versionQuery = store.prep(`SELECT COUNT(*) AS c, COALESCE(MAX(id), 0) AS maxId FROM episodes WHERE status = 'live'`)
  /** @type {{ key: string, at: number, result: PeopleGraphResult } | null} */
  let cache = null
  /** @type {Map<string, Promise<PeopleGraphResult>>} */
  const pending = new Map()
  /** @type {Set<(err: Error) => void>} */
  const activeCancels = new Set()
  let disposed = false

  /** @param {number} limit */
  function snapshot(limit) {
    const people = relations.list().slice(0, limit)
    const ver = versionQuery.get() || { c: 0, maxId: 0 }
    const peopleSig = people.map((p) => `${p.id}:${p.name}:${p.owner ? 1 : 0}:${p.noMemory ? 1 : 0}:${p.lastSeen || 0}:${Number(p.rel?.closeness) || 0}`).join('|')
    const key = `${limit}:${ver.c}:${ver.maxId}:${peopleSig}`
    return { key, people }
  }

  function peopleGraph({ limit = 150 } = {}) {
    const people = relations.list().slice(0, limit)
    const episodeJsons = episodeQuery.all().map((r) => String(r.json || ''))
    return computePeopleGraph({ people, episodeJsons, limit, includeLayout: false })
  }

  /** @param {{ limit?: number, worker?: boolean }} [opts] @returns {Promise<PeopleGraphResult>} */
  async function peopleGraphAsync({ limit = 150, worker = true } = {}) {
    if (disposed) throw new Error('关系星图已关闭')
    const { key, people } = snapshot(limit)
    if (cache && cache.key === key && Date.now() - cache.at < GRAPH_CACHE_TTL_MS) return cache.result
    const inflight = pending.get(key)
    if (inflight) return inflight

    const job = (async () => {
      const episodeJsons = episodeQuery.all().map((r) => String(r.json || ''))
      /** @type {((err: Error) => void) | null} */
      let currentCancel = null
      /** @param {((err: Error) => void) | null} fn */
      const registerCancel = (fn) => {
        if (currentCancel) activeCancels.delete(currentCancel)
        currentCancel = fn
        if (fn) activeCancels.add(fn)
      }
      const result = worker
        ? await runGraphWorker({ people, episodeJsons, limit, includeLayout: true }, registerCancel)
        : computePeopleGraph({ people, episodeJsons, limit, includeLayout: true })
      if (!disposed) cache = { key, at: Date.now(), result }
      return result
    })().finally(() => {
      pending.delete(key)
    })

    pending.set(key, job)
    return job
  }

  function dispose() {
    disposed = true
    cache = null
    const cancels = Array.from(activeCancels)
    activeCancels.clear()
    for (const cancel of cancels) cancel(new Error('关系星图已关闭'))
  }

  return { peopleGraph, peopleGraphAsync, dispose }
}
