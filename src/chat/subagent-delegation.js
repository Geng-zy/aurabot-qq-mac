// @ts-check
// 子智能体委派辅助：维护常驻父级 agent 句柄、判断调用来源（管理员最近活跃 vs 后台），并在卸载时中止运行中子任务。

const OWNER_ACTIVE_MS = 5 * 60_000

/**
 * 构建子智能体委派辅助状态。
 * @typedef {{ id?: string }} ParentAgentHandle
 * @param {{
 *   dsh: { agents?: { get?: (id: string) => unknown } },
 *   log: { debug: (...a: unknown[]) => void },
 *   agentFor: (chat: { chatId: string, kind: string, title?: string }) => Promise<{ agent: ParentAgentHandle | null }>,
 *   getLastOwner: () => { at: number, chatId: string },
 *   runSubagentTurn: (name: string, title: string, prompt: string, opts?: Record<string, unknown>) => Promise<string>,
 * }} deps
 */
export function createSubagentDelegation({
  dsh, log, agentFor, getLastOwner, runSubagentTurn,
}) {
  const subagentParentChat = { chatId: 'system:ext-subagent-parent', kind: 'system', title: '子智能体调度' }
  /** @type {ParentAgentHandle | null} */
  let subagentParentAgent = null // 常驻父级 agent：spawn 子级必须有活的 parent 句柄，这里挂一次反复用
  /** @type {Set<{ abort: (err: Error) => void }>} */
  const subagentRuns = new Set()

  /** @param {unknown} activation */
  function disposeActivation(activation) {
    const disp = activation && typeof activation === 'object' && 'dispose' in activation ? activation.dispose : null
    if (typeof disp === 'function') {
      Promise.resolve().then(() => disp.call(activation)).catch((error) => {
        const msg = error instanceof Error ? error.message : String(error)
        log.debug('释放子智能体失败：', msg)
      })
    }
  }

  async function subagentParent() {
    if (subagentParentAgent) {
      const live = dsh.agents?.get?.(String(subagentParentAgent.id || '')) || dsh.agents?.get?.('session-' + String(subagentParentAgent.id || ''))
      if (live === subagentParentAgent) return subagentParentAgent // 还活着就直接复用
      subagentParentAgent = null
    }
    // 父级不能 noTools：spawn 子级继承父级的工具配置，父级没工具子级就拿不到 shell，跑不了 adb。
    // 父级本身从不发起回合（只当 spawn 挂钩），带工具没有副作用。
    const { agent } = await agentFor(subagentParentChat)
    if (!agent) throw new Error('子智能体父会话未挂载')
    subagentParentAgent = agent
    return agent
  }

  /** 现在这次调用算不算「管理员开口」：最近 5 分钟有管理员私聊消息算 owner，否则后台（一审 #177 复审：source 由宿主判断）。 */
  function ownerSourceNow() {
    const { at, chatId } = getLastOwner()
    if (at && chatId && Date.now() - at <= OWNER_ACTIVE_MS) return { kind: 'owner', chatId }
    return { kind: 'system', reason: 'background' }
  }

  /**
   * 宿主给模块的委派入口（模块 API 层唯一暴露的形态）：moduleId 由宿主注入、source 由宿主判断，
   * 调用方传的 moduleId / source 一律不认——模块写 `moduleId: 'phone'` 也变不成别人（一审 #177 复审第 1 条）。
   * @param {string} moduleId
   */
  function subagentFor(moduleId) {
    /**
     * @param {string} name
     * @param {string} title
     * @param {string} prompt
     * @param {Record<string, unknown>} [opts]
     */
    return (name, title, prompt, opts = {}) => runSubagentTurn(name, title, prompt, { ...opts, moduleId, source: ownerSourceNow() })
  }

  /** @param {Error} error */
  function dispose(error) {
    // 三审 #177：常驻的子智能体父级 agent 一并置空——插件重装/重启后下次 spawn 重新建，
    // 别攥着旧句柄不放（旧的父会话交给 DSH 自己的会话回收去清）。
    subagentParentAgent = null
    for (const run of subagentRuns) run.abort(error)
    subagentRuns.clear()
  }

  return {
    subagentParentChat,
    subagentRuns,
    disposeActivation,
    subagentParent,
    ownerSourceNow,
    subagentFor,
    dispose,
  }
}
