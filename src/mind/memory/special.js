// 生日/纪念日/认识周年，以及到点约定的投递状态。
/**
 * @typedef {import('../../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   now: () => number,
 *   deps: { tz: () => string, isOwner?: (id: unknown) => boolean, firstMet?: () => Array<{ id: string, firstSeen?: number, owner?: boolean }> },
 *   DAY: number,
 *   visibleIn: (e: MindEpisode | null | undefined, audienceWindow?: string) => boolean,
 *   visibleForRecall?: unknown,
 *   localParts: (t: number, tz: string) => { year: number, month: number, day: number },
 *   nameOf: (id: unknown) => string,
 *   row: (id: unknown) => MindEpisode | null,
 *   save: (e: MindEpisode) => void,
 * }} deps
 */
export function createSpecial({ store, now, deps, DAY, visibleIn, visibleForRecall: _visibleForRecall, localParts, nameOf, row, save }) {
  /** @param {{ within?: number, audienceWindow?: string }} [opts] */
  function specialDays({ within = 0, audienceWindow } = {}) {
    const tz = deps.tz()
    const at = now()
    /** @param {number} m @param {number} d */
    const md = (m, d) => `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    /** @type {Array<{ key: string, year: number, i: number }>} */
    const ahead = []
    for (let i = 0; i <= within; i++) {
      const p = localParts(at + i * DAY, tz)
      ahead.push({ key: md(p.month, p.day), year: p.year, i })
    }
    /** @param {unknown} id */
    const isOwner = (id) => Boolean(deps.isOwner?.(id))
    /** @type {Array<{ text: string, about: string, inDays: number, owner: boolean, self: boolean, kind: string }>} */
    const out = []
    const seen = new Set()
    /** @param {number} i */
    const label = (i) => (i === 0 ? '今天' : i === 1 ? '明天' : i === 2 ? '后天' : `${i} 天后`)
    for (const r of store.prep("SELECT * FROM episodes WHERE kind = 'date' AND status IN ('live', 'archived') ORDER BY at DESC LIMIT 300").all()) {
      const e = /** @type {MindEpisode} */ ({ ...r, data: JSON.parse(String(r.json || '{}')) })
      if (!visibleIn(e, audienceWindow)) continue
      const day = ahead.find((a) => a.key === e.data.yearly)
      if (!day) continue
      const key = (e.data.about || '') + '|' + e.data.yearly
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ text: `${label(day.i)}：${e.gist}`, about: e.data.about || '', inDays: day.i, owner: isOwner(e.data.about), self: e.data.about === 'self', kind: 'date' })
    }
    for (const p of deps.firstMet?.() || []) {
      if (!p.firstSeen) continue
      const f = localParts(p.firstSeen, tz)
      const day = ahead.find((a) => a.key === md(f.month, f.day) && a.year > f.year)
      if (!day) continue
      out.push({ text: `${label(day.i)}：和${p.owner ? '管理员' : nameOf(p.id)}认识满 ${day.year - f.year} 年`, about: p.id, inDays: day.i, owner: Boolean(p.owner), self: false, kind: 'met' })
    }
    return out.sort((a, b) => a.inDays - b.inDays)
  }

  /** @param {{ eligible?: (e: MindEpisode) => boolean }} [opts] */
  function dueNow({ eligible = () => true } = {}) {
    const at = now()
    return store.prep("SELECT * FROM episodes WHERE kind = 'intention' AND status = 'live' AND json_extract(json, '$.done') IS NULL AND json_extract(json, '$.nudged') IS NULL AND json_extract(json, '$.reminderUncertain') IS NULL AND json_extract(json, '$.reminderSending') IS NULL AND json_extract(json, '$.due') BETWEEN ? AND ? ORDER BY json_extract(json, '$.due'), id")
      .all(at - 24 * 60 * 60000, at).map((r) => /** @type {MindEpisode} */ ({ ...r, data: JSON.parse(String(r.json || '{}')) })).filter(eligible).slice(0, 5)
  }

  /** 按到期时间升序返回全部未完成、未投递的定时提醒（避免最近 200 条列表截断导致遗漏）。 @returns {MindEpisode[]} */
  function pendingReminders() {
    return store.prep("SELECT * FROM episodes WHERE kind = 'intention' AND status = 'live' AND json_extract(json, '$.done') IS NULL AND json_extract(json, '$.nudged') IS NULL AND json_extract(json, '$.reminderUncertain') IS NULL AND json_extract(json, '$.due') > 0 ORDER BY json_extract(json, '$.due'), id")
      .all().map((r) => /** @type {MindEpisode} */ ({ ...r, data: JSON.parse(String(r.json || '{}')) }))
  }

  /** @param {string} id @param {string} status */
  function setReminderDelivery(id, status) {
    return store.tx(() => {
      const e = row(id)
      if (!e || e.data.done) return false
      if (status === 'sending') {
        if (e.data.reminderSending != null || e.data.nudged != null || e.data.reminderUncertain != null) return false
        e.data.reminderSending = now()
      } else {
        delete e.data.reminderSending
        if (status === 'sent') e.data.nudged = now()
        if (status === 'uncertain') e.data.reminderUncertain = now()
      }
      save(e)
      return true
    })
  }

  return { specialDays, dueNow, pendingReminders, setReminderDelivery }
}
