// 会话级的工具闸：群聊里「管理员开口才给本机工具」，以及给非完整权限会话
// 收走全局工具。纯宿主 API，不依赖聊天业务。
//
// 设计约束：
// - 用 allow 白名单而不是 deny 名单。deny 只认固定名字，新装的 MCP / 团队工具
//   随时会漏，而那些工具同样能读写本机。
// - 问不出宿主有哪些工具时，allow 用空集：一个都不给。
// - 闸是可开合的：群聊「管理员本机工具」档需要按每一轮说话的人切换。

import { knownGlobalToolNames } from '../integration/host-tools.js'

/** 非管理员那一轮仍可用的全局工具：只留会话内的交互工具。 */
export const GUEST_SAFE_TOOLS = [/^ask_user_question$/, /^todo_write$/]

/** @param {unknown} name */
export function isGuestSafeTool(name) {
  return GUEST_SAFE_TOOLS.some((re) => re.test(String(name || '')))
}

/**
 * 创建一组按会话键管理的工具闸。
 * @typedef {{ ctx: { tools: { restrict: (opts: { allow: string[] }) => (() => void) } } } & Parameters<typeof knownGlobalToolNames>[0]} ScopedAgent
 * @param {{ log?: { debug?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void, info?: (...a: unknown[]) => void } }} [options]
 */
export function createToolScope({ log } = {}) {
  /** @type {Map<string, { agent: ScopedAgent, off: (() => void) | null }>} */
  const gates = new Map() // key → { agent, off }

  /** 收走这个 agent 的全部全局工具，只留 GUEST_SAFE_TOOLS。 @param {ScopedAgent} agent */
  function restrictGuest(agent) {
    const known = knownGlobalToolNames(agent)
    // 问不出宿主有哪些工具时，宁可一个都不给，也不能漏。
    const allow = known ? known.filter(isGuestSafeTool) : []
    return agent.ctx.tools.restrict({ allow })
  }

  /** 登记一个可开合的闸（群聊 group-full 用）。 @param {string} key @param {ScopedAgent} agent */
  function openGate(key, agent) {
    gates.set(key, { agent, off: null })
  }

  /** 切换某个闸：allow 为真表示这一轮说话的人全是管理员。 @param {string} key @param {boolean} allow */
  function applyGate(key, allow) {
    const gate = gates.get(key)
    if (!gate) return
    try {
      if (allow) {
        if (gate.off) {
          gate.off()
          gate.off = null
          log?.info?.(`${String(key).slice(-8)}：本机工具放开（这一轮是管理员）`)
        }
      } else if (!gate.off) {
        gate.off = restrictGuest(gate.agent)
        log?.info?.(`${String(key).slice(-8)}：本机工具收起（这一轮不是管理员）`)
      }
    } catch (error) {
      log?.warn?.('群聊工具闸切换失败：', error instanceof Error ? error.message : String(error))
    }
  }

  /** 撤掉某个 agent 名下的所有闸（卸载会话时用）。 @param {ScopedAgent} agent */
  function releaseAgent(agent) {
    for (const [key, gate] of gates) {
      if (gate.agent !== agent) continue
      try { if (typeof gate.off === 'function') gate.off() } catch { /* ignore */ }
      gates.delete(key)
    }
  }

  /** 撤掉全部闸（插件卸载时用）。 */
  function closeAll() {
    for (const [key, gate] of gates) {
      try { if (typeof gate.off === 'function') gate.off() } catch { /* ignore */ }
      gates.delete(key)
    }
  }

  return { restrictGuest, openGate, applyGate, releaseAgent, closeAll, gates }
}
