// 面板查询：列表、来源统计、关联、展开一条回忆。
import { sanitizeMemoryGist } from './text.js'

/**
 * @typedef {import('../../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   now: () => number,
 *   place: (window: string | null | undefined) => import('../../../types/aurabot-mind.d.ts').MindPlace,
 *   rOf: (e: MindEpisode, at?: number) => number,
 *   levelOf: (r: number, cueSim: number, levels: Record<string, number>) => 'clear' | 'vague' | 'tip' | null,
 *   levels: () => Record<string, number>,
 *   shareSourceAllowed: (e: MindEpisode | null) => boolean,
 *   visibleIn: (e: MindEpisode, audienceWindow: string) => boolean,
 *   visibleForRecall?: unknown,
 *   render: (e: MindEpisode, level: 'clear' | 'vague' | 'tip', compact?: boolean) => string,
 *   visibleOriginalLines: (e: MindEpisode, audienceWindow?: string) => Array<import('../../../types/aurabot-mind.d.ts').MindPerceptionLine>,
 *   row: (id: string) => MindEpisode | null,
 * }} deps
 */
export function createPanel({ store, now, place, rOf, levelOf, levels, shareSourceAllowed, visibleIn, visibleForRecall: _visibleForRecall, render, visibleOriginalLines, row }) {
  // ---------- 给面板看 ----------
  /** 面板：按状态、种类、关键字列出（3 字符以上走 FTS5 全文索引，短词在 gist/detail 上做转义 LIKE）。
   * @param {{ status?: string, limit?: number, offset?: number, kind?: string, q?: string }} [opts]
   */
  function list({ status = 'live', limit = 100, offset = 0, kind, q = '' } = {}) {
    const at = now()
    /** @param {unknown} x */
    const like = (x) => '%' + String(x).replace(/[%_\\]/g, (c) => '\\' + c) + '%'
    const where = ['status = ?', "coalesce(json_extract(json, '$.shareRevoked'), 0) = 0"]
    /** @type {unknown[]} */
    const args = [status]
    if (kind) { where.push('kind = ?'); args.push(String(kind)) }
    const needle = String(q || '').replace(/\0/g, '').trim()
    const useFts = needle && [...needle].length >= 3
    if (needle) {
      if (useFts) {
        where.push('rowid IN (SELECT rowid FROM episodes_fts WHERE episodes_fts MATCH ?)')
        args.push('"' + needle.replace(/"/g, '""') + '"')
      } else {
        where.push("(gist LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')")
        args.push(like(needle), like(needle))
      }
    }
    let rows = []
    try {
      rows = store.prep(`SELECT * FROM episodes WHERE ${where.join(' AND ')} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset)
    } catch {
      if (!useFts) return []
      const fallbackWhere = [...where.slice(0, -1), "(gist LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')"]
      const fallbackArgs = [...args.slice(0, -1), like(needle), like(needle)]
      rows = store.prep(`SELECT * FROM episodes WHERE ${fallbackWhere.join(' AND ')} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...fallbackArgs, limit, offset)
    }
    return rows.map((r) => {
      const e = /** @type {MindEpisode} */ ({ ...r, data: JSON.parse(String(r.json || '{}')) })
      const rv = rOf(e, at)
      const gist = sanitizeMemoryGist(e.gist) || e.gist
      return { id: e.id, at: e.at, window: e.window, platform: place(e.window).platform || '', gist, detail: e.detail, kind: e.data.kind, r: rv, level: levelOf(rv, 1, levels()), stability: e.stability, original: e.data.original || null, emotion: e.data.emotion || null, outdated: e.data.outdated || null, toldTo: e.data.toldTo || null, privateOnly: e.data.privateOnly === true, canShare: Boolean(shareSourceAllowed(e)), shareWith: e.data.shareWith || null }
    })
  }
  /** @param {string} status */
  function sourceCounts(status) {
    /** @type {Map<string, number>} */
    const result = new Map()
    const rows = store.prep('SELECT window, COUNT(*) AS n FROM episodes WHERE status = ? GROUP BY window').all(status)
    for (const r of rows) {
      const platform = place(/** @type {string | null | undefined} */ (r.window)).platform || ''
      result.set(platform, (result.get(platform) || 0) + Number(r.n || 0))
    }
    return [...result].map(([platform, count]) => ({ platform, count })).sort((a, b) => b.count - a.count)
  }

  /** @param {string} id @param {{ canRead?: (e: MindEpisode) => boolean }} [opts] */
  function related(id, { canRead = () => true } = {}) {
    const root = row(id)
    if (!root || !['live', 'archived'].includes(root.status) || root.data.needsRecompute) return []
    const rows = store.prep(`SELECT b AS id, kind, weight FROM links WHERE a = ?
      UNION ALL SELECT a AS id, kind, weight FROM links WHERE b = ? ORDER BY weight DESC, id LIMIT 12`).all(id, id)
    /** @type {Map<string, string>} */
    const found = new Map()
    for (const edge of rows) {
      const eid = String(edge.id)
      if (!found.has(eid)) found.set(eid, String(edge.kind))
    }
    for (const key of ['derivedFrom', 'from']) {
      if (!Array.isArray(root.data[key])) continue
      for (const source of root.data[key].slice(0, 12)) if (typeof source === 'string') found.set(source, 'source')
    }
    return [...found].flatMap(([key, relation]) => {
      if (key === id) return []
      const other = row(key)
      if (!other || !['live', 'archived'].includes(other.status) || other.data.needsRecompute || !canRead(other)) return []
      return [{ id: key, relation, at: other.at, gist: other.gist, kind: other.data.kind, platform: place(other.window).platform || '' }]
    }).slice(0, 12)
  }

  /** 只展开一跳。原始经历和每个相邻经历都按实际接收会话核对可见性。 @param {string} id @param {{ audienceWindow?: string }} [opts] */
  function recallMore(id, { audienceWindow = '' } = {}) {
    const entry = row(id)
    /** @param {MindEpisode} e */
    const canRecall = (e) => e.status === 'live' && visibleIn(e, audienceWindow)
    if (!entry || !canRecall(entry)) return null
    const level = levelOf(rOf(entry), 1, levels())
    if (!level || (level === 'tip' && entry.data.kind !== 'pending')) return null
    const neighbors = related(entry.id, { canRead: canRecall }).flatMap(({ id: nid }) => {
      const e = row(nid)
      if (!e || !canRecall(e)) return []
      const clarity = levelOf(rOf(e), 1, levels())
      return !clarity || clarity === 'tip' ? [] : [{ id: nid, at: e.at, text: render(e, clarity, true).slice(0, 180) }]
    }).slice(0, 4)
    const evidence = visibleOriginalLines(entry, audienceWindow)
      .slice(0, 10).map(({ at, who, dir, text }) => ({ at, who, dir, text: String(text || '').slice(0, 200) }))
    return { id: entry.id, at: entry.at, text: render(entry, level).slice(0, 600), related: neighbors, evidence }
  }

  function counts() {
    return Object.fromEntries(store.prep('SELECT status, COUNT(*) AS n FROM episodes GROUP BY status').all().map((r) => [r.status, r.n]))
  }


  return { list, sourceCounts, related, recallMore, counts }
}
