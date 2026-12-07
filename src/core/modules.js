// 模块内核：管理内置和用户功能的生命周期。用户模块放数据目录 modules/（升级不会动）。
//
// - 每个模块能单独开关；自己写的模块和内置的同名，就替换掉内置的
// - 模块之间用 api.use('模块id') 拿对方导出的东西，用的时候再拿（对方被关了、换了也不会拿到旧的）
// - 模块注册的工具、上下文、命令、定时任务、面板接口都记在模块名下，关掉 / 重新加载时一起撤掉
// - 一个模块出错只影响它自己：启动失败记下原因，其他照常跑
// - 自己写的模块保存就生效（按修改时间重新加载），不用重启 DSH
//
// 接口说明给写模块的人看：src/modules/API.md（每次启动复制到数据目录 modules/ 里）。

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative, sep } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { dataDir } from './store.js'
import { defineTool } from './tools.js'
import { createModuleState } from './module-state.js'
import { createModulePanel } from './module-panel.js'
import { createModuleApi } from './module-api.js'
import { createModuleRegistry } from './module-registry.js'
import { createModuleLoader } from './module-loader.js'
export { rewriteImports, scopeCoreForModule, lazyProxy } from './module-code.js'

/** 扩展接口版本：只加不改。哪天不得不改已有的东西才升到 2，并在更新说明里写清楚怎么迁移。 */
export const API_VERSION = 1
export const MIN_API_VERSION = 1

const SRC = fileURLToPath(new URL('../', import.meta.url)) // 插件的 src/
const BUILTIN_DIR = join(SRC, 'modules')
/** 内置模块目录（社区安装时判断会不会替换内置用）。 */
export const builtinDir = () => BUILTIN_DIR
const ID_RE = /^[a-z][a-z0-9-]{1,39}$/
const ENTRY = ['index.mjs', 'index.js']
const DOC = 'API.md'
const TYPES = 'aurabot.d.ts'
export const userDir = () => dataDir('modules')

/** 内部源码全部按「相对 src 的路径」开放出来：lib('features/memory.js') → 那个文件导出的全部东西。 */
const libCache = new Map()
export async function loadLib() {
  if (libCache.size) return libCache
  /** @type {string[]} */
  const files = []
  /** @param {string} d */
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name)
      if (e.isDirectory()) { if (!['templates', 'separator', '_template'].includes(e.name)) walk(full) }
      else if (e.name.endsWith('.js')) files.push(full)
    }
  }
  walk(SRC)
  for (const f of files) {
    const key = relative(SRC, f).split(sep).join('/')
    try { libCache.set(key, await import(pathToFileURL(f).href)) } catch {}
  }
  return libCache
}
/** @param {string} key */
export function lib(key) {
  const k = String(key || '').replace(/^\.?\/?(src\/)?/, '')
  const hit = libCache.get(k) || libCache.get(k + '.js')
  if (!hit) throw new Error(`没有 ${key} 这个内部文件（看 API.md 的「内部源码」一节）`)
  return hit
}
export const libKeys = () => [...libCache.keys()].sort()

// 加载自己写的模块时跳过的目录：依赖、加载快照、版本库
const SKIP_DIRS = new Set(['node_modules', '.aurabot-cache', '.git'])
const SNAP = '.aurabot-cache'

/** 模块文件夹里所有文件（含子目录，不含依赖和快照）。 @param {string} dir @param {string} [base] @param {string[]} [out] */
function filesOf(dir, base = dir, out = []) {
  let list = []
  try { list = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of list) {
    const full = join(dir, e.name)
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) filesOf(full, base, out) }
    else if (e.isFile()) out.push(relative(base, full))
  }
  return out
}

/** 模块的「版本戳」：任何文件改了、加了、删了都会变。 @param {string} dir */
function stampOf(dir) {
  const h = createHash('sha256')
  for (const f of filesOf(dir).sort()) {
    if (f === '.complete') continue
    h.update(relative(dir, join(dir, f)))
    h.update('\0')
    try { h.update(readFileSync(join(dir, f))) } catch { h.update('missing') }
    h.update('\0')
  }
  return h.digest('hex')
}
/** @param {string} dir */
const entryOf = (dir) => ENTRY.map((n) => join(dir, n)).find((p) => existsSync(p)) || ''

/** 数据目录 modules/ 里有哪些模块（目录名以 _ 或 . 开头的跳过）：[{ id, dir, file }] */
export function scanUser() {
  /** @type {Array<{ id: string, dir: string, file: string }>} */
  const out = []
  let names = []
  try { names = readdirSync(userDir(), { withFileTypes: true }) } catch { return out }
  for (const e of names) {
    if (!e.isDirectory() || /^[_.]/.test(e.name)) continue
    const dir = join(userDir(), e.name)
    const file = entryOf(dir)
    if (file) out.push({ id: e.name, dir, file })
  }
  return out
}

/** 检查模块定义，返回出错原因（没问题返回空串）。 @param {unknown} def @param {string} [id] */
export function checkDef(def, id) {
  if (!def || typeof def !== 'object') return '入口文件要 export default 一个对象（看 API.md）'
  const d = /** @type {Record<string, unknown>} */ (def)
  if (typeof d.setup !== 'function') return '模块里没有 setup(api) 函数'
  if (!ID_RE.test(String(d.id || ''))) return `模块 id「${d.id ?? ''}」不对：小写字母开头，只能有小写字母、数字和 -，2~40 个字`
  if (id && d.id !== id) return `模块 id「${d.id}」要和文件夹名「${id}」一样`
  const want = Number(d.api ?? 1)
  if (want > API_VERSION) return `这个模块要扩展接口 v${want}，现在的插件只有 v${API_VERSION}，先更新插件`
  if (want < MIN_API_VERSION) return `这个模块是按扩展接口 v${want} 写的，现在最低支持 v${MIN_API_VERSION}，按更新说明改一下`
  return ''
}

/**
 * @typedef {Record<string, unknown>} ModDynRec
 * @typedef {import('./module-state.js').ModuleDef} ModuleDef
 * @param {object} o
 * @param {ModDynRec} o.ctx        DSH 给插件的 ctx
 * @param {ModDynRec & { channels?: { of?: (ref: string) => unknown, get?: (p: string) => unknown, features?: (ref: string) => ModDynRec | null, can?: (ref: string, cap: string) => boolean, require?: (ref: string, cap: string, reason?: string) => unknown }, bridge?: { refresh?: () => void }, mindFor?: (id: string, source: string) => (ModDynRec & { offer: (a: unknown) => () => void }) | null, hub: { deliver: (chatId: string, text: string) => Promise<unknown>, sendBackground?: (chatId: string, segs: unknown[], note?: string) => Promise<unknown>, sendText: (chatId: string, text: string, replyTo?: unknown) => Promise<unknown>, sendImage: (chatId: string, src: unknown) => Promise<unknown>, sendSegments: (chatId: string, segs: unknown[], note?: string) => Promise<unknown>, sendFile: (chatId: string, file: unknown, name?: unknown) => Promise<unknown>, sendVoiceFile: (chatId: string, file: unknown, note?: string) => Promise<unknown>, runSystemTurn: (id: string, title: string, prompt: string, opts?: ModDynRec) => Promise<unknown> }, ask: (opts: ModDynRec) => Promise<unknown>, onebot: { call: (action: string, params?: unknown, opts?: unknown) => Promise<unknown> } }} o.core
 * @param {() => ModDynRec} o.getConfig
 * @param {(cfg: ModDynRec) => void} o.setConfig
 * @param {import('../../types/aurabot-core.d.ts').LoggerFactory} o.logger
 * @param {string} o.version     插件版本
 * @param {ModuleDef[]} o.builtins  内置模块定义（按启动顺序）
 */
export function createModules({ ctx, core, getConfig, setConfig, logger, version, builtins }) {
  const log = logger.child('modules')
  const builtinDefs = new Map(builtins.map((d) => [d.id, d]))
  const state = createModuleState()
  const { live, routes, listeners } = state
  /** @type {(id: string, label: string, error: Error) => void} */
  let note = () => {}
  let isLoaderDisposed = () => false
  const panel = createModulePanel({
    state, isDisposed: () => isLoaderDisposed(), note: (id, label, err) => note(id, label, err), log, getConfig,
    builtinDefs, exportsOf: (id) => exportsOf(id), status: () => status(),
    ID_RE, BUILTIN_DIR,
  })
  const { emit, claim, filter, filterSync, buildTools, contextFor, rules, commands, dshTools, builtinOff, handle, panelSource, publicHandle } = panel

  /** @param {string} id */
  const modCfg = (id) => {
    const mods = getConfig().modules
    const m = mods && typeof mods === 'object' ? /** @type {ModDynRec} */ (mods)[id] : null
    return m && typeof m === 'object' ? /** @type {ModDynRec} */ (m) : {}
  }
  /** @param {string} id */
  const isEnabled = (id) => modCfg(id).enabled !== false
  const isUserOn = () => !getConfig().safeMode
  /** @param {string} id */
  const routesAtRoot = (id) => builtinDefs.has(id)

  const apiKit = createModuleApi({
    state, isDisposed: () => isLoaderDisposed(), logger, getConfig, setConfig, version, API_VERSION,
    BUILTIN_DIR, core, ctx, lib, defineTool, routesAtRoot, emit,
    cleanup: (/** @type {() => unknown} */ fn) => cleanup(fn),
  })
  note = apiKit.note
  const { makeApi, exportsOf } = apiKit
  const registry = createModuleRegistry({
    state, builtinDefs, getConfig, setConfig, version, API_VERSION, ID_RE, BUILTIN_DIR, SRC,
    DOC, TYPES, userDir, libKeys, scanUser, routesAtRoot, modCfg,
  })
  const { capabilitiesOf, status, installDocs, create, fork, promptFor } = registry
  /** @param {{ platforms?: unknown }} def */
  const platformAllowed = (def) => {
    const wanted = Array.isArray(def?.platforms) ? def.platforms.filter(Boolean) : []
    if (!wanted.length) return true
    if (!core?.channels?.get) return true
    const cfg = getConfig()
    const platforms = cfg?.platforms && typeof cfg.platforms === 'object' ? /** @type {Record<string, ModDynRec>} */ (cfg.platforms) : {}
    return wanted.some((p) => Boolean(core.channels?.get?.(String(p))) && platforms[String(p)]?.enabled !== false)
  }
  const loader = createModuleLoader({
    state, builtinDefs, builtins, getConfig, setConfig, version, API_VERSION, SRC,
    makeApi, exportsOf, emit, cleanup, installDocs, status, publicHandle, log, modCfg,
    isEnabled, isUserOn, scanUser, checkDef, stampOf, filesOf, SNAP, loadLib, lib, platformAllowed,
    refreshBridge: () => core.bridge?.refresh?.(),
  })
  isLoaderDisposed = loader.isDisposed
  const { boot, sync, reload, stop, dispose } = loader

  /** 卸载接口保持同步；模块自己的同步 / 异步收尾失败只记日志。 @param {() => unknown} fn */
  function cleanup(fn) {
    /** @param {unknown} error */
    const failed = (error) => log.warn('模块清理失败：', error instanceof Error ? error.message : String(error))
    try { Promise.resolve(fn()).catch(failed) } catch (error) { failed(error) }
  }

  return {
    boot, sync, reload, stop, dispose, status, create, fork, promptFor, panelSource,
    use: exportsOf, has: (/** @type {string} */ id) => live.has(id), running: (/** @type {string} */ id) => live.get(id)?.source || null, generation: () => state.generation,
    capabilitiesOf,
    emit, claim, filter, filterSync, buildTools,
    listen: (/** @type {string} */ event, /** @type {(...a: unknown[]) => unknown} */ fn) => {
      const item = { id: '@core', fn }
      listeners.set(event, [...(listeners.get(event) || []), item])
      return () => listeners.set(event, (listeners.get(event) || []).filter((x) => x !== item))
    },
    contextFor, rules, commands, dshTools, builtinOff, handle,
    hasRoute: (/** @type {string} */ path) => routes.has(path),
    routeAccess: (/** @type {string} */ path) => routes.get(path)?.access || null,
    dir: userDir,
  }
}

