// 记忆可见性/隐私：谁在哪个窗口能看到哪条经历，以及可分享/受限文本。
import { dayKey } from '../clock.js'
import { randomUUID } from 'node:crypto'

/** @typedef {import('../../../types/aurabot-mind.d.ts').MindStoreHandle} MindStoreHandle */
/** @typedef {import('../../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode */
/** @typedef {import('../../../types/aurabot-mind.d.ts').MindPlace} MindPlace */

/**
 * @typedef {import('../../../types/aurabot-mind.d.ts').MindPerceptionLine} VisibilityPerceptionLine
 * @typedef {{
 *   store: MindStoreHandle,
 *   deps: { isOwner?: (target: unknown) => boolean, isPrivateHistoryWindow: (w: unknown) => boolean, tz: () => string },
 *   place: (window: string | null | undefined) => MindPlace,
 *   row: (id: unknown) => MindEpisode | null,
 *   S: (k: string) => unknown,
 *   publicSourceLines: (gist: string, window: string, sources: number[]) => boolean,
 *   hasPrivateCue: (text: string) => boolean,
 *   privateContext: (line: VisibilityPerceptionLine, prev?: VisibilityPerceptionLine | null, next?: VisibilityPerceptionLine | null) => boolean,
 *   compact: (s: string) => string,
 *   getJointExperience: () => RegExp,
 *   anchorDates: (text: string, day: string) => string,
 *   relativeDayWords: RegExp,
 * }} VisibilityOpts
 */

/** @param {VisibilityOpts} opts */
export function createVisibility({ store, deps, place, row, S, publicSourceLines, hasPrivateCue, privateContext, compact, getJointExperience, anchorDates: anchorDatesFn, relativeDayWords: relativeDayWordsFn }) {
  const anchorDates = anchorDatesFn
  const relativeDayWords = relativeDayWordsFn
  /** @param {unknown} window @returns {boolean} */
  function ownerPrivate(window) {
    const p = place(String(window || ''))
    return p.kind === 'private' && Boolean(deps.isOwner?.(p.platform ? `${p.platform}:${p.id}` : p.id))
  }

  /** @param {MindEpisode | null | undefined} e @returns {boolean} */
  function shareSourceAllowed(e) {
    return Boolean(e && ownerPrivate(e.window) && !e.data.secret && !e.data.privateOnly && !e.data.needsRecompute)
  }
  /** @param {MindEpisode} e */
  const hasSecretScope = (e) => e.data.secret === true
  const audienceRevision = () => String(store.get('memory.audienceRevision', 'persona-audience-v1'))
  const touchAudience = () => store.set('memory.audienceRevision', randomUUID())
  /** 内心整理可以读取全部经历。对话和模块只拿得到当前会话有权看到的内容。
   * @param {MindEpisode | null | undefined} e
   * @param {string | null | undefined} [window]
   * @param {Set<string>} [path]
   * @returns {boolean}
   */
  function visibleIn(e, window, path = new Set()) {
    if (!e || e.data.needsRecompute || e.data.shareRevoked) return false
    if (window === undefined) return true
    if (path.has(e.id)) return false
    const { data } = e
    if (data.audienceOnly && e.window !== window) return false
    // 任何私聊来源都不能进入别的会话；管理员私聊的跨会话回忆由 visibleForAudience 明确放行。
    if (e.window && e.window !== window && place(e.window).kind === 'private' && !(window === '' && !ownerPrivate(e.window))) return false
    if (data.privateOnly) {
      if (!ownerPrivate(window)) return false
    }
    if ((data.kind === 'dream' && !Array.isArray(data.from)) || (!e.window && data.kind === 'belief' && data.speaker === 'self')) return false
    if ((hasSecretScope(e) || deps.isPrivateHistoryWindow(e.window)) && (!window || e.window !== window)) return false
    if (data.publicSource) {
      const original = row(String(data.publicSource))
      if (!original || !shareSourceAllowed(original)) return false
      if (data.kind === 'shared-note') {
        if (!ownerPrivate(window) && !data.shareWith?.includes(String(window || ''))) return false
      } else if ((S('ownerEverydayExcerpts') === false && window !== original.window) ||
        getJointExperience().test(compact(e.gist)) || !original.data.sources?.length || !publicSourceLines(e.gist, original.window || '', original.data.sources)) return false
    }
    /** @type {string[]} */
    const sources = [
      ...(Array.isArray(data.audienceShares) ? data.audienceShares.map(String) : []),
      ...(Array.isArray(data.derivedFrom) ? data.derivedFrom.map(String) : []),
      ...(Array.isArray(data.from) ? data.from.map(String) : []),
      ...(Array.isArray(data.promptSources) ? data.promptSources.map(String) : []),
      data.outdated?.by ? String(data.outdated.by) : '',
      data.rewrittenWith ? String(data.rewrittenWith) : '',
    ].filter(Boolean)
    if (!sources.length) return true
    path.add(e.id)
    const visible = sources.every((id) => visibleIn(row(id), window, path))
    path.delete(e.id)
    return visible
  }
  /** 她自己想起事情时，用的是同一份记忆：不按窗口裁剪。隐私在出站时再拦。
   * @param {MindEpisode | null | undefined} e
   * @returns {boolean}
   */
  function visibleForRecall(e) {
    if (!e || e.data.needsRecompute || e.data.shareRevoked) return false
    if ((e.data.kind === 'dream' && !Array.isArray(e.data.from)) || (!e.window && e.data.kind === 'belief' && e.data.speaker === 'self')) return false
    return true
  }

  /** 对话/上下文召回：管理员私聊保持同一份记忆，其他窗口必须按收件人范围过滤。
   * @param {MindEpisode | null | undefined} e
   * @param {string | null | undefined} audienceWindow
   * @returns {boolean}
   */
  function visibleForAudience(e, audienceWindow) {
    if (audienceWindow === undefined || audienceWindow === null) return visibleForRecall(e)
    if (audienceWindow === '' && e?.window && place(e.window).kind === 'private') return false
    if (ownerPrivate(audienceWindow)) return visibleForRecall(e)
    return visibleIn(e, audienceWindow)
  }

  /** @param {number} source @param {string | undefined} window @returns {boolean} */
  function sourceVisible(source, window) {
    const line = /** @type {{ window: string } | undefined} */ (store.prep('SELECT window FROM perception WHERE id = ?').get(source))
    if (!line || (deps.isPrivateHistoryWindow(line.window) && line.window !== window)) return false
    return /** @type {{ id: string }[]} */ (store.prep("SELECT id FROM episodes WHERE EXISTS (SELECT 1 FROM json_each(episodes.json, '$.sources') WHERE value = ?)").all(source))
      .every(({ id }) => visibleIn(row(id), window))
  }

  /** @param {MindEpisode} e @returns {Array<VisibilityPerceptionLine & { id: number }>} */
  function originalLines(e) {
    const ids = Array.isArray(e.data.sources) ? e.data.sources : []
    if (!e.window || !ids.length) return []
    const get = store.prep('SELECT id, at, who, dir, text, json FROM perception WHERE window = ? AND id = ?')
    return [...new Set(ids)].map((id) => /** @type {(VisibilityPerceptionLine & { id: number }) | undefined} */ (get.get(e.window, id)))
      .filter(/** @type {(x: (VisibilityPerceptionLine & { id: number }) | undefined) => x is VisibilityPerceptionLine & { id: number }} */ ((x) => Boolean(x)))
      .sort((a, b) => a.at - b.at || a.id - b.id)
  }

  /** @param {MindEpisode} e @param {string | undefined} audienceWindow @returns {VisibilityPerceptionLine[]} */
  function visibleOriginalLines(e, audienceWindow) {
    return originalLines(e).filter((line) => {
      if (!sourceVisible(line.id, audienceWindow)) return false
      const parsed = JSON.parse(line.json || '{}')
      /** @type {unknown[]} */
      const shares = Array.isArray(parsed?.audienceShares) ? parsed.audienceShares : []
      return shares.every((id) => visibleIn(row(String(id)), audienceWindow))
    })
  }

  /** 只在来源确实落在同一天时，才给摘要里的相对日期定锚。
   * @param {VisibilityPerceptionLine[]} lines
   * @returns {string}
   */
  function sourceDay(lines) {
    if (!lines.length) return ''
    const tz = deps.tz()
    const first = dayKey(lines[0].at, tz)
    return lines.every((line) => dayKey(line.at, tz) === first) ? first : ''
  }

  /** @param {MindEpisode} e @param {string} text @returns {string} */
  const memorySummary = (e, text) => !text || ['public-note', 'shared-note'].includes(String(e.data.kind || '')) || !relativeDayWords.test(text)
    ? text : anchorDates(text, sourceDay(originalLines(e)))

  /** @param {string} ownerWindow @param {string | undefined} audience @returns {string[]} */
  function protectedText(ownerWindow, audience) {
    const rows = /** @type {(Record<string, unknown> & { json: string, gist?: string, detail?: string, window: string })[]} */ (
      store.prep("SELECT * FROM episodes WHERE kind = 'shared-note' OR (kind = 'public-note' AND ?) OR json_extract(json, '$.privateOnly') = 1 OR json_extract(json, '$.secret') = 1 ORDER BY at DESC LIMIT 250").all(Number(S('ownerEverydayExcerpts') === false))
    )
    /** @type {string[]} */
    const values = []
    for (const r of rows) {
      const e = /** @type {MindEpisode} */ ({ ...r, data: JSON.parse(r.json) })
      if ((e.data.kind === 'shared-note' || e.data.kind === 'public-note' || e.data.privateOnly || hasSecretScope(e) || deps.isPrivateHistoryWindow(e.window)) && !visibleIn(e, audience)) {
        if (e.gist) values.push(e.gist)
        if (e.detail) values.push(e.detail)
      }
    }
    if (ownerWindow) {
      const lines = /** @type {{ at: number, text: string }[]} */ (
        store.prep("SELECT at, text FROM perception WHERE window = ? AND dir = 'in' ORDER BY id DESC LIMIT 200").all(ownerWindow).reverse()
      )
      for (const [index, line] of lines.entries()) {
        if (hasPrivateCue(line.text) || privateContext(line, lines[index - 1], lines[index + 1])) values.push(line.text)
      }
    }
    return values.filter(Boolean)
  }

  /** @param {string} audience @returns {string[]} */
  function sharedText(audience) {
    return sharesIn(audience).map((e) => e.gist)
  }

  /** @param {string} audience @returns {MindEpisode[]} */
  function sharesIn(audience) {
    return /** @type {{ id: string }[]} */ (store.prep("SELECT id FROM episodes WHERE kind = 'shared-note' AND json_extract(json, '$.shareWith[0]') = ?").all(audience))
      .map(({ id }) => row(id))
      .filter(/** @type {(e: MindEpisode | null) => e is MindEpisode} */ ((e) => visibleIn(e, audience)))
  }

  /** @param {string} audience @returns {string[]} */
  function restrictedShareText(audience) {
    return /** @type {{ id: string }[]} */ (store.prep("SELECT id FROM episodes WHERE kind = 'shared-note' ORDER BY at DESC LIMIT 250").all())
      .map(({ id }) => row(id))
      .filter(/** @type {(e: MindEpisode | null) => e is MindEpisode} */ ((e) => Boolean(e) && !visibleIn(e, audience)))
      .map((e) => e.gist)
  }


  return { ownerPrivate, shareSourceAllowed, hasSecretScope, audienceRevision, touchAudience, visibleIn, visibleForRecall, visibleForAudience, sourceVisible, originalLines, visibleOriginalLines, sourceDay, memorySummary, protectedText, sharedText, sharesIn, restrictedShareText }
}
