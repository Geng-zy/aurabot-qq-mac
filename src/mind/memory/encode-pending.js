// 把所有停下来/等待补记的窗口都记一遍。
/**
 * @typedef {{ window: string, after?: unknown, through?: unknown }} RecoveryItem
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   now: () => number,
 *   deps: { tz: () => string },
 *   log: import('../../../types/aurabot-mind.d.ts').MindLog,
 *   dayKey: (t: number, tz: string) => string,
 *   encodeWindow: (w: string, opts?: Record<string, unknown>) => Promise<{ encoded?: number, waiting?: boolean, budget?: boolean, failed?: boolean, changed?: boolean }>,
 *   pendingWindows: () => Array<{ window: string, lastAt: number }>,
 *   cursorOf: (w: string) => number,
 * }} deps
 */
export function createEncodePending({ store, now, deps, log, dayKey, encodeWindow, pendingWindows, cursorOf }) {
  /** @param {{ force?: boolean, filter?: (window: string) => boolean }} [opts] */
  return async function encodePending({ force = false, filter } = {}) {
    let n = 0
    for (const w of pendingWindows()) {
      if (typeof filter === 'function' && !filter(w.window)) continue
      try {
        for (let i = 0; i < 20; i++) {
          const r = await encodeWindow(w.window, { force })
          n += r.encoded || 0
          if (!r.encoded && (r.waiting || r.budget || r.failed || cursorOf(w.window) >= Number(store.prep('SELECT MAX(id) AS m FROM perception WHERE window = ?').get(w.window)?.m || 0))) break
        }
      } catch (error) {
        log.warn(`记 ${w.window} 失败：`, error instanceof Error ? error.message : String(error))
      }
    }
    for (let i = 0; i < 20; i++) {
      if (store.get('budget.unlimitedDay') !== dayKey(now(), deps.tz())) break
      const recovery = store.get('encode.recovery', /** @type {RecoveryItem[]} */ ([]))[0]
      if (!recovery) break
      if (typeof filter === 'function' && !filter(recovery.window)) break
      const r = await encodeWindow(recovery.window, { recovery, through: recovery.through, force: true })
      n += r.encoded || 0
      if (r.budget || r.changed) break
      if (r.failed) continue
      const next = store.get('encode.recovery', /** @type {RecoveryItem[]} */ ([]))[0]
      if (next?.window === recovery.window && next.after === recovery.after && next.through === recovery.through) break
    }
    return n
  }
}
