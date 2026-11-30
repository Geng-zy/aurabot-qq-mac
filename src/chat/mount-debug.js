// 调试模式的「建一条调试会话 + 第一次开场白」。
// 从 chat/mount.js 拆出（2026-11-30 R3 第四刀）：它只服务面板的「调试对话」，与挂载生命周期无关。

export function createDebugSession({ getConfig, ownerLabel, map, agentFor, log, isBusy, isDisposed, pushToSession, saveMap, busy, release }) {
    async function ensureDebugSession() {
      const cfg = getConfig()
      if (!cfg.debug) return { ok: false, message: '没开调试模式' }
      if (!cfg.ownerQQ) return { ok: false, message: '还没填管理员 QQ' }
      const chat = { kind: 'private', chatId: `private:${cfg.ownerQQ}`, userId: String(cfg.ownerQQ), groupId: '', nickname: ownerLabel() }
      const before = map().chats[chat.chatId]
      const existed = Boolean(before && ((before.sessions && before.sessions.debug) || (before.mode || 'live') === 'debug'))
      const r = await agentFor(chat)
      if (!existed) log.info(`调试会话建好了：${r.sessionId.slice(-8)}（在左侧栏「Aurabot · QQ」里打开就能直接跟她说话）`)
      // 空会话在 DSH 侧栏里是看不见的：第一次建出来、或者之前那条还没开过场，就让她先打个招呼（来自原项目 a6c2220）。
      // 调试模式下这一轮只进日志，不发 QQ、不写进心智
      const entry = map().chats[chat.chatId]
      if (!entry?.debugSeeded && !isBusy(chat.chatId)) {
        const stillDebugging = () => !isDisposed() && getConfig().debug && String(getConfig().ownerQQ) === chat.userId
        const reservation = Date.now()
        busy.set(chat.chatId, reservation)
        pushToSession(chat, [{ type: 'text', text: '（调试模式刚开始，这条只有你们俩在面板和侧栏里看得到。轻轻打个招呼，一句话就好。）' }], String(cfg.ownerQQ), {
          internal: true,
          assertAuthorized: () => { if (!stillDebugging()) throw new Error('调试模式已切换') },
        }).then(() => {
          const m = map()
          const saved = m.chats[chat.chatId]
          if (stillDebugging() && saved?.sessionId === r.sessionId && saved.mode === 'debug') {
            saved.debugSeeded = true
            saveMap(m)
          }
        }).catch((error) => {
          if (!isDisposed() && busy.get(chat.chatId) === reservation) release(chat.chatId)
          log.debug('调试会话开场白失败：', error.message)
        })
      }
      return {
        ok: true, sessionId: r.sessionId, created: !existed,
        message: existed ? '调试会话已经在了：左侧栏没看到就刷新一下 DSH 页面；也可以直接用下面的「调试对话」说话' : '建好了一条调试会话，已经让她先打了个招呼：左侧栏「Aurabot · QQ」里刷新一下就能看到',
      }
    }

    /** 这个聊天要用的模型：管理员按聊天指定的 > 面板里选的全局模型（或 DSH 默认），扩展模块还可以再按聊天改。 */

  return ensureDebugSession
}
