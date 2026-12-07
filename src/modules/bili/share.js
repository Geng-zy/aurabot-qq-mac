// Bilibili 群聊单队列分享节流与结构化分享摘要格式化（批次号严格匹配，防止并发错位或刷屏）。

import { canonicalVideoUrl, formatDurationSec } from './client.js'

/**
 * @param {{
 *   getQueueLimit?: () => number,
 *   getThrottleSec?: () => number,
 *   now?: () => number,
 * }} [deps]
 */
export function createBiliShareCoordinator({
  getQueueLimit = () => 1,
  getThrottleSec = () => 60,
  now = () => Date.now(),
} = {}) {
  /** @type {Map<string, { active: number, lastAt: number, batchSeq: number }>} */
  const byChat = new Map()

  /**
   * 群聊单队列与节流执行器（默认 queueLimit=1）。私聊不走群限流队列。
   * @template T
   * @param {{ chatId: string, kind: string }} chat
   * @param {(ctx: { batchId: number, isLatestBatch: () => boolean }) => Promise<T>} taskFn
   * @returns {Promise<{ ok: true, result: T } | { ok: false, reason: string }>}
   */
  async function runScoped(chat, taskFn) {
    const cid = String(chat?.chatId || '')
    if (chat?.kind !== 'group') {
      const result = await taskFn({ batchId: 0, isLatestBatch: () => true })
      return { ok: true, result }
    }
    const st = byChat.get(cid) || { active: 0, lastAt: 0, batchSeq: 0 }
    byChat.set(cid, st)
    const limit = Math.max(1, Number(getQueueLimit()) || 1)
    if (st.active >= limit) {
      return { ok: false, reason: `当前群已有视频分享任务正在处理（队列上限 ${limit}），请稍候再分享` }
    }
    const throttleMs = Math.max(0, Number(getThrottleSec()) || 0) * 1000
    const elapsed = now() - st.lastAt
    if (throttleMs > 0 && st.lastAt > 0 && elapsed < throttleMs) {
      const waitSec = Math.ceil((throttleMs - elapsed) / 1000)
      return { ok: false, reason: `本群 B 站分享冷却中，请 ${waitSec} 秒后再试` }
    }

    st.active += 1
    st.batchSeq += 1
    const batchId = st.batchSeq
    try {
      const result = await taskFn({ batchId, isLatestBatch: () => byChat.get(cid)?.batchSeq === batchId })
      st.lastAt = now()
      return { ok: true, result }
    } finally {
      st.active = Math.max(0, st.active - 1)
    }
  }

  /** @param {string} [chatId] */
  function reset(chatId) {
    if (chatId) byChat.delete(String(chatId))
    else byChat.clear()
  }

  return { runScoped, reset }
}

/**
 * 构建干净结构化分享文案（包含可点击官方链接、UP 主、时长与可选弹幕/字幕/视觉理解摘要）。
 * @param {{
 *   view: { bvid: string, page?: number, title: string, owner: { name: string }, durationSec: number, tname?: string, desc?: string, stat: { view: number, danmaku: number, like: number } },
 *   note?: string,
 *   visualSummary?: string,
 *   subtitlesExcerpt?: string,
 *   danmaku?: string[],
 *   comments?: Array<{ uname: string, message: string, like: number }>,
 *   privateChat?: boolean,
 * }} input
 */
export function formatShareSummary({ view, note = '', visualSummary = '', subtitlesExcerpt = '', danmaku = [], comments = [], privateChat = false }) {
  const link = canonicalVideoUrl(view.bvid, view.page || 1)
  const lines = [
    `📺 ${view.title}`,
    `UP主：${view.owner.name || '未知'} · 时长：${formatDurationSec(view.durationSec)}${view.tname ? ` · ${view.tname}` : ''}`,
    `播放 ${view.stat.view.toLocaleString()} · 点赞 ${view.stat.like.toLocaleString()} · 弹幕 ${view.stat.danmaku.toLocaleString()}`,
    `🔗 ${link}`,
  ]
  if (note) lines.push(`推荐语：${note}`)
  if (visualSummary) lines.push(`🎬 画面理解：${visualSummary.slice(0, 240)}`)
  if (subtitlesExcerpt) lines.push(`📝 字幕要点：${subtitlesExcerpt.slice(0, 200)}`)
  if (danmaku.length) lines.push(`💬 热门弹幕：${danmaku.slice(0, privateChat ? 6 : 4).join(' / ')}`)
  if (comments.length && privateChat) {
    const top = comments[0]
    lines.push(`🗨️ 热评（${top.uname}）：${top.message.slice(0, 140)}`)
  }
  return { link, text: lines.join('\n') }
}
