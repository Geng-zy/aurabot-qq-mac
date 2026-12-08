// 审批 / 提问上报的「文案与工作区定位」：把 DSH 里卡住的事写成她能用自己话说出去的 facts。
// 从 src/host.js 拆出（2026-11-30 R3 第十四刀）：纯查表 + 拼字符串，外加 10 秒节流。

/**
 * @param {{
 *   ctx: { get?: (k: string) => { list?: () => Array<{ path?: unknown, sessionIds?: unknown[] }> } | undefined, workspaceRegistry?: { list?: () => Array<{ path?: unknown, sessionIds?: unknown[] }> } | null },
 *   herVoice: { tell: (o: { facts: string, fallback: string }) => Promise<unknown> },
 *   hub: unknown,
 * }} deps
 */
export function createNoticeComposer({ ctx, herVoice, hub }) {
  function workspaceList() {
    try {
      const reg = /** @type {{ list?: () => Array<{ path?: unknown, sessionIds?: unknown[] }> } | null | undefined} */ (ctx.get?.('workspaceRegistry') ?? ctx.workspaceRegistry)
      return reg?.list?.() || []
    } catch { return [] }
  }
  /** @param {unknown} sessionId */
  function workspaceOfSession(sessionId) {
    const sid = String(sessionId || '')
    if (!sid) return ''
    const hit = workspaceList().find((w) => (w?.sessionIds || []).some((x) => String(x) === sid))
    return hit ? String(hit.path || '') : ''
  }
  /** @param {unknown} t */
  const clock = (t) => {
    const d = new Date(Number(t) || Date.now())
    /** @param {number} n */
    const p = (n) => String(n).padStart(2, '0')
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }
  // 上一次说这类事的时间：10 秒内不再说，连着进来几批时不刷屏（没说出去的留在队列里重试）
  let lastNoticeAt = 0
  /** 把攒下来的几件事交给她，用她自己的话说（facts 只给她看，不原样发出去）。
   * @param {unknown} items
   */
  async function noticeCompose(items) {
    /** @type {Array<{ kind?: string, title?: unknown, sessionId?: unknown, at?: unknown, tool?: unknown, reason?: unknown, questions?: Array<{ question?: unknown }> }>} */
    const list = Array.isArray(items) ? items : []
    if (!list.length || !hub) return false
    if (Date.now() - lastNoticeAt < 10000) return false
    const lines = list.map((it, i) => {
      const title = String(it.title || '未命名').slice(0, 40)
      const ws = workspaceOfSession(it.sessionId)
      const where = `会话「${title}」` + (ws ? `，在 ${ws.split('/').filter(Boolean).pop()} 这个项目里` : '')
      if (it.kind === 'approval') return `${i + 1}. [${clock(it.at)}] ${where}卡在「${it.tool || '某个工具'}」上，等他在 DSH 里点批准` + (it.reason ? `（原因：${String(it.reason).slice(0, 120)}）` : '')
      const q = (it.questions || []).map((x) => x?.question).filter(Boolean)[0] || '有个问题'
      return `${i + 1}. [${clock(it.at)}] ${where}在等他选：${String(q).slice(0, 80)}`
    })
    const facts = `他电脑上的 DSH 里有活卡住了，要他去 DSH 界面处理（现在 ${clock(Date.now())}；每一条是单独的一件事）：\n${lines.join('\n')}`
    const done = await herVoice.tell({ facts, fallback: `DSH 里有 ${list.length} 件事在等你处理：\n` + lines.map((l) => l.replace(/等他/g, '等你')).join('\n') })
    if (done) lastNoticeAt = Date.now()
    return Boolean(done)
  }

  return { workspaceList, workspaceOfSession, clock, noticeCompose }
}
