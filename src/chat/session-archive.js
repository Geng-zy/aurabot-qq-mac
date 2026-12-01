// @ts-check
// 会话归档与重置：只管理 Aurabot 自己映射的 DSH 会话；归档前检查工作树标记以免误删用户自行创建的 worktree。

/**
 * 构建会话归档与重置工具。
 * @param {{
 *   optionalService: (name: string) => any,
 *   log: { info: (...a: any[]) => void, debug: (...a: any[]) => void },
 *   map: () => { chats: Record<string, any> },
 *   saveMap: (m: { chats: Record<string, any> }) => void,
 *   encodeForHandoff: (chatId: string) => void,
 *   sessionKey: (id: string) => string,
 *   sessionToChat: Map<string, string>,
 *   turnState: Map<string, any>,
 *   stopTyping: (key: string) => void,
 *   clearSlowNotices: (key?: string) => void,
 *   outputSources: Map<string, any>,
 *   release: (chatId: string, token?: any) => void,
 * }} deps
 */
export function createSessionArchive({
  optionalService, log, map, saveMap, encodeForHandoff, sessionKey,
  sessionToChat, turnState, stopTyping, clearSlowNotices, outputSources, release,
}) {
  /** 一个聊天记着的所有会话（正式 + 调试，去重）。 @param {any} e */
  const sessionsOf = (e) => [...new Set([e.sessionId, ...Object.values(e.sessions || {})].filter(Boolean))]

  /** @param {string} sessionId */
  async function archiveOwnedSession(sessionId) {
    const reg = optionalService('workspaceRegistry')
    if (typeof reg?.archiveSession !== 'function') throw new Error('宿主没有归档会话的能力')
    if ((reg.archivedSessionIds || []).includes(sessionId)) return 'archived'
    const query = optionalService('sessionQuery')
    // DSH 的归档可以触发工作树清理。读取公开的会话快照，保留有自行创建工作树记录的会话。
    if (typeof query?.observeSession === 'function') {
      let observation
      try {
        observation = await query.observeSession(sessionId, { projectionMode: 'none', signal: AbortSignal.timeout(3000) })
        const inherited = Number(observation.inheritedEventCount) || 0
        if (observation.events.some((event) => event.seq >= inherited && event.type === 'plugin:worktree/created' && event.ignorable === true)) return 'retained'
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        log.debug(`无法核对会话 ${String(sessionId).slice(-8)} 的工作树，保留该会话：`, msg)
        return 'retained'
      } finally { observation?.[Symbol.dispose]?.() }
    } else if (optionalService('worktrees')) {
      return 'retained'
    }
    const result = await reg.archiveSession(sessionId)
    if (result === false || result?.ok === false) throw new Error(result?.message || '归档会话失败')
    return 'archived'
  }

  /** @param {string} sessionId */
  function archiveQuietly(sessionId) {
    archiveOwnedSession(sessionId).then((state) => {
      if (state === 'retained') log.info(`保留会话 ${String(sessionId).slice(-8)}，避免归档时清理工作树`)
    }).catch((error) => {
      const msg = error instanceof Error ? error.message : String(error)
      log.debug('归档会话失败：', msg)
    })
  }

  /** 只让一个聊天重新开始，下一条消息开新会话。 @param {string} chatId */
  function resetChat(chatId) {
    const m = map()
    const e = m.chats[chatId]
    if (!e) return false
    encodeForHandoff(chatId)
    // 正式和调试两条都归档
    for (const sid of sessionsOf(e)) {
      archiveQuietly(sid)
      sessionToChat.delete(sessionKey(sid))
      turnState.delete(sessionKey(sid))
      stopTyping(sessionKey(sid))
      clearSlowNotices(sessionKey(sid))
    }
    outputSources.delete(chatId)
    delete m.chats[chatId]
    saveMap(m)
    release(chatId)
    log.info(`${chatId} 重新开始`)
    return true
  }

  /** 只断开 AuraBot 自己映射的聊天会话。共享工作区的其它 DSH 会话由用户管理。 */
  async function resetSessions() {
    const m = map()
    const chats = Object.entries(m.chats)
    /** @type {Set<string>} */
    const ids = new Set()
    for (const [chatId, entry] of chats) {
      encodeForHandoff(chatId)
      for (const sid of sessionsOf(entry)) {
        ids.add(sid)
        sessionToChat.delete(sessionKey(sid))
        turnState.delete(sessionKey(sid))
        stopTyping(sessionKey(sid))
        clearSlowNotices(sessionKey(sid))
      }
      outputSources.delete(chatId)
      delete m.chats[chatId]
    }
    saveMap(m)
    for (const [chatId] of chats) release(chatId)
    const result = { archived: 0, retained: 0, failed: 0 }
    for (const id of ids) {
      try { result[await archiveOwnedSession(id)]++ }
      catch (error) {
        result.failed++
        const msg = error instanceof Error ? error.message : String(error)
        log.debug('归档会话失败：', msg)
      }
    }
    return result
  }

  return { sessionsOf, archiveOwnedSession, archiveQuietly, resetChat, resetSessions }
}
