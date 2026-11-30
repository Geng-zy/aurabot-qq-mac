// 「这个会话 / 这一轮是谁的」几个判定：管理员私聊、这一轮有没有管理员、说话的是谁、
// 会话属于哪个聊天、是不是 aurabot 自己开的。从 chat/hub.js 拆出（2026-11-30 R3 第十一刀），
// 全是查询（不写状态），可以单独构造依赖来测。

export function createSessionOwnership({ getConfig, isOwner, parseChat, turnState, sessionKey, sessionToChat, map, mounted }) {
  function ownerPrivateChat(sessionId) {
    try {
      const id = chatOfSession(sessionId)
      const target = parseChat(id)
      return target?.kind === 'private' && isOwner(getConfig(), target.id, id)
    } catch { return false }
  }

  function turnHasOwner(sessionId) {
    const st = turnState.get(sessionKey(sessionId))
    if (st && st.directOwner) return true // 管理员在 DSH 面板里直接打字
    const chatId = chatOfSession(sessionId)
    if (st && [...st.senders].some((u) => isOwner(getConfig(), u, chatId))) return true
    return ownerPrivateChat(sessionId)
  }

  /** 这一轮说话的人（QQ 号）。 */
  function turnSenders(sessionId) {
    return [...(turnState.get(sessionKey(sessionId))?.senders || [])]
  }

  function turnSendersAllOwner(sessionId) {
    const st = turnState.get(sessionKey(sessionId))
    if (st && st.directOwner && ownerPrivateChat(sessionId)) return true
    if (!st || !st.senders.size) return ownerPrivateChat(sessionId)
    const chatId = chatOfSession(sessionId)
    return [...st.senders].every((u) => isOwner(getConfig(), u, chatId))
  }

  function chatOfSession(sessionId) {
    const key = sessionKey(sessionId)
    const live = sessionToChat.get(key)
    if (live) return live
    // 重启后会话还没被第一条消息唤醒时，内存映射是空的：退回持久化的 聊天→会话 映射（#90 兜底要用）
    try {
      for (const [chatId, entry] of Object.entries(map().chats || {})) {
        if (!entry) continue
        if (entry.sessionId && sessionKey(entry.sessionId) === key) return chatId
      }
    } catch {}
    return ''
  }

  /**
   * 这个 DSH 会话是不是 aurabot 自己开出来的（由 QQ 聊天映射过来）。
   * 管理员自己在 DSH 面板 / CLI 里开的会话不算——危险命令守卫是进程级钩子，
   * 会收到同一个 DSH 进程里所有会话的工具调用，得能把它们区分开。
   */
  function isOwnedSession(sessionId) {
    if (chatOfSession(sessionId)) return true
    // 刚挂上还没落盘时 chatOfSession 查不到，再看一眼 mounted
    return mounted.has(sessionKey(sessionId))
  }

  return { ownerPrivateChat, turnHasOwner, turnSenders, turnSendersAllOwner, chatOfSession, isOwnedSession }
}
