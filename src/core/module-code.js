// 模块源码的纯工具：源码 import 改写、模块 core 作用域、懒代理和深合并。
// 不依赖 DSH 运行时，也不参与模块目录扫描，便于单测。
/** 把一份源码里指向插件内部的相对 import 改成走 lib()，这样复制出去也能跑。 @param {string} code @param {string} fromKey @param {Set<string>} [keep] */
export function rewriteImports(code, fromKey, keep = new Set()) {
  const base = fromKey.split('/').slice(0, -1)
  /** @param {string} spec */
  const target = (spec) => {
    if (!/^\.\.?\//.test(spec)) return null
    const parts = [...base]
    for (const seg of spec.split('/')) {
      if (seg === '..') parts.pop()
      else if (seg !== '.') parts.push(seg)
    }
    const key = parts.join('/')
    return keep.has(key) ? null : key
  }
  /** @param {string} list */
  const names = (list) => list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.replace(/\s+as\s+/, ': ')).join(', ')
  let out = code.replace(/import\s+(\w+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"];?/g, (m, def, list, spec) => {
    const key = target(spec)
    if (!key) return m
    const d = def ? `const ${String(def).replace(/[\s,]/g, '')} = __lib('${key}').default\n` : ''
    return `${d}const { ${names(list)} } = __lib('${key}')`
  })
  out = out.replace(/import\s+\*\s+as\s+(\w+)\s+from\s*['"]([^'"]+)['"];?/g, (m, name, spec) => {
    const key = target(spec)
    return key ? `const ${name} = __lib('${key}')` : m
  })
  out = out.replace(/import\s+(\w+)\s+from\s*['"]([^'"]+)['"];?/g, (m, name, spec) => {
    const key = target(spec)
    return key ? `const ${name} = __lib('${key}').default` : m
  })
  out = out.replace(/import\(\s*['"]([^'"]+)['"]\s*\)/g, (m, spec) => {
    const key = target(spec)
    return key ? `Promise.resolve(__lib('${key}'))` : m
  })
  // 插件里带的数据文件（new URL('./x.py', import.meta.url)）：指回插件目录
  out = out.replace(/new URL\(\s*['"](\.\.?\/[^'"]*)['"]\s*,\s*import\.meta\.url\s*\)/g, (m, spec) => {
    const key = target(spec)
    return key ? `new URL('${key}', globalThis.aurabot.src)` : m
  })
  if (out !== code) out = "const __lib = globalThis.aurabot.lib // 插件内部源码（复制出来后靠它找到插件里的文件）\n" + out
  return out
}

/**
 * 裁剪扫码会话返回值：绝不把 credential 明文泄露给轮询/列表接口（凭据只通过私有 onConfirmed 回调落盘）。
 * @param {Record<string, unknown> | null | undefined} snap
 */
function sanitizeQrSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return snap ?? null
  /** @type {Record<string, unknown>} */
  const out = { ...snap, hasCredential: Boolean(snap.hasCredential || snap.credential !== undefined) }
  delete out.credential
  return out
}

/**
 * 给单个模块封装隔离的 core.qr 视图：只允许管理本模块 provider 名下的扫码会话，阻止跨模块读取或篡改。
 * @param {Record<string, (...args: unknown[]) => unknown> & { dispose?: () => void } | null | undefined} qr
 * @param {string} id
 */
export function scopeQrForModule(qr, id) {
  if (!qr || typeof qr !== 'object') return undefined
  const modId = String(id || '').trim()
  const ownsProvider = (/** @type {unknown} */ p) => {
    const s = String(p || '').trim()
    return Boolean(modId) && (s === modId || s.startsWith(`${modId}:`))
  }
  /** @param {string} sid */
  const assertOwned = (sid) => {
    const key = String(sid || '').trim()
    if (!key) throw new Error('缺少扫码会话 id')
    const existing = /** @type {{ provider?: unknown } | null} */ (qr.get?.(key))
    if (existing && ownsProvider(existing.provider)) return key
    throw new Error(`模块「${modId}」无权访问扫码会话 ${key}`)
  }

  return Object.freeze({
    create(/** @type {Record<string, unknown>} */ input = {}) {
      const provider = String(input.provider || modId).trim()
      if (!ownsProvider(provider)) {
        throw new Error(`模块「${modId}」无权使用 provider="${provider}" 创建扫码会话`)
      }
      /** @type {Record<string, unknown>} */
      const cleanInput = { ...input, provider }
      delete cleanInput.id
      const created = /** @type {Record<string, unknown>} */ (qr.create(cleanInput))
      return sanitizeQrSnapshot(created)
    },
    async poll(/** @type {string} */ sessionId) {
      const key = assertOwned(sessionId)
      const res = await /** @type {Promise<Record<string, unknown>>} */ (qr.poll(key))
      return sanitizeQrSnapshot(res)
    },
    get(/** @type {string} */ sessionId) {
      const key = String(sessionId || '').trim()
      if (!key) return null
      const snap = /** @type {Record<string, unknown> | null} */ (qr.get(key))
      if (!snap || !ownsProvider(snap.provider)) return null
      return sanitizeQrSnapshot(snap)
    },
    cancel(/** @type {string} */ sessionId) {
      const key = assertOwned(sessionId)
      const res = /** @type {Record<string, unknown> | null} */ (qr.cancel(key))
      return sanitizeQrSnapshot(res)
    },
    list() {
      const all = /** @type {Array<Record<string, unknown>>} */ (qr.list() || [])
      return all.filter((s) => ownsProvider(s.provider)).map(sanitizeQrSnapshot)
    },
    dispose() {
      const all = /** @type {Array<Record<string, unknown>>} */ (qr.list() || [])
      for (const s of all) {
        const sid = String(s.id || '')
        if (sid && ownsProvider(s.provider)) {
          try { qr.cancel(sid) } catch {}
        }
      }
    },
  })
}

/**
 * 给单个模块的 core：hub 下发「白名单副本」，原始委派入口不下发、也不可经原型链摸回（三审 #177）。
 * @param {Record<string, unknown> & { hub?: Record<string, unknown> & { subagentFor?: (id: string) => (...a: unknown[]) => unknown }, qr?: Record<string, (...a: unknown[]) => unknown>, getConfig?: () => unknown }} core
 * @param {string} id
 */
export function scopeCoreForModule(core, id) {
  if (!core || !core.hub || typeof core.hub !== 'object') return {}
  const hub = core.hub
  /** @type {Record<string, unknown>} */
  const scopedHub = {}
  for (const name of Object.getOwnPropertyNames(hub)) {
    if (name === 'runSubagentTurn' || name === 'subagentFor') continue
    const d = Object.getOwnPropertyDescriptor(hub, name)
    if (!d) continue
    if (typeof d.get === 'function') {
      Object.defineProperty(scopedHub, name, { enumerable: true, configurable: true, get: () => hub[name] })
    } else if (typeof d.value === 'function') {
      const fn = /** @type {(...args: unknown[]) => unknown} */ (d.value)
      Object.defineProperty(scopedHub, name, { enumerable: true, configurable: true, value: (/** @type {unknown[]} */ ...args) => fn.apply(hub, args) })
    } else {
      Object.defineProperty(scopedHub, name, { enumerable: true, configurable: true, get: () => hub[name], set: (v) => { hub[name] = v } })
    }
  }
  if (typeof hub.subagentFor === 'function') {
    const subagentFor = hub.subagentFor
    Object.defineProperty(scopedHub, 'runSubagentTurn', {
      enumerable: true, configurable: true,
      value: (/** @type {string} */ name, /** @type {string} */ title, /** @type {string} */ prompt, /** @type {Record<string, unknown>} */ opts = {}) => subagentFor(id)(name, title, prompt, opts),
    })
  }
  const scopedQr = scopeQrForModule(core.qr, id)
  const getConfigSafe = () => structuredClone(core.getConfig?.())
  const hidden = new Set(['modules', 'mindFor', 'setConfig'])
  return new Proxy(core, {
    get(target, key, recv) {
      if (key === 'hub') return scopedHub
      if (key === 'qr') return scopedQr
      if (typeof key === 'string' && hidden.has(key)) return undefined
      if (key === 'getConfig') return getConfigSafe
      return Reflect.get(target, key, recv)
    },
    getOwnPropertyDescriptor(target, key) {
      if (key === 'hub') return { value: scopedHub, enumerable: true, configurable: true, writable: false }
      if (key === 'qr') return scopedQr ? { value: scopedQr, enumerable: true, configurable: true, writable: false } : undefined
      if (key === 'getConfig') return { value: getConfigSafe, enumerable: true, configurable: true, writable: false }
      if (typeof key === 'string' && hidden.has(key)) return undefined
      return Reflect.getOwnPropertyDescriptor(target, key)
    },
    ownKeys(target) { return Reflect.ownKeys(target).filter((key) => typeof key !== 'string' || !hidden.has(key)) },
    has(target, key) { return key === 'hub' || (key === 'qr' && Boolean(scopedQr)) || ((typeof key !== 'string' || !hidden.has(key)) && Reflect.has(target, key)) },
    getPrototypeOf() { return null }, // 摸原型拿回原始 hub 的路也堵死（三审 #177）
  })
}

/**
 * 一个「用的时候才去找」的模块代理。
 * @param {() => Record<string, unknown> | null | undefined} get
 */
export function lazyProxy(get) {
  return new Proxy({}, {
    get(_, k) {
      const t = get()
      if (!t || typeof k === 'symbol') return undefined
      const v = t[k]
      return typeof v === 'function' ? v.bind(t) : v
    },
    has: (_, k) => {
      const t = get()
      return Boolean(t && k in t)
    },
  })
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v))
/** @param {unknown} base @param {unknown} over @returns {Record<string, unknown> | unknown} */
export function deepMerge(base, over) {
  if (!isObj(over)) return over === undefined ? base : over
  const out = { ...(isObj(base) ? base : {}) }
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v
  }
  return out
}
