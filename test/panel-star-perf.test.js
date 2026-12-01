import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Script } from 'node:vm'
import { createMindAdapter } from '../src/mind-adapter/index.js'
import { registerPanelCoreRoutes } from '../src/features/panel-routes.js'
import { registerMindRoutes } from '../src/features/mind-routes.js'

function setupPanelVm({ sessionStore = new Map(), timers = [], fetchImpl } = {}) {
  const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
  let loader
  const storage = {
    getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
    setItem: (k, v) => { sessionStore.set(k, String(v)) },
    removeItem: (k) => { sessionStore.delete(k) },
  }
  const clearedTimers = []
  let nextTimerId = 1
  const sandbox = {
    window: { innerWidth: 1200, __ModuleLoader__: { load: (v) => { loader = v } }, addEventListener() {}, removeEventListener() {} },
    document: { hidden: false, addEventListener() {}, removeEventListener() {}, getElementById: () => null, createElement: () => ({ dataset: {}, textContent: '' }), head: { appendChild() {} } },
    navigator: { platform: 'MacIntel' },
    localStorage: storage,
    sessionStorage: storage,
    fetch: fetchImpl || (async () => ({ json: async () => ({ ok: true }) })),
    AbortController,
    setTimeout: (fn, ms) => {
      const id = nextTimerId++
      timers.push({ id, fn, ms, type: 'timeout', cleared: false })
      return id
    },
    clearTimeout: (id) => {
      clearedTimers.push(id)
      const hit = timers.find((t) => t.id === id)
      if (hit) hit.cleared = true
    },
    setInterval: (fn, ms) => {
      const id = nextTimerId++
      timers.push({ id, fn, ms, type: 'interval', cleared: false })
      return id
    },
    clearInterval: (id) => {
      clearedTimers.push(id)
      const hit = timers.find((t) => t.id === id)
      if (hit) hit.cleared = true
    },
  }
  new Script(source).runInNewContext(sandbox)

  let hook = 0
  const slots = []
  const effects = []
  const React = {
    Component: class {},
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => {
      const i = hook++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (v) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }]
    },
    useRef: (initial) => {
      const i = hook++
      if (!(i in slots)) slots[i] = { current: initial }
      return slots[i]
    },
    useEffect: (fn, deps) => {
      const i = hook++
      const prev = slots[i]
      const changed = !prev || !deps || deps.length !== prev.deps?.length || deps.some((d, k) => d !== prev.deps[k])
      if (changed) {
        slots[i] = { deps }
        effects.push(fn)
      }
    },
    useCallback: (fn) => fn,
    useMemo: (fn, deps) => {
      const i = hook++
      const prev = slots[i]
      const changed = !prev || !deps || deps.length !== prev.deps?.length || deps.some((d, k) => d !== prev.deps[k])
      if (changed) slots[i] = { deps, value: fn() }
      return slots[i].value
    },
    useId: () => 'id',
  }
  const primitives = { Button: 'dsh-button', Switch: 'dsh-switch', Toast: 'dsh-toast', writeClipboard: async () => {}, isDarwinDesktop: () => true }
  const panel = loader.factory((name) => (name === 'react' ? React : primitives)).__panelTest
  const render = (component, props) => {
    hook = 0
    effects.length = 0
    const tree = component(props)
    const cleanups = effects.map((fn) => fn()).filter((c) => typeof c === 'function')
    return { tree, cleanups }
  }
  return { panel, render, slots, storage, clearedTimers }
}

test('peopleGraphAsync 在 worker_threads 异步计算星图与布局，缓存命中且数据变化即失效', async (t) => {
  const a = createMindAdapter({ memoryDb: true, getConfig: () => ({ ownerQQ: '1' }), now: () => Date.UTC(2026, 10, 10), random: () => 0.5, ask: async () => '{"episodes":[]}' })
  t.after(() => a.mind.close())
  const m = a.mind
  for (const [id, name] of [['qq:1', '管理员'], ['qq:2', '小明'], ['qq:3', '小红']]) m.notePerson(id, { name })
  m.memory.insert({ at: Date.UTC(2026, 10, 9), window: 'qq:group:5', gist: '一起聊天', kind: 'event', who: ['qq:2', 'qq:3'] })

  assert.equal(typeof m.peopleGraphAsync, 'function', 'mind 应暴露 peopleGraphAsync')
  const [g1, g2] = await Promise.all([m.peopleGraphAsync(), m.peopleGraphAsync()])
  const sync = m.peopleGraph()
  assert.deepEqual(g1.people, sync.people)
  assert.deepEqual(g1.edges, sync.edges)
  assert.equal(g1, g2, '并发请求应复用同一个 single-flight 计算')
  assert.ok(Array.isArray(g1.layout?.order) && g1.layout.order.length === 3, 'worker 应预计算布局顺序')
  assert.equal(Object.keys(g1.layout?.positions || {}).length, 3, 'worker 应预计算节点坐标')

  const cached = await m.peopleGraphAsync()
  assert.equal(cached, g1, '数据未变时短时间内复用缓存')

  m.memory.insert({ at: Date.UTC(2026, 10, 10), window: 'qq:group:5', gist: '新事件', kind: 'event', who: ['qq:1', 'qq:2'] })
  const updated = await m.peopleGraphAsync()
  assert.notEqual(updated, g1, '新事件写入后缓存应自动失效')
  assert.ok(updated.edges.some((e) => (e.a === 'qq:1' && e.b === 'qq:2') || (e.a === 'qq:2' && e.b === 'qq:1')))

  // /mind/people/graph 路由应使用 peopleGraphAsync
  const routes = new Map()
  registerMindRoutes({
    route: (p, fn) => routes.set(p, fn),
    readBody: async () => ({}),
    query: () => ({}),
    getMind: () => a,
    getConfig: () => ({ ownerQQ: '1' }),
    parsePerson: (id) => ({ platform: 'qq', id: String(id).replace(/^qq:/, '') }),
    legacyPlatform: 'qq',
    hub: { renamePerson: () => {} },
    log: { info() {} },
    localInstaller: { status: () => ({}) },
    readPersona: () => ({}),
    savePersona: () => {},
  })
  const resp = await routes.get('/mind/people/graph')()
  assert.equal(resp.ok, true)
  assert.equal(resp.layout.order.length, 3)
})

test('panel /state 并发单飞合并，保存后立即返回最新状态', async () => {
  const routes = new Map()
  let calls = 0
  let release
  const cfg = { enabled: true, dryRun: false }
  registerPanelCoreRoutes({
    route: (p, fn) => routes.set(p, fn),
    readBody: async () => ({ enabled: false }),
    query: () => ({}),
    getConfig: () => cfg,
    setConfig: (next) => Object.assign(cfg, next),
    overview: async () => {
      calls++
      if (calls === 1) await new Promise((r) => { release = r })
      return { ok: true, config: { ...cfg }, seq: calls }
    },
    usageReport: () => ({}),
    applyPanelSave: async ({ setConfig, getConfig, body }) => { setConfig({ ...getConfig(), ...body }); return { message: '好了' } },
    mergeFromPanel: (c, b) => ({ ...c, ...b }),
    clearReasoningCache() {},
    clearVisionCache() {},
    startWatchdog() {},
    qq: { ready: () => true },
    log: { info() {} },
    mods: { status: () => [] },
    hub: {},
  })

  const p1 = routes.get('/state')()
  const p2 = routes.get('/state')()
  assert.equal(calls, 1, '并发 /state 应合并成同一次 overview 调用')
  release()
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.seq, 1)
  assert.equal(r2.seq, 1)

  const afterSave = await routes.get('/save')({ method: 'POST' })
  assert.equal(afterSave.seq, 2)
  assert.equal(afterSave.config.enabled, false)
})

test('面板 client：短时间重开复用缓存、延迟初次心跳、StarMap 使用预计算布局', async () => {
  const timers = []
  const fetched = []
  const sampleState = {
    ok: true,
    version: '1.7.50',
    apiVersion: 1,
    config: { setupDone: true, enabled: true, debug: false, dryRun: false, persona: { current: 'a' }, model: { provider: '', model: '', vision: 'auto' }, voice: { asr: false }, imageGen: { enabled: false, provider: '', model: '' }, cost: {}, local: {}, modules: {} },
    onebot: { state: 'connected', problem: '', login: { nickname: '大肥鱼' } },
    channels: [{ state: 'connected' }],
    outbox: { count: 0 },
    stats: { received: 3, sent: 2, voice: 1, stickers: 0 },
    personas: [{ id: 'a', name: '大肥鱼' }],
    modules: [],
    sessions: {},
  }
  const sessionStore = new Map()
  const firstVm = setupPanelVm({
    sessionStore,
    timers,
    fetchImpl: async (url) => {
      fetched.push(String(url))
      return { json: async () => sampleState }
    },
  })
  assert.ok(firstVm.panel.PANEL_CACHE, '应暴露 PANEL_CACHE')
  assert.ok(firstVm.panel.AurabotPage, '应暴露 AurabotPage')
  assert.ok(firstVm.panel.StarMap, '应暴露 StarMap')

  // 首次无缓存加载：heartbeat 不会在初始 /state 完成前通过 setInterval 抢跑
  firstVm.render(firstVm.panel.AurabotPage, {})
  assert.equal(timers.filter((t) => t.type === 'interval').length, 0, '不应在初始拉取完成前直接 setInterval 心跳')
  assert.deepEqual(fetched, ['/aurabot/api/state'], '首屏只先发起 /state 核心请求')
  await new Promise((r) => setTimeout(r, 0))
  assert.ok(timers.some((t) => t.type === 'timeout' && t.ms === 5000), '初始 /state 返回后才调度下一次 5000ms 心跳')

  // 写入缓存后短时间重开（模拟新 VM 实例但同一 sessionStorage）：首帧直接出完整内容，不卡骨架屏
  firstVm.panel.PANEL_CACHE.writeState(sampleState, 10_000)
  const reopenVm = setupPanelVm({
    sessionStore,
    timers: [],
    fetchImpl: async () => ({ json: async () => sampleState }),
  })
  const reopenTree = reopenVm.render(reopenVm.panel.AurabotPage, {})
  const treeText = JSON.stringify(reopenTree.tree)
  assert.doesNotMatch(treeText, /正在读取插件状态/, '短时间重开命中缓存时首帧不应退回骨架屏')
  assert.match(treeText, /大肥鱼/)

  // StarMap：直接渲染预计算的 layout 而不出错
  const mapTree = reopenVm.render(reopenVm.panel.StarMap, { onPick() {}, q: '' })
  assert.ok(mapTree.tree)
})
