// 模块内核的面板/事件/工具汇总层：只读 state，不负责启动和停止。
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

/**
 * @param {object} o
 * @param {ReturnType<typeof import('./module-state.js').createModuleState>} o.state
 * @param {() => boolean} o.isDisposed
 * @param {(id:string, label:string, error:Error) => void} o.note
 * @param {{ debug: (...a: unknown[]) => void }} o.log
 * @param {() => object} o.getConfig
 * @param {Map<string, object>} o.builtinDefs
 * @param {(id:string) => unknown} o.exportsOf
 * @param {() => Array<{ id: string, name: unknown, running: unknown }>} o.status
 * @param {RegExp} o.ID_RE
 * @param {string} o.BUILTIN_DIR
 */
export function createModulePanel({ state, isDisposed, note, log, getConfig, builtinDefs, exportsOf, status, ID_RE, BUILTIN_DIR }) {
  const { live, routes, listeners, userSeen } = state

  /** @param {string} event @param {...unknown} args */
  function emit(event, ...args) {
    if (isDisposed()) return
    for (const { fn } of listeners.get(event) || []) {
      try { const r = fn(...args); if (r && typeof r === 'object' && 'catch' in r && typeof r.catch === 'function') r.catch(() => {}) } catch {}
    }
  }
  /** 依次问每个模块，第一个返回真值的接管（收到消息时用）。 @param {string} event @param {...unknown} args */
  async function claim(event, ...args) {
    for (const { fn } of listeners.get(event) || []) {
      try { if (await fn(...args)) return true } catch {}
    }
    return false
  }
  /** 依次让每个模块改写一个值（发回复前用）：返回 undefined 不改，null 拦下。 @template T @param {string} event @param {T} value @param {...unknown} args */
  async function filter(event, value, ...args) {
    /** @type {unknown} */
    let v = value
    for (const { fn } of listeners.get(event) || []) {
      try {
        const r = await fn(v, ...args)
        if (r === null) return null
        if (r !== undefined) v = r
      } catch {}
    }
    return /** @type {T} */ (v)
  }
  /** 同步版（人格、规则、模型选择这些地方不能等）：监听函数返回 Promise 的不算。 @template T @param {string} event @param {T} value @param {...unknown} args */
  function filterSync(event, value, ...args) {
    /** @type {unknown} */
    let v = value
    for (const { fn } of listeners.get(event) || []) {
      try {
        const r = fn(v, ...args)
        if (r && typeof r === 'object' && 'then' in r && typeof r.then === 'function') continue
        if (r === null) return null
        if (r !== undefined) v = r
      } catch {}
    }
    return /** @type {T} */ (v)
  }

  /** @param {unknown} where */
  function buildTools(where) {
    /** @type {Array<{ name: string } & Record<string, unknown>>} */
    const out = []
    const names = new Set()
    for (const rec of live.values()) {
      for (const b of rec.tools) {
        let r
        try { r = typeof b === 'function' ? b(where) : b } catch (error) { note(rec.id, '生成工具', error instanceof Error ? error : new Error(String(error))); continue }
        const list = /** @type {Array<{ name?: string } | null | undefined>} */ ([]).concat(r || [])
        for (const t of list) {
          if (!t || !t.name) continue
          if (names.has(t.name)) { log.debug(`工具 ${t.name} 重名，模块「${rec.id}」的没挂`); continue }
          names.add(t.name)
          out.push(/** @type {{ name: string } & Record<string, unknown>} */ (t))
        }
      }
    }
    return out
  }
  /** @param {unknown} args */
  function contextFor(args) {
    const parts = []
    for (const rec of live.values()) {
      for (const fn of rec.contexts) {
        try { const t = fn(args); if (t) parts.push(String(t)) } catch {}
      }
    }
    return parts.join('\n\n')
  }
  /** @param {string} kind */
  function rules(kind) {
    const out = []
    for (const rec of live.values()) {
      for (const fn of rec.rules) {
        try {
          const t = typeof fn === 'function' ? fn(kind, getConfig()) : fn
          for (const line of [].concat(t || [])) if (line) out.push(String(line))
        } catch {}
      }
    }
    return out
  }
  const commands = () => [...live.values()].flatMap((r) => r.commands)
  const dshTools = () => [...live.values()].flatMap((r) => r.dshTools.map((/** @type {Record<string, unknown>} */ t) => ({ ...t, module: r.id })))
  /** 内置模块里没在跑的（关掉的、被替换的）。 */
  const builtinOff = () => new Set([...builtinDefs.keys()].filter((id) => live.get(id)?.source !== 'builtin'))

  /** @param {string} path @param {unknown} req @param {unknown} res */
  async function handle(path, req, res) {
    const r = routes.get(path)
    if (!r || !live.has(r.id)) return { ok: false, message: '这个功能所在的模块没开（面板「扩展 → 模块管理」里看看）', moduleOff: true }
    return r.handler(req, res)
  }

  /** file 是不是在 root 目录里面（root 自己不算；越过 root 的 ../ 一律不算）。 @param {string} root @param {string} file */
  function inside(root, file) {
    const rel = relative(resolve(root), resolve(file))
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel)
  }

  /**
   * 模块的面板代码（panel.js），面板拿去执行。
   * @param {string} id
   */
  function panelSource(id) {
    const rec = live.get(id)
    if (!rec || !rec.def.panel) return null
    const builtin = rec.source !== 'user'
    const root = builtin
      ? (ID_RE.test(String(id)) ? join(BUILTIN_DIR, id) : '')
      : (rec.dir || userSeen.get(id)?.dir || '')
    if (!root) return null
    const file = resolve(root, typeof rec.def.panel === 'string' ? rec.def.panel : 'panel.js')
    if (!inside(root, file) || !existsSync(file)) return null
    return readFileSync(file, 'utf8')
  }

  const publicHandle = { use: exportsOf, has: (/** @type {string} */ id) => live.has(id), list: () => status().map(({ id, name, running }) => ({ id, name, running })), emit }

  return { emit, claim, filter, filterSync, buildTools, contextFor, rules, commands, dshTools, builtinOff, handle, panelSource, publicHandle }
}
