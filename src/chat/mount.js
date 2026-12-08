import { planMount } from './mount-plan.js'
import { createDebugSession } from './mount-debug.js'

/**
 * @typedef {{ id?: string, session?: { id?: string }, ctx: { tools: { restrict: (o: { allow?: string[], deny?: string[] }) => (() => void), register: (t: Record<string, unknown>) => (() => void), guard?: (fn: (exec: { name?: unknown } | null | undefined) => string | undefined) => (() => void), registeredNames?: () => string[], globalNames?: () => string[], names?: () => string[] }, systemPrompt: { context: (o: Record<string, unknown>) => (() => void) } } }} MountedAgent
 * @typedef {{ agent: MountedAgent, chatId: string, offs: Array<() => void>, toolsKey: string }} MountRecord
 * @typedef {{ name: string, slow?: unknown, execute: (args: unknown, exec: unknown) => Promise<unknown> } & Record<string, unknown>} MountTool
 * @param {{
 *   CHAT_STYLE_INSTRUCTION: string,
 *   CODE_INSTRUCTION: string,
 *   DIRECT_REPLY_INSTRUCTION: string,
 *   MARKER_INSTRUCTION: string,
 *   agentFor: Parameters<typeof createDebugSession>[0]['agentFor'],
 *   assertActive: () => void,
 *   buildTools?: (o: { chat: { chatId: string, kind: string }, level: string, sessionId: string }) => MountTool[],
 *   busy: Map<string, number>,
 *   cleanText: (text: string) => string,
 *   contextProviders?: Array<(o: { chat: { chatId: string, kind: string }, sessionId: string, publicOnly: boolean, userText?: string }) => string | null | undefined>,
 *   currentPromptSources: () => { chatId?: string, publicOnly?: boolean, userText?: string, context?: string } | null | undefined,
 *   getConfig: () => { debug?: boolean, ownerQQ?: unknown, botQQ?: unknown, chat?: { thinkingGuard?: boolean, replyMarker?: boolean } } & Record<string, unknown>,
 *   hooks?: { deniedTools?: () => string[] } | null,
 *   isBusy: (chatId: string) => boolean,
 *   isDisposed: () => boolean,
 *   isGuestSafeTool: (name: unknown) => boolean,
 *   isPrivilegedQqTool: (name: unknown) => boolean,
 *   levelFor: (cfg: Record<string, unknown>, chat: { chatId: string, kind: string }) => string,
 *   log: { info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, debug: (...a: unknown[]) => void },
 *   map: () => { chats: Record<string, { sessionId?: string, sessions?: Record<string, string>, mode?: string, debugSeeded?: boolean } | undefined> },
 *   mounted: Map<string, MountRecord>,
 *   mounts: Set<MountRecord>,
 *   outputSources: Map<string, unknown>,
 *   ownerAuthorizationRevision: (cfg: Record<string, unknown>) => string,
 *   ownerLabel: () => string,
 *   pushToSession: Parameters<typeof createDebugSession>[0]['pushToSession'],
 *   release: (chatId: string) => void,
 *   running: Map<string, number>,
 *   saveMap: (m: { chats: Record<string, unknown> }) => void,
 *   sendText: (chatId: string, text: string, replyId?: unknown, missed?: string[], userId?: unknown, opts?: Record<string, unknown>) => Promise<unknown>,
 *   sessionKey: (id: unknown) => string,
 *   slowNoticeSent: Set<string>,
 *   slowTimers: Map<ReturnType<typeof setTimeout>, string>,
 *   sourcesFor: (chatId: string) => { chatId?: string, publicOnly?: boolean, userText?: string, context?: string },
 *   toolDisposers: Map<string, () => void>,
 *   toolScope: { restrictGuest: (a: MountedAgent) => (() => void), releaseAgent: (a: MountedAgent) => void, openGate: (k: string, a: MountedAgent) => void, applyGate: (k: string, allow: boolean) => void },
 *   toolsGeneration?: () => number,
 *   turnSendersAllOwner: (sid: string) => boolean,
 *   turnState: Map<string, import('./hub-runtime.js').TurnStateEntry>,
 * }} deps
 */
export function createMount({ CHAT_STYLE_INSTRUCTION, CODE_INSTRUCTION, DIRECT_REPLY_INSTRUCTION, MARKER_INSTRUCTION, agentFor, assertActive, buildTools, busy, cleanText, contextProviders, currentPromptSources, getConfig, hooks, isBusy, isDisposed, isGuestSafeTool, isPrivilegedQqTool, levelFor, log, map, mounted, mounts, outputSources, ownerAuthorizationRevision, ownerLabel, pushToSession, release, running, saveMap, sendText, sessionKey, slowNoticeSent, slowTimers, sourcesFor, toolDisposers, toolScope, toolsGeneration, turnSendersAllOwner, turnState }) {
  /** @param {unknown} err */
  const errMsg = (err) => (err instanceof Error ? err.message : String(err))
  // 调试会话的创建与开场白在 mount-debug.js；这里只把它拼进返回值。
  const ensureDebugSession = createDebugSession({
    getConfig, ownerLabel, map, agentFor, log, isBusy, isDisposed, pushToSession, saveMap, busy, release,
  })

  /** @param {MountRecord} rec */
  function unmount(rec) {
    mounts.delete(rec)
    toolScope.releaseAgent(rec.agent)
    for (const off of rec.offs.splice(0).reverse()) {
      try { if (typeof off === 'function') off() } catch (error) { log.warn('注销会话挂载失败：', errMsg(error)) }
    }
  }

  /** @param {MountedAgent} agent @param {{ chatId: string, kind: string }} chat @param {string} level */
  function mount(agent, chat, level) {
    assertActive()
    const sid = sessionKey(agent.session?.id ?? agent.id)
    const tools = level !== 'chat' && typeof buildTools === 'function' ? buildTools({ chat, level, sessionId: sid }) : []
    const denied = (() => { try { return hooks?.deniedTools?.() || [] } catch { return [] } })()
    const configAtMount = getConfig()
    // 模块（重）启动代际也进 key：热重载后工具名通常不变，但工具对象是旧实例的闭包（issue #73），
    // 只比名字会一直 return，会话里永远用旧实现/旧状态；带上代际就整套重挂。
    let gen = 0
    try { gen = typeof toolsGeneration === 'function' ? Number(toolsGeneration()) || 0 : 0 } catch { gen = 0 }
    // 决策本身是纯函数（chat/mount-plan.js）：豁免条件与指纹都在那里，这里只负责把事实递进去。
    const plan = planMount({
      chatKind: chat.kind, level, groupLevel: levelFor(configAtMount, chat),
      botQQ: String(configAtMount.botQQ || ''), ownerRevision: ownerAuthorizationRevision(configAtMount),
      denied, toolNames: tools.map((t) => t.name), generation: gen,
    })
    const { ownerMaintenance, key: toolsKey } = plan
    const prev = mounted.get(sid)
    // 工具清单变了（比如面板里开了生图）就整套重挂；同一个 agent 且没变就别动（改工具会让前缀缓存失效）
    if (prev && prev.agent === agent && prev.chatId === chat.chatId && prev.toolsKey === toolsKey) return
    if (prev) unmount(prev)
    /** @type {Array<() => void>} */
    const offs = []
    // 联动工具是给 DSH 其他会话用的，她自己的 QQ 会话里不该有（陌生人的会话更不行）
    if (denied.length) {
      try { offs.push(agent.ctx.tools.restrict({ deny: denied })) } catch (error) { log.debug('屏蔽联动工具：', errMsg(error)) }
    }
    {
      for (const tool of tools) {
        try {
          // 慢工具（生图 / 翻唱……）卡超过 1.5 秒就先发一条提示：不让管理员以为她没收到（issue #74）。
          // 包装只加在挂给 agent 的这份工具上；面板里直接调工具（host 路由）照旧。
          /** @param {unknown} args @param {unknown} exec */
          const execute = async (args, exec) => {
            const state = turnState.get(sid)
            if (state?.rewriting || state?.recovering) return { ok: false, message: '这一步只重写回复正文' }
            if (state) state.retry = null
            if (isPrivilegedQqTool(tool.name) && !turnSendersAllOwner(sid)) return { ok: false, message: '只有管理员开口时才能使用这个工具。' }
            return tool.execute(args, exec)
          }
          /** @type {Record<string, unknown>} */
          let reg = { ...tool, execute }
          if (tool.slow) {
            const { slow, ...base } = tool
            const notice = typeof slow === 'string' ? slow : '好，我这就去做，做完跟你说一声。'
            reg = {
              ...base,
              /** @param {unknown} args @param {unknown} exec */
              async execute(args, exec) {
                let fired = false
                const token = running.get(chat.chatId)
                const isCurrent = () => !isDisposed() && token !== undefined && running.get(chat.chatId) === token
                const timer = setTimeout(() => {
                  slowTimers.delete(timer)
                  if (fired) return
                  fired = true
                  if (!isCurrent()) return
                  if (slowNoticeSent.has(sid)) return
                  slowNoticeSent.add(sid)
                  sendText(chat.chatId, notice, undefined, [], undefined, { isCurrent }).catch((error) => log.debug('慢工具提示没发出去：', errMsg(error)))
                }, 1500)
                slowTimers.set(timer, sid)
                timer.unref?.()
                try {
                  return await execute(args, exec)
                } finally {
                  clearTimeout(timer)
                  slowTimers.delete(timer)
                }
              },
            }
          }
          // 注册表里如果残留同名工具（旧 agent 作用域/旧版泄漏），先把我们记着的旧 disposer 清掉再注册
          const dkey = sid + '|' + tool.name
          const stale = toolDisposers.get(dkey)
          if (stale) { try { stale() } catch {} toolDisposers.delete(dkey) }
          const off = agent.ctx.tools.register(reg)
          toolDisposers.set(dkey, off)
          offs.push(() => { toolDisposers.delete(dkey); try { off() } catch {} })
        } catch (error) {
          log.warn(`工具 ${tool.name} 挂不上：`, errMsg(error))
        }
      }
    }
    try {
      offs.push(agent.ctx.systemPrompt.context({
        name: 'aurabot-context',
        order: 905,
        text: () => {
          /** @type {string[]} */
          const parts = []
          const active = currentPromptSources()
          const sources = active?.chatId === chat.chatId ? active : sourcesFor(chat.chatId)
          for (const p of contextProviders || []) {
            try {
              const t = p({ chat, sessionId: sid, publicOnly: sources.publicOnly === true, userText: sources.userText })
              if (t) parts.push(t)
            } catch {}
          }
          if (chat.kind !== 'system') {
            const cfg = getConfig()
            parts.push(CHAT_STYLE_INSTRUCTION)
            if (cfg.chat?.thinkingGuard !== false) parts.push(CODE_INSTRUCTION, DIRECT_REPLY_INSTRUCTION)
            if (cfg.chat?.replyMarker) parts.push(MARKER_INSTRUCTION)
          }
          const text = cleanText(parts.join('\n\n'))
          sources.context = text
          outputSources.set(chat.chatId, sources)
          return text
        },
      }))
    } catch (error) {
      log.debug('挂上下文失败：', errMsg(error))
    }
    if (chat.kind !== 'system' && !ownerMaintenance && level !== 'group-full') {
      offs.push(toolScope.restrictGuest(agent))
    }
    if (typeof agent.ctx.tools.guard === 'function') {
      const localNames = new Set(tools.map((tool) => tool.name))
      offs.push(agent.ctx.tools.guard((/** @type {{ name?: unknown } | null | undefined} */ exec) => {
        const name = String(exec?.name || '')
        if (ownerMaintenance || localNames.has(name)) return
        if (chat.kind === 'group' && level === 'group-full' && turnSendersAllOwner(sid)) return
        if (chat.kind !== 'system' && !isGuestSafeTool(name)) return '当前会话没有本机或宿主工具权限。'
      }))
    }
    if (chat.kind === 'group' && level === 'group-full') {
      toolScope.openGate(sid, agent)
      toolScope.applyGate(sid, false) // 先收起，管理员开口那一轮再放开
    }
    const rec = { agent, chatId: chat.chatId, offs, toolsKey }
    mounted.set(sid, rec)
    mounts.add(rec)
  }

  /** 群聊本机工具按「这一轮说话的人」开合：全是管理员就放开，掺了别人就收回去。
   * @param {string} key @param {string} sessionId
   */
  const applyTurnToolGate = (key, sessionId) => toolScope.applyGate(key, turnSendersAllOwner(sessionId))

  // ---------- 发到 QQ ----------
  return { ensureDebugSession, unmount, mount, applyTurnToolGate }
}
