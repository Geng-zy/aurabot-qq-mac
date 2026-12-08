// 向量：找「意思相近」的记忆。只决定相似，不决定记多久。
// 向量存在本机数据库里；算向量要调外部接口（默认 SiliconFlow 上免费的 BAAI/bge-m3）。

/** 存在库里的向量 → 内存里的索引（单位化后点积就是余弦）。 @param {import('../../../types/aurabot-mind.d.ts').MindStoreHandle} store */
export function createVectorIndex(store) {
  /** @typedef {{ model: string, dim: number, vec: Float32Array }} VecEntry */
  /** @typedef {{ byId: Map<string, VecEntry>, buckets: Map<string, { model: string, dim: number, entries: Map<string, Float32Array> }> }} VecState */
  /** @type {VecState | null} */
  let state = null
  /** @param {string} model @param {number} dim */
  const bucketKey = (model, dim) => `${model}\u0000${dim}`
  /** @param {ArrayLike<number>} arr */
  const unit = (arr) => {
    const v = Float32Array.from(arr)
    let n = 0
    for (const x of v) n += x * x
    n = Math.sqrt(n) || 1
    for (let i = 0; i < v.length; i++) v[i] /= n
    return v
  }
  /**
   * 同步更新 byId 与 (model, dim) 分桶；entry 为 null 时从桶和索引移除。
   * @param {{ byId: Map<string, VecEntry>, buckets: Map<string, { model: string, dim: number, entries: Map<string, Float32Array> }> }} s
   * @param {string} id
   * @param {VecEntry | null | undefined} entry
   */
  function setCacheEntry(s, id, entry) {
    const prev = s.byId.get(id)
    if (prev) {
      const oldBucket = s.buckets.get(bucketKey(prev.model, prev.dim))
      if (oldBucket) {
        oldBucket.entries.delete(id)
        if (!oldBucket.entries.size) s.buckets.delete(bucketKey(prev.model, prev.dim))
      }
      s.byId.delete(id)
    }
    if (!entry) return
    s.byId.set(id, entry)
    const bk = bucketKey(entry.model, entry.dim)
    let bucket = s.buckets.get(bk)
    if (!bucket) {
      bucket = { model: entry.model, dim: entry.dim, entries: new Map() }
      s.buckets.set(bk, bucket)
    }
    bucket.entries.set(id, entry.vec)
  }
  function load() {
    if (state) return state
    /** @type {VecState} */
    const next = { byId: new Map(), buckets: new Map() }
    for (const r of /** @type {Array<{ id: string, model: string, dim: number, vec: Uint8Array }>} */ (store.prep('SELECT id, model, dim, vec FROM vectors').all())) {
      const b = r.vec
      const dim = Number(r.dim) || 0
      if (!b || dim <= 0 || b.byteLength < dim * 4) continue
      const f32 = b.byteOffset % 4 === 0
        ? new Float32Array(b.buffer, b.byteOffset, dim)
        : new Float32Array(b.slice(0, dim * 4).buffer)
      const vec = unit(f32)
      setCacheEntry(next, r.id, { model: r.model, dim: vec.length, vec })
    }
    state = next
    return state
  }
  /** @param {string} id @param {string} model @param {ArrayLike<number>} vec @param {string | null} [textHash] */
  function put(id, model, vec, textHash = null) {
    const key = String(id)
    const mod = String(model)
    const cur = load()
    const prev = cur.byId.get(key)
    store.prep('INSERT INTO vectors (id, model, dim, text_hash, vec) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET model = excluded.model, dim = excluded.dim, text_hash = excluded.text_hash, vec = excluded.vec')
      .run(key, mod, vec.length, textHash, new Uint8Array(new Float32Array(vec).buffer))
    const normalized = unit(vec)
    setCacheEntry(cur, key, { model: mod, dim: normalized.length, vec: normalized })
    store.onRollback?.(() => {
      if (state) setCacheEntry(state, key, prev || null)
    })
  }
  /** @param {string} id */
  function remove(id) {
    const key = String(id)
    const cur = load()
    const prev = cur.byId.get(key)
    store.prep('DELETE FROM vectors WHERE id = ?').run(key)
    setCacheEntry(cur, key, null)
    if (prev) {
      store.onRollback?.(() => {
        if (state) setCacheEntry(state, key, prev)
      })
    }
  }
  /** @param {string} id @param {string} [model] */
  function has(id, model) {
    const v = load().byId.get(String(id))
    return Boolean(v && (!model || v.model === model))
  }
  /** 和 query 最像的若干条（按 (model, dim) 分桶，跳过异构维度比较）。
   * @param {ArrayLike<number> | null | undefined} query
   * @param {{ model?: string, limit?: number, min?: number, filter?: (id: string) => boolean }} [opts]
   */
  function search(query, { model, limit = 50, min = 0, filter } = {}) {
    if (!query || !query.length) return []
    const q = unit(query)
    const dim = q.length
    const cur = load()
    const out = []
    const targetBuckets = model
      ? (cur.buckets.get(bucketKey(model, dim)) ? [cur.buckets.get(bucketKey(model, dim))] : [])
      : [...cur.buckets.values()].filter((b) => b.dim === dim)
    for (const bucket of targetBuckets) {
      if (!bucket) continue
      for (const [id, vec] of bucket.entries) {
        if (filter && !filter(id)) continue
        let dot = 0
        for (let i = 0; i < dim; i++) dot += q[i] * vec[i]
        if (dot >= min) out.push({ id, sim: dot })
      }
    }
    out.sort((a, b) => b.sim - a.sim)
    return out.slice(0, limit)
  }
  /** 两条记忆之间的相似度；有一条没向量或模型/维度不同返回 0。 @param {string} a @param {string} b */
  function similarity(a, b) {
    const cur = load()
    const x = cur.byId.get(String(a))
    const y = cur.byId.get(String(b))
    if (!x || !y || x.dim !== y.dim || x.model !== y.model) return 0
    let dot = 0
    for (let i = 0; i < x.dim; i++) dot += x.vec[i] * y.vec[i]
    return dot
  }
  return { put, remove, has, search, similarity, reset: () => { state = null } }
}

/**
 * OpenAI 兼容的 /embeddings 接口。
 * @param {{ url: () => string, model: () => string, key: () => string, fetch?: typeof fetch, timeoutMs?: number }} o
 */

// ---------- 向量进度（B35 从 vector-state.js 合并进来） ----------
/**
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   getEmbedModel: () => string,
 *   isEmbedConnected: () => boolean,
 *   isEmbeddingReady?: () => boolean | undefined,
 * }} deps
 */
export function createVectorState({ store, getEmbedModel, isEmbedConnected, isEmbeddingReady }) {
  const canEmbed = () => Boolean(isEmbedConnected()) && (isEmbeddingReady?.() ?? true)

  /** @param {number} [limit] */
  function staleVectorIds(limit = 500) {
    return store.prep(`SELECT e.id FROM episodes e LEFT JOIN vectors v ON v.id = e.id
      WHERE e.status = 'live' AND (v.id IS NULL OR v.model != ?) ORDER BY e.at DESC LIMIT ?`).all(getEmbedModel(), limit).map((r) => String(r.id))
  }

  function vectorProgress() {
    const model = getEmbedModel()
    const total = Number(store.prep("SELECT COUNT(*) AS n FROM episodes WHERE status = 'live'").get()?.n || 0)
    const done = Number(store.prep("SELECT COUNT(*) AS n FROM episodes e JOIN vectors v ON v.id = e.id WHERE e.status = 'live' AND v.model = ?").get(model)?.n || 0)
    return { done, total, model }
  }

  return { staleVectorIds, vectorProgress, canEmbed }
}
