// 睡前的「淡化与归档」：情绪变淡一点、想不起来的归档（数据不删，面板里看得到）。
// 从 memory/sleep.js 抽出来：这两个动作只碰已经存着的经历，与回放/做梦无关。

import { retention } from './curve.js'

const DAY = 86400000

/**
 * @typedef {import('../../../types/aurabot-mind.d.ts').MindEpisode} MindEpisode
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   mem: { save: (e: MindEpisode) => void, rOf: (e: MindEpisode, at?: number) => number },
 *   now: () => number,
 *   setting: (k: string) => unknown,
 * }} deps
 */
export function createForget({ store, mem, now, setting }) {
  /** @param {string} k */
  const S = (k) => setting('memory.' + k)
  /** @param {unknown} x */
  const clamp01 = (x) => Math.min(1, Math.max(0, Number(x) || 0))

  /** @param {number} since */
  function soften(since) {
    const k = Number(setting('emotion.sleepSoften')) || 0
    if (k <= 0) return 0
    let n = 0
    store.tx(() => {
      for (const r of store.prep("SELECT id, at, window, gist, detail, strength, stability, last_recall, status, json FROM episodes WHERE at >= ? AND json_extract(json, '$.emotion') IS NOT NULL AND json_extract(json, '$.softened') IS NULL").all(since)) {
        const e = /** @type {MindEpisode} */ ({ ...r, data: JSON.parse(String(r.json || '{}')) })
        if (!e.data.emotion || e.data.softened) continue
        e.data.emotion.intensity = clamp01(e.data.emotion.intensity * (1 - k))
        e.data.softened = true
        mem.save(e)
        n++
      }
    })
    return n
  }

  /** 想不起来的归档（数据不删，管理员在面板里看得到，加强一下就回来）。 */
  function archive() {
    const tip = Number(S('levelTip'))
    const forgetting = S('forgetting')
    let n = 0
    const at = now()
    store.tx(() => {
      for (const r of store.prep("SELECT id, at, window, gist, detail, strength, stability, last_recall, status, kind, json FROM episodes WHERE status = 'live'").all()) {
        // 先按索引列算遗忘曲线：仍高于提示线的记忆无需 JSON.parse，直接跳过
        const est = retention(Number(r.stability), at - (Number(r.last_recall) || Number(r.at) || at), forgetting)
        if (est >= tip) continue
        const e = /** @type {MindEpisode} */ ({ ...r, data: JSON.parse(String(r.json || '{}')) })
        // 还没到时间的约定不归档；没说时间、很久没想起的会和别的事一样慢慢淡忘
        if (e.data.kind === 'intention' && !e.data.done && e.data.due && e.data.due > at - 3 * DAY) continue
        if (mem.rOf(e, at) < tip) { e.status = 'archived'; mem.save(e); n++ }
      }
    })
    return n
  }


  return { soften, archive }
}
