// 三套 DSH Profile（desktop / web / headless）启动、路由注册与卸载生命周期兼容性测试。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createFakeDsh } from './helpers/fake-dsh.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CORDIS_ENTRY = '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai/cordis/lib/index.js'
const hasRealCordis = existsSync(CORDIS_ENTRY)

function makeStrictProfileContext({ baseFake, injectList, hasWebServer = false, hasWorkspaceRegistry = false }) {
  const allowed = new Set(injectList)
  const injectedFibers = []
  const localDisposers = []
  const localProvided = new Map()
  const services = new Map([
    ['agents', baseFake.ctx.agents],
    ['sessions', baseFake.ctx.sessions],
    ['timer', { interval: baseFake.ctx.interval }],
    ['attachments', baseFake.ctx.attachments],
    ['systemPrompt', baseFake.ctx.systemPrompt],
    ['llm', baseFake.ctx.llm],
    ['tools', baseFake.ctx.tools],
  ])
  if (hasWebServer) services.set('webServer', baseFake.ctx.webServer)
  if (hasWorkspaceRegistry) services.set('workspaceRegistry', baseFake.ctx.workspaceRegistry)

  const makeScopedCtx = (scopeAllowed) => {
    const core = {
      logger: baseFake.ctx.logger,
      effect(fn) {
        const d = fn()
        if (typeof d === 'function') localDisposers.push(d)
      },
      on: (...a) => baseFake.ctx.on(...a),
      interval: (...a) => baseFake.ctx.interval(...a),
      provide(name, val) {
        localProvided.set(name, val)
        localDisposers.push(() => localProvided.delete(name))
      },
      get(name) {
        return services.get(name) ?? baseFake.ctx.services?.[name] ?? localProvided.get(name)
      },
      inject(deps, cb) {
        const nextAllowed = new Set([...scopeAllowed, ...deps])
        const scoped = makeScopedCtx(nextAllowed)
        const ready = () => deps.every((d) => services.has(d))
        const fiber = { deps, cb, scoped, active: false }
        injectedFibers.push(fiber)
        if (ready()) {
          fiber.active = true
          cb(scoped)
        }
        return () => { fiber.active = false }
      },
    }
    return new Proxy(core, {
      get(target, prop, receiver) {
        if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver)
        if (typeof prop !== 'string') return undefined
        if (!scopeAllowed.has(prop)) {
          throw new Error(`cannot get property "${prop}" without inject`)
        }
        return services.get(prop)
      },
    })
  }

  return {
    ctx: makeScopedCtx(allowed),
    services,
    localProvided,
    provideService(name, val) {
      services.set(name, val)
      for (const fiber of injectedFibers) {
        if (!fiber.active && fiber.deps.every((d) => services.has(d))) {
          fiber.active = true
          fiber.cb(fiber.scoped)
        }
      }
    },
    dispose() {
      for (const d of localDisposers.splice(0).reverse()) {
        try { d() } catch {}
      }
      baseFake.dispose()
    },
  }
}

function withTempEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-profile-'))
  const origData = process.env.AURABOT_DATA_DIR
  const origTrash = process.env.AURABOT_TRASH_DIR
  const origWs = process.env.AURABOT_WORKSPACE
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_TRASH_DIR = join(dir, 'trash')
  process.env.AURABOT_WORKSPACE = join(dir, 'ws')
  mkdirSync(join(dir, 'ws'), { recursive: true })
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    enabled: false, dryRun: true, setupDone: true, botQQ: '2', ownerQQ: '1',
    snowluma: { autoStart: false, autoAttach: false },
  }))
  t.after(() => {
    if (origData === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = origData
    if (origTrash === undefined) delete process.env.AURABOT_TRASH_DIR
    else process.env.AURABOT_TRASH_DIR = origTrash
    if (origWs === undefined) delete process.env.AURABOT_WORKSPACE
    else process.env.AURABOT_WORKSPACE = origWs
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('inject 声明不包含仅 Web/桌面存在的 webServer 与 workspaceRegistry', async () => {
  const host = await import(`${ROOT}/src/host.js`)
  assert.ok(!host.inject.includes('webServer'), 'webServer 不能作为硬依赖阻断 headless')
  assert.ok(!host.inject.includes('workspaceRegistry'), 'workspaceRegistry 不能作为硬依赖阻断 headless')
  for (const baseSvc of ['agents', 'sessions', 'timer', 'attachments', 'systemPrompt', 'llm', 'tools']) {
    assert.ok(host.inject.includes(baseSvc), `核心基础服务 ${baseSvc} 应在 inject 中`)
  }
})

test('headless profile（无 webServer / workspaceRegistry）：干净启动、核心服务可用、干净卸载', async (t) => {
  withTempEnv(t)
  const host = await import(`${ROOT}/src/host.js`)
  const baseFake = createFakeDsh({ brain: async () => '好' })
  const harness = makeStrictProfileContext({
    baseFake,
    injectList: host.inject,
    hasWebServer: false,
    hasWorkspaceRegistry: false,
  })
  const api = host.apply(harness.ctx)
  try {
    assert.equal(baseFake.routes.size, 0, 'headless 下不应注册 webServer 路由')
    assert.ok(baseFake.variables.has('aurabot_persona'), '提示词变量应正常注册')
    assert.ok(harness.localProvided.has('aurabot'), 'bridge 对外 aurabot 服务应正常提供')
    assert.ok(api?.hub && api?.modules && api?.getConfig, '核心返回对象完整')
    await api.ready
  } finally {
    harness.dispose()
  }
})

test('desktop / web profile（含 webServer / workspaceRegistry）：路由完整注册且卸载清空', async (t) => {
  withTempEnv(t)
  const host = await import(`${ROOT}/src/host.js`)
  const baseFake = createFakeDsh({ brain: async () => '好' })
  const harness = makeStrictProfileContext({
    baseFake,
    injectList: host.inject,
    hasWebServer: true,
    hasWorkspaceRegistry: true,
  })
  const api = host.apply(harness.ctx)
  try {
    assert.ok(baseFake.routes.size > 100, `desktop/web 应注册完整路由，实际 ${baseFake.routes.size}`)
    assert.ok(baseFake.routes.has('/aurabot/api/state'), '/aurabot/api/state 路由应存在')
    const stateRes = await baseFake.call('/state')
    assert.equal(stateRes.status, 200)
    assert.equal(stateRes.json().ok, true)
    await api.ready
  } finally {
    harness.dispose()
  }
  assert.equal(baseFake.routes.size, 0, '卸载后 webServer 路由应全部释放')
})

test('延迟挂载 webServer：先 headless 启动、后提供 webServer 时自动补挂面板路由', async (t) => {
  withTempEnv(t)
  const host = await import(`${ROOT}/src/host.js`)
  const baseFake = createFakeDsh({ brain: async () => '好' })
  const harness = makeStrictProfileContext({
    baseFake,
    injectList: host.inject,
    hasWebServer: false,
    hasWorkspaceRegistry: false,
  })
  const api = host.apply(harness.ctx)
  try {
    assert.equal(baseFake.routes.size, 0)
    harness.provideService('webServer', baseFake.ctx.webServer)
    assert.ok(baseFake.routes.has('/aurabot/api/state'), 'webServer 就绪后应自动注册面板路由')
    await api.ready
  } finally {
    harness.dispose()
  }
})

test('headless 下调用 ensureWorkspace 不触发 without inject，而是抛出明确的能力缺失提示', async (t) => {
  withTempEnv(t)
  const { createWorkspaceHelpers } = await import(`${ROOT}/src/chat/workspace.js`)
  const baseFake = createFakeDsh({ brain: async () => '好' })
  const harness = makeStrictProfileContext({
    baseFake,
    injectList: ['agents', 'sessions', 'timer', 'attachments', 'systemPrompt', 'llm', 'tools'],
    hasWebServer: false,
    hasWorkspaceRegistry: false,
  })
  try {
    const ws = createWorkspaceHelpers({
      channels: { platforms: () => ['qq'], get: () => null },
      chatInfo: () => ({}),
      dsh: harness.ctx,
      getConfig: () => ({}),
      groupKey: (x) => x,
      groupNames: new Map(),
      log: { info() {}, debug() {}, warn() {} },
      mkdirSync,
      ownerLabel: () => '管理员',
      parseChat: () => ({ platform: 'qq', kind: 'private', id: '1' }),
      workspaceDirOf: () => '/tmp/aurabot-p0-ws-unused',
      workspaceTitleOf: () => 'Aurabot · QQ',
    })
    await assert.rejects(() => ws.ensureWorkspace('qq'), /宿主没有 workspaceRegistry/)
  } finally {
    harness.dispose()
  }
})

test('真实 @deepseek-ai/cordis 运行时：headless 激活不阻塞，补供 webServer 后路由就绪且可干净卸载', { skip: !hasRealCordis && '未安装 DSH App' }, async (t) => {
  withTempEnv(t)
  const { Context } = await import(pathToFileURL(CORDIS_ENTRY).href)
  const host = await import(`${ROOT}/src/host.js`)
  const baseFake = createFakeDsh({ brain: async () => '好' })
  const root = new Context()
  root.provide('agents', baseFake.ctx.agents)
  root.provide('sessions', baseFake.ctx.sessions)
  root.provide('timer', { interval: baseFake.ctx.interval })
  root.provide('attachments', baseFake.ctx.attachments)
  root.provide('systemPrompt', baseFake.ctx.systemPrompt)
  root.provide('llm', baseFake.ctx.llm)
  root.provide('tools', baseFake.ctx.tools)
  root.mixin('timer', ['interval'])

  const fiber = root.plugin(host)
  try {
    await fiber
    assert.equal(baseFake.routes.size, 0, '真实 Cordis headless 模式下不应阻塞启动且不注册路由')
    assert.ok(root.get('aurabot'), '真实 Cordis headless 下 bridge 服务应已提供')

    root.provide('webServer', baseFake.ctx.webServer)
    await new Promise((r) => setTimeout(r, 30))
    assert.ok(baseFake.routes.has('/aurabot/api/state'), '真实 Cordis 提供 webServer 后面板路由自动激活')
  } finally {
    await fiber.dispose()
    baseFake.dispose()
  }
  assert.equal(baseFake.routes.size, 0, '真实 Cordis 卸载后路由全部释放')
})
