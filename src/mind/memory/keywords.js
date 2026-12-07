// 线索词命中：全文索引/字面查找，并按词的分量归一。
import { keywords } from './words.js'

/**
 * @typedef {import('../../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   visibleIn?: unknown,
 *   visibleForRecall?: unknown,
 *   visibleForAudience: (e: MindEpisode | null | undefined, audienceWindow: string | null | undefined) => boolean,
 *   row: (id: unknown) => MindEpisode | null,
 *   rows?: (ids: unknown[]) => Map<string, MindEpisode>,
 * }} deps
 */
export function createKeywordHits({ store, visibleIn: _visibleIn, visibleForRecall: _visibleForRecall, visibleForAudience, row, rows }) {
  const ftsQ = () => store.prep("SELECT e.id FROM episodes_fts f JOIN episodes e ON e.rowid = f.rowid WHERE episodes_fts MATCH ? AND e.status = 'live' LIMIT 30")
  const likeQ = () => store.prep("SELECT id FROM episodes WHERE status = 'live' AND (gist LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\') ORDER BY at DESC LIMIT 30")
  /** @param {string} text @param {string | null} [audienceWindow] */
  return function keywordHits(text, audienceWindow) {
    /** @type {Map<string, number>} */
    const got = new Map()
    /** @type {Array<{ ids: string[], weight: number }>} */
    const rawTerms = []
    for (const { w, weight } of keywords(text)) {
      /** @type {string[]} */
      let ids = []
      try {
        ids = [...w].length >= 3
          ? ftsQ().all('"' + w.replace(/"/g, '""') + '"').map((r) => String(r.id))
          : likeQ().all(...Array(2).fill('%' + w.replace(/[%_\\]/g, (c) => '\\' + c) + '%')).map((r) => String(r.id))
      } catch {}
      rawTerms.push({ ids: [...new Set(ids)], weight })
    }
    /** @type {Map<string, MindEpisode>} */
    let rowMap = new Map()
    if (audienceWindow !== undefined) {
      const allIds = [...new Set(rawTerms.flatMap((t) => t.ids))]
      if (rows) rowMap = rows(allIds)
      else for (const id of allIds) { const e = row(id); if (e) rowMap.set(id, e) }
    }
    const found = rawTerms.map(({ ids, weight }) => {
      const filtered = audienceWindow !== undefined
        ? ids.filter((id) => visibleForAudience(rowMap.get(id) ?? null, audienceWindow))
        : ids
      return { ids: filtered, weight: filtered.length >= 30 ? weight * 0.25 : weight }
    })
    const hit = found.filter((t) => t.ids.length)
    if (!hit.some((t) => t.ids.length < 30)) return got
    const total = hit.reduce((n, t) => n + t.weight, 0)
    for (const { ids, weight } of found) for (const id of ids) got.set(id, (got.get(id) || 0) + weight)
    for (const [id, n] of got) got.set(id, Math.min(1, n / Math.min(total, 3)))
    return got
  }
}
