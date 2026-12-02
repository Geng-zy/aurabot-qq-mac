// 显式定时提醒工具：set_reminder / close_reminder。
// 复用 mind.memory 持久化与 reminders.js 闹钟投递体系，严格校时间边界、数量上限及跨人/跨群越权隔离。

import { dayKey, zonedToEpoch } from '../core/clock.js'
import { defineTool, int, str } from '../tools/tools.js'
import { isReminderTargetAllowed } from './reminders.js'

const MIN_LEAD_MS = 10_000
const MAX_LEAD_MS = 365 * 86_400_000
const MAX_PER_WINDOW = 10
const MAX_GLOBAL_PENDING = 50

/**
 * 解析提醒时间：支持延迟分钟数、相对表达式（+15m / 2小时后）、明天 HH:mm、YYYY-MM-DD HH:mm 或 ISO。
 * @param {{ at?: unknown, delayMinutes?: unknown, nowMs: number, tz: string }} input
 * @returns {{ due?: number, error?: string }}
 */
export function parseReminderTime({ at, delayMinutes, nowMs, tz }) {
  if (delayMinutes !== undefined && delayMinutes !== '' && delayMinutes !== null) {
    const mins = Number(delayMinutes)
    if (!Number.isFinite(mins) || mins <= 0) return { error: 'delayMinutes 必须是大于 0 的分钟数' }
    const due = nowMs + Math.round(mins * 60_000)
    if (due - nowMs < MIN_LEAD_MS) return { error: '提醒时间至少要在当前时间 10 秒之后' }
    if (due - nowMs > MAX_LEAD_MS) return { error: '提醒时间跨度不能超过 365 天' }
    return { due }
  }

  const raw = String(at ?? '').trim()
  if (!raw) return { error: '请提供提醒时间（例如 +15m、2小时后、2026-12-03 09:00 或 delayMinutes）' }

  const relPlus = /^\+\s*(\d+(?:\.\d+)?)\s*(s|sec|秒|m|min|分|分钟|h|hr|小时|d|天)$/i.exec(raw)
  const relZh = /^(\d+(?:\.\d+)?)\s*(秒|分钟|分|小时|天)(?:后|之后)?$/.exec(raw)
  const rel = relPlus || relZh
  if (rel) {
    const val = Number(rel[1])
    const unit = rel[2].toLowerCase()
    const mul = unit.startsWith('s') || unit === '秒' ? 1000
      : unit.startsWith('m') || unit.startsWith('分') ? 60_000
        : unit.startsWith('h') || unit === '小时' ? 3_600_000
          : 86_400_000
    const due = nowMs + Math.round(val * mul)
    if (due - nowMs < MIN_LEAD_MS) return { error: '提醒时间至少要在当前时间 10 秒之后' }
    if (due - nowMs > MAX_LEAD_MS) return { error: '提醒时间跨度不能超过 365 天' }
    return { due }
  }

  const relDayHm = /^(今天|明天|后天)\s*(\d{1,2}):(\d{2})$/.exec(raw)
  if (relDayHm) {
    const offsetDays = relDayHm[1] === '明天' ? 1 : relDayHm[1] === '后天' ? 2 : 0
    const dayStr = dayKey(nowMs + offsetDays * 86_400_000, tz)
    const due = zonedToEpoch(`${dayStr} ${relDayHm[2].padStart(2, '0')}:${relDayHm[3]}`, tz)
    if (!due) return { error: `时间格式没认出来：${raw}` }
    if (due - nowMs < MIN_LEAD_MS) return { error: '不能设定已经过去的时间' }
    return { due }
  }

  const hmOnly = /^(\d{1,2}):(\d{2})$/.exec(raw)
  if (hmOnly) {
    const h = Number(hmOnly[1])
    const m = Number(hmOnly[2])
    if (h > 23 || m > 59) return { error: `无效时刻：${raw}` }
    const today = dayKey(nowMs, tz)
    let due = zonedToEpoch(`${today} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, tz)
    if (due && due <= nowMs + MIN_LEAD_MS) {
      const tomorrow = dayKey(nowMs + 86_400_000, tz)
      due = zonedToEpoch(`${tomorrow} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`, tz)
    }
    if (!due) return { error: `无效时刻：${raw}` }
    return { due }
  }

  const zoned = zonedToEpoch(raw, tz)
  const parsed = zoned ?? Date.parse(raw)
  if (!Number.isFinite(parsed)) return { error: `时间格式没认出来：${raw}` }
  if (parsed - nowMs < MIN_LEAD_MS) return { error: '不能设定已经过去或 10 秒内的时间' }
  if (parsed - nowMs > MAX_LEAD_MS) return { error: '提醒时间跨度不能超过 365 天' }
  return { due: parsed }
}

/**
 * @typedef {{ chatId: string, kind: string, userId?: string }} ReminderChat
 * @typedef {import('../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode
 * @param {{
 *   mind: ReturnType<typeof import('../mind/index.js').createMind>,
 *   mem: ReturnType<typeof import('../mind/index.js').createMind>['memory'],
 *   opts: { getConfig: () => Record<string, unknown> | null | undefined },
 *   now: () => number,
 *   isClosed: () => boolean,
 *   debug: () => boolean,
 *   ownerOf: () => string,
 *   isOwnerChat: (chatId: string) => boolean,
 *   notRemembered: (id: unknown) => boolean,
 *   refOfChat: (chatId: string) => string,
 *   checkAllowed: (cfg: Record<string, unknown>, target: { kind: string, chatId: string, userId: string }) => { allowed: boolean },
 *   windowOf: (chatId: string) => string,
 *   parseChat: (chatId: string) => { kind: string, id: string } | null,
 *   shortTime: (at: number, tz: string) => string,
 * }} deps
 */
export function createReminderTools({
  mind, mem, opts, now, isClosed, debug, ownerOf, isOwnerChat,
  notRemembered, refOfChat, checkAllowed, windowOf, parseChat, shortTime,
}) {
  /** @returns {MindEpisode[]} */
  function pendingReminderRows() {
    if (typeof mem.pendingReminders === 'function') return mem.pendingReminders()
    const rows = mem.list({ kind: 'intention', status: 'live', limit: 200 })
    /** @type {MindEpisode[]} */
    const out = []
    for (const item of rows) {
      const full = mem.row(item.id)
      if (!full || full.status !== 'live') continue
      if (full.data.done || full.data.nudged || full.data.reminderUncertain) continue
      if (!(Number(full.data.due) > 0)) continue
      out.push(full)
    }
    return out.sort((a, b) => Number(a.data.due || 0) - Number(b.data.due || 0))
  }

  /**
   * 校验并解析提醒投递目标：仅允许向已授权私聊（或管理员私聊）投递，严禁跨群或向他人越权设定。
   * @param {ReminderChat} chat
   * @param {boolean} ownerPrivate
   * @param {string} requestedTarget
   * @returns {{ ok: true, targetWindow: string } | { ok: false, message: string }}
   */
  function resolveAuthorizedTarget(chat, ownerPrivate, requestedTarget) {
    const currentWindow = windowOf(chat.chatId)
    const req = String(requestedTarget || '').trim()
    const targetWindow = req ? windowOf(req) : currentWindow
    if (req && !ownerPrivate && targetWindow !== currentWindow) {
      return { ok: false, message: '只有管理员在私聊里可以指定其他已授权私聊目标，不能替别人设提醒' }
    }
    const where = parseChat(targetWindow)
    if (!where || where.kind !== 'private') {
      return { ok: false, message: '定时提醒仅支持投递到已授权私聊会话，不支持群聊或系统会话' }
    }
    const allowed = isReminderTargetAllowed({
      isClosed,
      cfg: opts.getConfig(),
      ignoreDryRun: true,
      notRemembered,
      refOfChat,
      isOwnerChat,
      checkAllowed,
      target: { chatId: targetWindow, userId: where.id },
    })
    if (!allowed) {
      return { ok: false, message: '目标会话未开启白名单权限或已停用记忆，无法设定提醒' }
    }
    return { ok: true, targetWindow }
  }

  /** @param {{ chat?: ReminderChat, ownerTurn?: boolean | (() => boolean) }} [arg] */
  function tools({ chat, ownerTurn } = {}) {
    if (!chat || chat.kind === 'system') return []
    const currentWindow = windowOf(chat.chatId)
    const isOwnerTurn = () => isOwnerChat(currentWindow)
      && (typeof ownerTurn === 'function' ? ownerTurn() === true : ownerTurn === true)

    const setTool = defineTool({
      name: 'set_reminder',
      description: '设定一个明确时间点的定时提醒（基于心跳/闹钟调度，到点自动在授权私聊里提醒）。支持相对时间（如 +15m、2小时后）、HH:mm、YYYY-MM-DD HH:mm 或 delayMinutes。',
      properties: {
        text: str('到点要提醒的内容（不超过 200 字）'),
        at: str('触发时间：如 +15m、30分钟后、明天 08:30、2026-12-03 09:00'),
        delayMinutes: int('可选：多少分钟后提醒（与 at 二选一）'),
        targetChat: str('可选：仅管理员私聊可指定已授权私聊会话（如 qq:private:123）'),
      },
      required: ['text'],
      execute: async ({ text, at, delayMinutes, targetChat }) => {
        const cleanText = String(text || '').trim()
        if (!cleanText) return { ok: false, message: '要提醒什么内容？' }
        if (cleanText.length > 200) return { ok: false, message: '提醒内容太长了，请控制在 200 字以内' }

        const ownerPrivate = isOwnerTurn()
        const resolved = resolveAuthorizedTarget(chat, ownerPrivate, String(targetChat || ''))
        if (!resolved.ok) return { ok: false, message: resolved.message }

        const tz = mind.identity().timezone
        const parsed = parseReminderTime({ at, delayMinutes, nowMs: now(), tz })
        if (!parsed.due) return { ok: false, message: parsed.error || '请提供有效的提醒时间' }

        const pending = pendingReminderRows()
        if (pending.length >= MAX_GLOBAL_PENDING) {
          return { ok: false, message: `全局待触发提醒已达上限（${MAX_GLOBAL_PENDING} 条），请先关闭一些不再需要的提醒` }
        }
        const windowCount = pending.filter((e) => e.window === resolved.targetWindow).length
        if (windowCount >= MAX_PER_WINDOW) {
          return { ok: false, message: `当前会话待触发提醒已达上限（${MAX_PER_WINDOW} 条），请先清理旧提醒` }
        }

        if (debug()) {
          return { ok: true, id: 'debug-preview', due: parsed.due, message: `（调试模式未落盘）将定于 ${shortTime(parsed.due, tz)} 提醒：${cleanText}` }
        }

        const about = isOwnerChat(resolved.targetWindow) ? ownerOf() : refOfChat(resolved.targetWindow)
        const id = mem.insert({
          at: now(),
          window: resolved.targetWindow,
          gist: cleanText,
          kind: 'intention',
          importance: 0.85,
          about,
          due: parsed.due,
        })
        return {
          ok: true,
          id,
          due: parsed.due,
          targetChat: resolved.targetWindow,
          message: `已设定提醒 [${id}]：将于 ${shortTime(parsed.due, tz)} 提醒「${cleanText}」`,
        }
      },
    })

    const closeTool = defineTool({
      name: 'close_reminder',
      description: '查询未触发的定时提醒，或按提醒 ID / 关键词取消不再需要的提醒。调用时传 list=true（或留空参数）可查看当前授权范围内的待触发提醒列表。',
      properties: {
        what: str('要取消的提醒 ID（如 m:xxx）或内容关键词'),
        list: int('传 1（或 true）仅查询待触发列表，不取消'),
      },
      required: [],
      execute: async ({ what, list }) => {
        const ownerPrivate = isOwnerTurn()
        const tz = mind.identity().timezone
        const scoped = pendingReminderRows().filter((e) => ownerPrivate || (e.window === currentWindow && mem.visibleIn(e, currentWindow)))

        const query = String(what || '').trim()
        const onlyList = list === 1 || list === true || String(list) === 'true' || !query
        if (onlyList) {
          if (!scoped.length) return { ok: true, items: [], message: '当前没有未触发的定时提醒' }
          const lines = scoped.map((e) => `- [${e.id}] ${shortTime(Number(e.data.due || 0), tz)} · ${e.gist}`)
          return {
            ok: true,
            items: scoped.map((e) => ({ id: e.id, due: e.data.due, text: e.gist, window: e.window })),
            message: `当前有 ${scoped.length} 条待触发提醒：\n${lines.join('\n')}`,
          }
        }

        const exact = scoped.find((e) => e.id === query)
        const candidates = exact ? [exact] : scoped.filter((e) => e.gist.includes(query) || query.includes(e.gist))
        if (!candidates.length) return { ok: false, message: '在当前权限范围内没找到匹配的待触发提醒' }
        if (candidates.length > 1) {
          return {
            ok: false,
            message: '匹配到多条相似提醒，请改用精确编号：\n' + candidates.map((e) => `- [${e.id}] ${e.gist}`).join('\n'),
          }
        }
        const hit = candidates[0]
        if (debug()) return { ok: true, id: hit.id, message: `（调试模式）未实际修改：${hit.gist}` }
        const ok = mem.completeIntention(hit.id)
        return ok
          ? { ok: true, id: hit.id, message: `已取消提醒 [${hit.id}]：${hit.gist}` }
          : { ok: false, message: '取消失败，提醒可能已被关闭或不存在' }
      },
    })

    return [setTool, closeTool]
  }

  return { tools }
}
