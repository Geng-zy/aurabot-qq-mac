// 编码游标、待记窗口和按窗口记到指定位置。
/**
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   encodeWindow: (w: string, opts?: Record<string, unknown>) => Promise<{ encoded?: number, failed?: boolean }>,
 * }} deps
 */
export function createEncodingState({ store, encodeWindow }) {
  /** @param {string} window */
  function cursorOf(window) {
    return Number(store.get('encode.cursor.' + window, 0)) || 0
  }

  /** @param {string} window */
  function pendingThrough(window) {
    const latest = Number(store.prep('SELECT MAX(id) AS id FROM perception WHERE window = ?').get(window)?.id || 0)
    return latest > cursorOf(window) ? latest : 0
  }

  /** @param {string} window @param {number} through @param {() => boolean} isCurrent */
  async function encodeThrough(window, through, isCurrent) {
    let count = 0
    while (isCurrent() && cursorOf(window) < through) {
      const before = cursorOf(window)
      const result = await encodeWindow(window, { force: true, through })
      count += result.encoded || 0
      if (result.failed || cursorOf(window) <= before) break
    }
    return count
  }

  function pendingWindows() {
    const rows = /** @type {Array<{ window: string, last: number, lastAt: number }>} */ (store.prep('SELECT window, MAX(id) AS last, MAX(at) AS lastAt FROM perception GROUP BY window').all())
    return rows.filter((r) => r.last > cursorOf(r.window)).map((r) => ({ window: r.window, lastAt: r.lastAt }))
  }

  return { cursorOf, pendingThrough, encodeThrough, pendingWindows }
}
