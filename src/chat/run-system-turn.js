// @ts-check
// 后台轮次（系统任务 / 主动草稿 / 日记生成）：在专用 system 会话里跑一轮并支持超时恢复与冷却退避。

const SYSTEM_BACKOFF = [2, 5, 15, 30, 60, 120].map((minutes) => minutes * 60_000)

/**
 * @typedef {Record<string, unknown>} DynamicRecord
 * @typedef {{ system?: { resolve: (text: string) => void, reject: (error: Error) => void, timedOutAt?: number, started?: boolean, tokens?: number } | null }} SystemTurnState
 * @typedef {{ agent: { cancel?: (opts: { kind: string }) => Promise<void>, whenIdle?: () => Promise<void>, followup: (msg: unknown) => Promise<void> }, sessionId: string, key: string, st: SystemTurnState, needsRecovery?: boolean, archived?: boolean }} SystemTurnRecord
 */

/**
 * 构造 `runSystemTurn`：管理后台轮次的排队、冷却退避、卡住取消/归档恢复及卸载时快速失败。
 * @param {object} deps
 * @param {string} deps.SOURCE_KIND
 * @param {number} deps.SYSTEM_STUCK_GRACE_MS
 * @param {(chat: { chatId: string, kind: string, title: string, noTools: boolean }) => Promise<{ agent: SystemTurnRecord['agent'], sessionId: string }>} deps.agentFor
 * @param {() => void} deps.assertActive
 * @param {(text: string) => string} deps.cleanText
 * @param {() => { reserveActionModel?: (prompt: string) => Promise<((started: boolean, tokens?: number) => void) | null | undefined> } | null | undefined} deps.getMind
 * @param {() => boolean} deps.isDisposed
 * @param {() => string} deps.randomUUID
 * @param {Set<{ timer: ReturnType<typeof setTimeout> | undefined, reject: (err: Error) => void, result: Promise<string> | null }>} deps.replyWaits
 * @param {(id: unknown) => string} deps.sessionKey
 * @param {(chatId: string) => { chatId: string, system: Map<string, string>, context: string, memory: string[], userText: string, publicOnly?: boolean }} deps.sourcesFor
 * @param {Map<string, { count: number, until: number }>} deps.systemFailures
 * @param {Set<string>} deps.systemStarting
 * @param {Map<string, SystemTurnRecord>} deps.systemTurns
 * @param {Map<string, SystemTurnState>} deps.turnState
 * @param {<T>(sources: object, fn: () => Promise<T>) => Promise<T>} deps.withPromptCapture
 * @param {{ warn: (...args: unknown[]) => void }} deps.log
 * @param {(name: string) => { archiveSession?: (id: string) => Promise<void>, archivedSessionIds?: string[] } | null} deps.optionalService
 * @param {(sessionId: string) => Promise<unknown>} deps.archiveOwnedSession
 * @param {(rec: unknown) => void} deps.unmount
 * @param {Map<string, unknown>} deps.mounted
 * @param {Set<string>} deps.slowNoticeSent
 * @param {(key?: string) => void} deps.clearSlowNotices
 * @param {Map<string, string>} deps.sessionToChat
 * @param {() => { chats: Record<string, { sessionId?: string }> }} deps.map
 * @param {(m: { chats: Record<string, { sessionId?: string }> }) => void} deps.saveMap
 */
export function createRunSystemTurn({
  SOURCE_KIND,
  SYSTEM_STUCK_GRACE_MS,
  agentFor,
  assertActive,
  cleanText,
  getMind,
  isDisposed,
  randomUUID,
  replyWaits,
  sessionKey,
  sourcesFor,
  systemFailures,
  systemStarting,
  systemTurns,
  turnState,
  withPromptCapture,
  log,
  optionalService,
  archiveOwnedSession,
  unmount,
  mounted,
  slowNoticeSent,
  clearSlowNotices,
  sessionToChat,
  map,
  saveMap,
}) {
  /** @param {string} chatId */
  function systemFailed(chatId) {
    const count = (systemFailures.get(chatId)?.count || 0) + 1
    const delay = SYSTEM_BACKOFF[Math.min(count - 1, SYSTEM_BACKOFF.length - 1)] ?? SYSTEM_BACKOFF[SYSTEM_BACKOFF.length - 1]
    systemFailures.set(chatId, { count, until: Date.now() + delay })
    log.warn(`${chatId}：后台轮次失败，${delay / 60_000} 分钟后再试`)
  }

  /**
   * 超时的轮次确实停稳并归档后，才能撤销挂载、换新会话。
   * @param {string} chatId
   * @param {SystemTurnRecord} current
   */
  async function recoverSystemTurn(chatId, current) {
    const { agent, sessionId, key } = current
    current.needsRecovery = true
    if (typeof agent.cancel !== 'function' || typeof agent.whenIdle !== 'function') throw new Error('宿主没有取消或等待会话停止的能力')
    const cancel = agent.cancel.bind(agent)
    const whenIdle = agent.whenIdle.bind(agent)
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer
    try {
      await Promise.race([
        Promise.resolve().then(async () => { await cancel({ kind: 'user' }); await whenIdle() }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('等待旧后台轮次停止超时')), 15_000) }),
      ])
    } finally { clearTimeout(timer) }
    assertActive()
    const reg = optionalService('workspaceRegistry')
    if (typeof reg?.archiveSession !== 'function') throw new Error('宿主没有归档会话的能力')
    if (!current.archived && !(reg.archivedSessionIds || []).includes(sessionId)) {
      await archiveOwnedSession(sessionId)
      current.archived = true
    }
    assertActive()
    const rec = mounted.get(key)
    if (rec) { unmount(rec); mounted.delete(key) }
    sessionToChat.delete(key)
    turnState.delete(key)
    clearSlowNotices(key)
    slowNoticeSent.delete(key)
    const m = map()
    if (m.chats[chatId]?.sessionId === sessionId) {
      delete m.chats[chatId]
      saveMap(m)
    }
    systemTurns.delete(chatId)
    log.warn(`${chatId}：卡住的后台轮次已取消并归档，换新会话`)
  }

  /**
   * @param {string} name
   * @param {string} title
   * @param {string} prompt
   * @param {{ timeoutMs?: number, noTools?: boolean, publicOnly?: boolean, key?: string }} [options]
   * @returns {Promise<string>}
   */
  return async function runSystemTurn(name, title, prompt, { timeoutMs = 180000, noTools = false, publicOnly = false, key: scope = '' } = {}) {
    const mind = getMind()
    const suffix = String(scope || '').trim().replace(/[^\w:-]/g, '').slice(0, 32)
    const chat = { chatId: suffix ? `system:${name}:${suffix}` : `system:${name}`, kind: 'system', title, noTools: !!noTools }
    assertActive()
    if (systemStarting.has(chat.chatId)) throw new Error('这个后台会话的上一轮还没结束')
    systemStarting.add(chat.chatId)
    /** @type {Promise<string>} */
    let result
    try {
      const current = systemTurns.get(chat.chatId)
      if (current?.st.system && current.st.system.timedOutAt == null) throw new Error('这个后台会话的上一轮还没结束')
      const failure = systemFailures.get(chat.chatId)
      if (failure && Date.now() < failure.until) throw new Error(`后台会话冷却中，${Math.ceil((failure.until - Date.now()) / 60_000)} 分钟后再试`)
      if (current?.st.system && Date.now() - (current.st.system.timedOutAt ?? 0) < SYSTEM_STUCK_GRACE_MS) throw new Error('这个后台会话的上一轮还没结束')
      if (current?.needsRecovery || current?.st.system) {
        try { await recoverSystemTurn(chat.chatId, current) } catch (error) {
          if (!isDisposed()) systemFailed(chat.chatId)
          throw error
        }
      } else if (current) systemTurns.delete(chat.chatId)
      const { agent, sessionId } = await agentFor(chat)
      assertActive()
      const key = sessionKey(sessionId)
      const st = turnState.get(key) || /** @type {SystemTurnState} */ ({ lastTurn: -1, text: '', senders: new Set() })
      if (st.system) throw new Error('这个后台会话的上一轮还没结束')
      turnState.set(key, st)
      const budget = await mind?.reserveActionModel?.(prompt)
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer
      /** @type {(text: string) => void} */
      let resolveWait = () => {}
      /** @type {(error: Error) => void} */
      let rejectWait = () => {}
      /** @type {Promise<string>} */
      const base = new Promise((resolve, reject) => {
        resolveWait = resolve
        rejectWait = reject
      })
      /** @type {NonNullable<SystemTurnState['system']>} */
      const system = { resolve: resolveWait, reject: rejectWait }
      st.system = system
      timer = setTimeout(() => {
        if (st.system === system) {
          system.timedOutAt = Date.now()
          systemFailed(chat.chatId)
        }
        rejectWait(new Error('等太久了'))
      }, timeoutMs)
      systemTurns.set(chat.chatId, { agent, sessionId, key, st })
      // 卸载时立即结束等待，不用等模型或超时。
      /** @type {{ timer: ReturnType<typeof setTimeout> | undefined, reject: (err: Error) => void, result: Promise<string> | null }} */
      const wait = { timer, reject: rejectWait, result: null }
      wait.result = base.then((text) => { systemFailures.delete(chat.chatId); return text }, (error) => {
        if (system.timedOutAt == null && !isDisposed()) systemFailed(chat.chatId)
        throw error
      }).finally(() => { clearTimeout(timer); replyWaits.delete(wait); budget?.(Boolean(system.started), system.tokens) })
      replyWaits.add(wait)
      wait.result.catch(() => {})
      result = wait.result
      // followup 可能等整轮结束才返回；超时后保留标记，直到收到 turn/end 或取消并归档。
      Promise.resolve().then(() => {
        assertActive()
        const previous = sourcesFor(chat.chatId)
        const sources = { ...previous, system: new Map(previous.system), publicOnly }
        system.started = true
        return withPromptCapture(sources, () => agent.followup({ id: randomUUID(), role: 'user', content: [{ type: 'text', text: cleanText(prompt) }], source: { kind: SOURCE_KIND, speaker: { role: 'none' } } }))
      }).catch((error) => {
        if (st.system === system && system.timedOutAt == null) {
          st.system = null
          system.reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    } finally {
      systemStarting.delete(chat.chatId)
    }
    return result
  }
}
