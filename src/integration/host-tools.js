// 宿主全局工具的发现与探测。
//
// 用于查出宿主根作用域上注册的全局工具清单（供 chat/tool-scope 按会话做白名单收窄，
// 以及面板只读探测接口 /aurabot/api/host/tools 使用）。
//
// 四种发现方式按可靠性排序：
//   1. tools.view(agent).restrictableNames  —— 会话实际可限制的全局工具名（rc.3 有）；
//   2. tools.view(agent).knownNames         —— 同名集合的另一个字段，前一个改名时的备份；
//   3. 用 restrict({ deny: probe }) 触发一次报错，从错误信息里读已知名单（兜底）。
// 全失败时返回 null（未知），由调用方按最小权限（allow 为空）处理。

/** 会话可见的全局工具名探针（故意使用不存在的工具名触发宿主报错回显已知名单）。 */
const PROBE_TOOL = 'aurabot__probe__'

/** 从宿主的报错文案里抠出已知工具名。格式会随宿主版本变，所以这里单独一个函数、单独测。 @param {unknown} message */
export function parseKnownToolNames(message) {
  const text = String(message || '')
  // 宿主（rc.3）原文：tools.restrict() names unknown global tool "x"; known global tools: a, b, c
  const found = /known\s+global\s+tools?\s*[:：]\s*(.+)$/is.exec(text)
  if (!found) return null
  const names = found[1]
    .split(/[,，]/)
    .map((name) => name.trim().replace(/^["'`]|["'`]$/g, ''))
    .filter((name) => name && name !== '(none)' && name !== '（无）')
  return names
}

/**
 * 全局视图探测：不依赖任何会话，直接问宿主「根作用域里有哪些可限制的全局工具」。
 * rc.3 里 `view(undefined)` 就是全局视图；这里只读、不注册任何东西，用来在面板上取证。
 * @param {{ view?: (agent: unknown) => { restrictableNames?: unknown, knownNames?: unknown } | null | undefined } | null | undefined} tools
 */
export function probeGlobalTools(tools) {
  /** @type {{ view: string, restrictableNames: string[] | null, knownNames: string[] | null, error: string }} */
  const out = { view: 'none', restrictableNames: null, knownNames: null, error: '' }
  try {
    const view = tools?.view?.(undefined)
    if (view && typeof view === 'object') {
      out.view = 'ok'
      if (view.restrictableNames instanceof Set) out.restrictableNames = [...view.restrictableNames].sort()
      if (view.knownNames instanceof Set) out.knownNames = [...view.knownNames].sort()
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    out.error = msg.slice(0, 160)
  }
  return out
}

/**
 * @typedef {{ ctx?: { tools?: {
 *   view?: (agent: unknown) => { restrictableNames?: unknown, knownNames?: unknown } | null | undefined,
 *   restrict?: (spec: { deny: string[] }) => (() => void) | unknown,
 * } } }} HostAgentLike
 */

/**
 * 发现路径的统一实现，附带「命中哪一条」。
 * @param {HostAgentLike | null | undefined} agent
 * @param {{ log?: { debug?: (msg: string) => void } }} [opts]
 * @returns {{source: 'restrictableNames'|'knownNames'|'probe'|'unknown', names: string[]|null}}
 */
export function describeDiscovery(agent, { log } = {}) {
  const tools = agent?.ctx?.tools
  for (const field of /** @type {const} */ (['restrictableNames', 'knownNames'])) {
    try {
      const names = tools?.view?.(agent)?.[field]
      if (names instanceof Set) return { source: field, names: [...names] }
    } catch { /* 继续尝试下一种 */ }
  }
  try {
    const off = tools?.restrict?.({ deny: [PROBE_TOOL] })
    // 探针被接受了：说明这个名字在已知名单里，宿主没把名单告诉我们
    if (typeof off === 'function') off()
    log?.debug?.('宿主接受了探针工具名，拿不到全局工具名单')
    return { source: 'unknown', names: null }
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    const parsed = parseKnownToolNames(errMsg)
    if (!parsed) log?.debug?.('认不出宿主报错里的工具名单，本次按「未知」处理：' + errMsg.slice(0, 160))
    return { source: parsed ? 'probe' : 'unknown', names: parsed }
  }
}

/** 会话可见的全局工具名；拿不到返回 null（未知，不是空）。 @param {HostAgentLike | null | undefined} agent @param {{ log?: { debug?: (msg: string) => void } }} [opts] */
export function knownGlobalToolNames(agent, { log } = {}) {
  return describeDiscovery(agent, { log }).names
}
