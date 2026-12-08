// 想起来会加强记忆，并按概率排进睡眠改写。
import { afterRecall } from './curve.js'

/**
 * @typedef {import('../../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   now: () => number,
 *   S: (k: string) => unknown,
 *   row: (id: unknown) => MindEpisode | null,
 *   rOf: (e: MindEpisode, at?: number) => number,
 *   save: (e: MindEpisode) => void,
 *   queueJob: (kind: string, ref: string, data?: Record<string, unknown>) => void,
 *   state: () => ({ valence?: number } | null | undefined),
 *   random: () => number,
 * }} deps
 */
export function createStrengthen({ store, now, S, row, rOf, save, queueJob, state, random }) {
  /** @param {string[]} ids */
  return function strengthen(ids) {
    const at = now()
    store.tx(() => {
      for (const id of ids) {
        const e = row(id)
        if (!e) continue
        const r = rOf(e, at)
        e.stability = afterRecall(e.stability, r, Number(S('spacingBonus')))
        e.last_recall = at
        e.data.hits = (e.data.hits || 0) + 1
        save(e)
        const p = Number(S('reconsolidation')) || 0
        if (p > 0 && random() < p && !['intention', 'pending', 'dream', 'public-note', 'shared-note'].includes(String(e.data.kind || ''))) {
          queueJob('reconsolidate', id, { mood: (state() || {}).valence || 0, at })
        }
      }
    })
  }
}
