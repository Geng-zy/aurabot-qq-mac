// 审批 / 提问的「上报」入口：只上报、不代答，DSH 界面照常弹。
// 从 src/host.js 拆出（2026-11-30 R3 第十四刀）。

export function createNoticeHandlers({ getConfig, log, hub, approvalRelay, noticeRelay }) {
  async function notifyApproval(session, event) {
    try {
      const cfg = getConfig()
      if (!cfg.enabled || cfg.dryRun) return
      const d = event.data || {}
      const id = String(d.id || '')
      if (!id) return
      // 等一下看 QQ 有没有问：问了就不用再说一遍；没问（比如审批没走到插件）照常说，你不会什么都收不到
      if (approvalRelay?.handles(session?.id)) {
        await new Promise((r) => setTimeout(r, 1500))
        if (approvalRelay.askedRecently()) return
      }
      let title = ''
      try { title = String(session?.title || '').trim() } catch {}
      if (!title) title = String(session?.id || '').slice(-8) // 会话事件里常常没带标题：用 id 后 8 位兜底
      const queued = noticeRelay.announce('approval', { id, sessionId: session?.id, title, tool: d.toolName, reason: d.reason })
      log.info(`审批上报：${d.toolName || '?'}（会话 ${String(session?.id || '').slice(-8) || '?'}）→ ${queued ? '已入队' : (noticeRelay.enabled('approval', session?.id) ? '重复/已在队列' : '被开关挡掉')}`)
    } catch (error) {
      log.debug?.('审批通知失败：', error.message)
    }
  }
  // 要人选选项：从全局的 tool/call 事件认（user-questions/request 是 agent 级的，插件根 scope 收不到）
  function noticeQuestion(session, event) {
    try {
      const d = event?.data || {}
      const sid = String(session?.id || '')
      if (!sid) return
      if (event.type === 'tool/call' && d.name === 'ask_user_question' && d.callId) {
        // 她自己在 QQ 聊天会话里问的，那边会话本身就会发出去，不用再报
        if (hub?.chatOfSession?.(sid)) return
        let qs = []
        try { qs = JSON.parse(String(d.arguments || '{}')).questions || [] } catch {}
        if (!Array.isArray(qs) || !qs.length) return
        let title = ''
        try { title = String(session?.title || '').trim() } catch {}
        if (!title) title = sid.slice(-8)
        const queued = noticeRelay.announce('question', { id: `q:${sid}:${d.callId}`, sessionId: sid, title, questions: qs })
        log.info(`提问上报：${qs.length} 个问题（${title}）→ ${queued ? '已入队' : (noticeRelay.enabled('question', sid) ? '重复/已在队列' : '被开关挡掉')}`)
      } else if (event.type === 'tool/result') {
        const callId = d.message?.toolCallId ?? d.toolCallId
        if (callId) noticeRelay.cancel(`q:${sid}:${callId}`) // 已有结果（包括错误）就撤掉待发提醒
      }
    } catch (error) {
      log.debug?.('提问上报失败：', error.message)
    }
  }

  return { notifyApproval, noticeQuestion }
}
