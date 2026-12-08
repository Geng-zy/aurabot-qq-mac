// @ts-check
// 隐私与出站清洗辅助：按对象版本隔离提示词原文与隐私屏蔽标记，记录会话用量并清理被网关拒收的上下文输入。

/**
 * 构建隐私隔离与出站清洗辅助工具。
 * @typedef {import('../security/leak-guard.js').PromptCaptureStore & { chatId?: string, publicOnly?: boolean }} PromptSources
 * @typedef {{ chatId?: string, sources?: PromptSources, allowPromptEcho?: boolean, blocked?: boolean }} OutputScopeStore
 * @typedef {{ sessionId?: string, mode?: string, lastInput?: number, lastAt?: number, privacyBlocked?: Record<string, unknown> }} PrivacyChatEntry
 * @typedef {{ contextEntryId?: string, inputRejected?: boolean }} PrivacyGroupRow
 * @typedef {{ lastInputMessageId?: string, prevInputMessageId?: string, lastText?: string, prevText?: string }} PrivacyTurnState
 * @param {{
 *   getConfig: () => Record<string, unknown>,
 *   getMind: () => { audienceRevision?: () => string, protectedText?: (chatId: string) => Iterable<string>, sharedText?: (chatId: string) => string[], restrictedShareText?: (chatId: string) => string[] } | null | undefined,
 *   parseChat: (chatId: string) => { kind?: string, id?: string } | null | undefined,
 *   isOwner: (cfg: Record<string, unknown>, userId: string, chatId?: string) => boolean,
 *   currentPromptSources: () => PromptSources | null | undefined,
 *   outputScope: import('node:async_hooks').AsyncLocalStorage<OutputScopeStore>,
 *   outputSources: Map<string, PromptSources>,
 *   normalizeForMatch: (text: string) => { chars: string[] },
 *   log: { warn: (...a: unknown[]) => void, debug: (...a: unknown[]) => void },
 *   hooks?: { secrets?: (o: { chatId: string }) => string[] } | null,
 *   map: () => { chats: Record<string, PrivacyChatEntry> },
 *   saveMap: (m: { chats: Record<string, PrivacyChatEntry> }) => void,
 *   sessionKey: (id: unknown) => string,
 *   chatOfSession: (sessionId: string) => string,
 *   groupBuf: Map<string, PrivacyGroupRow[]>,
 *   groupKey: (chatId: string) => string,
 *   turnState: Map<string, PrivacyTurnState>,
 * }} deps
 */
export function createPrivacyCleaning({
  getConfig, getMind, parseChat, isOwner, currentPromptSources, outputScope,
  outputSources, normalizeForMatch, log, hooks, map, saveMap, sessionKey,
  chatOfSession, groupBuf, groupKey, turnState,
}) {
  /** @param {string} chatId */
  function audienceRevision(chatId) {
    const target = parseChat(chatId)
    if (!target || (target.kind === 'private' && isOwner(getConfig(), String(target.id || ''), chatId))) return ''
    return getMind()?.audienceRevision?.() || ''
  }

  /** @param {string} chatId @returns {{ chatId: string, system: Map<string, string>, context: string, memory: string[], userText: string, publicOnly?: boolean }} */
  function sourcesFor(chatId) {
    let entry = outputSources.get(chatId)
    if (!entry) {
      entry = { chatId, system: new Map(), context: '', memory: [], userText: '' }
      outputSources.set(chatId, entry)
    }
    return { chatId: entry.chatId || chatId, system: entry.system, context: entry.context || '', memory: entry.memory || [], userText: entry.userText || '', ...(entry.publicOnly !== undefined ? { publicOnly: entry.publicOnly } : {}) }
  }

  /** @param {string} chatId */
  function cleaningFor(chatId) {
    const mind = getMind()
    const active = currentPromptSources()
    const store = outputScope.getStore()
    const sources = store?.chatId === chatId ? store.sources : active || outputSources.get(chatId)
    const target = parseChat(chatId)
    const ownerPrivate = Boolean(target?.kind === 'private' && isOwner(getConfig(), String(target.id || ''), chatId))
    /** @type {Set<string> | undefined} */
    let protectedGrams
    /** @type {Set<string> | undefined} */
    let protectedTokens
    /** @type {string[] | undefined} */
    let shared
    /** @type {string[] | undefined} */
    let restrictedShares

    /** @param {string} text */
    function protectedText(text) {
      if (!mind?.protectedText || !text.trim()) return false
      shared ??= mind.sharedText?.(chatId) || []
      for (const excerpt of shared || []) text = text.replaceAll(excerpt, ' ')
      const chars = normalizeForMatch(text).chars
      restrictedShares ??= (mind.restrictedShareText?.(chatId) || []).map((/** @type {string} */ excerpt) => normalizeForMatch(excerpt).chars.join('')).filter(Boolean)
      if ((restrictedShares || []).some((excerpt) => chars.join('').includes(excerpt))) return true
      if (!protectedGrams) {
        protectedGrams = new Set()
        protectedTokens = new Set()
        for (const value of mind.protectedText(chatId)) {
          const privateChars = normalizeForMatch(value).chars
          for (let i = 0; i + 10 <= privateChars.length; i++) protectedGrams.add(privateChars.slice(i, i + 10).join(''))
          for (const [, token] of String(value).matchAll(/(?:暗号|口令|密码|验证码)\s*(?:是|[：:=])\s*[`「“"']?([a-z\d_-]{4,32})\b/gi)) protectedTokens.add(token.toLowerCase())
        }
      }
      if (protectedTokens?.size && text.toLowerCase().split(/[^a-z\d_-]+/).some((token) => protectedTokens?.has(token))) return true
      for (let i = 0; i + 10 <= chars.length; i++) if (protectedGrams.has(chars.slice(i, i + 10).join(''))) return true
      return false
    }

    return {
      /** @param {string} message */
      warn: (message) => {
        log.warn(`${chatId}：${message}`)
        const scope = outputScope.getStore()
        if (scope?.chatId === chatId) scope.blocked = true
      },
      allowPromptEcho: store?.chatId === chatId && Boolean(store.allowPromptEcho),
      promptSources: [...(sources?.system.size ? sources.system.values() : hooks?.secrets?.({ chatId }) || []), sources?.context || '', ...(sources?.memory || [])],
      userText: sources?.userText || '',
      ownerPrivate,
      protectedText: ownerPrivate ? undefined : protectedText,
    }
  }

  /** 记下这个会话最近一次请求的输入量和时间（换新会话用）。 @param {string} chatId @param {string} key @param {{ inputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number } | null | undefined} usage */
  function noteUsage(chatId, key, usage) {
    try {
      const u = usage || {}
      const input = (Number(u.inputTokens) || 0) + (Number(u.cacheReadTokens) || 0) + (Number(u.cacheWriteTokens) || 0)
      const m = map()
      const e = m.chats[chatId]
      if (!e || sessionKey(e.sessionId) !== key) return
      if (input > 0) e.lastInput = input
      e.lastAt = Date.now()
      saveMap(m)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      log.debug('记录会话用量失败：', msg)
    }
  }

  /** @param {string} chatId @param {string} [key] */
  function blockSessionPrivacy(chatId, key = '') {
    const sessions = map()
    const entry = sessions.chats[chatId]
    if (!entry || (key && sessionKey(entry.sessionId) !== key)) return
    const mode = entry.mode || 'live'
    entry.privacyBlocked = { ...entry.privacyBlocked, [mode]: entry.sessionId }
    saveMap(sessions)
  }

  /** 停止把整轮被网关拒收的群消息重新带入后续上下文；后面新来的消息正常保留。 @param {string} sessionId @param {Array<{ data?: { id?: unknown, source?: { contextEntryIds?: unknown[] } } }>} events */
  function discardRejectedInputs(sessionId, events) {
    const chatId = chatOfSession(sessionId)
    if (!chatId) return
    const ids = new Set(events.flatMap((e) => e.data?.source?.contextEntryIds || []).map(String))
    if (parseChat(chatId)?.kind === 'group') {
      for (const row of groupBuf.get(groupKey(chatId)) || []) {
        if (row.contextEntryId && ids.has(row.contextEntryId)) row.inputRejected = true
      }
    }
    const st = turnState.get(sessionKey(sessionId))
    const messageIds = new Set(events.map((e) => e.data?.id).filter(Boolean))
    if (st && st.lastInputMessageId && messageIds.has(st.lastInputMessageId)) st.lastText = ''
    if (st && st.prevInputMessageId && messageIds.has(st.prevInputMessageId)) st.prevText = ''
  }

  return {
    audienceRevision,
    sourcesFor,
    cleaningFor,
    noteUsage,
    blockSessionPrivacy,
    discardRejectedInputs,
  }
}
