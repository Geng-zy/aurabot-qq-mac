// 认识的人：people 表的读写、名字与曾用名、以及「这两个 id 是同一个人」的合并。
// 从 mind/index.js 抽出来：那边是心智各层的装配，这一支只碰 people 表与 id 归一表。

/**
 * @typedef {import('../../types/aurabot-mind.d.ts').MindStoreHandle} MindStoreHandle
 * @typedef {import('../../types/aurabot-mind.d.ts').MindPerson} MindPerson
 * @typedef {import('../../types/aurabot-mind.d.ts').MindLog} MindLog
 * @param {{
 *   store: MindStoreHandle,
 *   canon: (id: unknown) => string,
 *   sameMap: () => Record<string, string>,
 *   isOwner: (id: unknown) => boolean,
 *   setOwnerId: (id: string) => void,
 *   memory: { touchAudience: () => void },
 *   log: MindLog,
 *   now: () => number,
 * }} deps
 */
export function createPeople({ store, canon, sameMap, isOwner, setOwnerId, memory, log, now }) {
  /** @param {unknown} id @returns {MindPerson | null} */
  function person(id) {
    const row = store.prep('SELECT json FROM people WHERE id = ?').get(canon(id))
    return row ? JSON.parse(String(row.json || 'null')) : null
  }
  /** 记下或更新一个人：名字变了会留下曾用名。 @param {unknown} id @param {{ name?: string }} [opts] */
  function notePerson(id, { name } = {}) {
    const key = canon(id)
    const p = person(key) || { id: key, name: '', aliases: [], firstSeen: now(), lastSeen: 0 }
    const n = String(name || '').trim()
    if (n && n !== p.name) {
      p.aliases ||= []
      if (p.name && !p.aliases.includes(p.name)) p.aliases.push(p.name)
      p.name = n
    }
    p.lastSeen = now()
    store.prep('INSERT INTO people (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(key, JSON.stringify(p))
    return p
  }
  /** @returns {MindPerson[]} */
  function listPeople() {
    return store.prep('SELECT json FROM people').all().map((r) => JSON.parse(String(r.json || '{}')))
  }
  /** @param {MindPerson} p */
  function savePerson(p) {
    const id = canon(p.id)
    store.prep('INSERT INTO people (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(id, JSON.stringify({ ...p, id }))
  }

  /**
   * 「这两个 id 是同一个人」（比如管理员的 QQ 和微信）：other 并进 main。
   * 名字留作曾用名，关系以 main 的为准（main 还没有就用 other 的），原话和经历里的 id 都改成 main。
   * 以后 other 发来的消息都算 main 的。
   * @param {string} otherId
   * @param {string} mainId
   */
  function linkPerson(otherId, mainId) {
    const other = String(otherId || '').trim()
    const main = canon(mainId)
    if (!other || !main || canon(other) === main) return { ok: false, message: canon(other) === main ? '已经是同一个人了' : 'id 是空的' }
    if (isOwner(other) && !isOwner(main)) return { ok: false, message: '要把别的 id 连到管理员身上，不能反过来' }
    const from = canon(other)
    store.tx(() => {
      const map = sameMap()
      // 原来连到 from 的也都改连 main
      for (const [k, v] of Object.entries(map)) if (v === from) map[k] = main
      map[from] = main
      if (other !== from) map[other] = main
      store.set('person.same', map)
      const a = store.prep('SELECT json FROM people WHERE id = ?').get(from)
      const b = store.prep('SELECT json FROM people WHERE id = ?').get(main)
      const pa = a ? /** @type {MindPerson} */ (JSON.parse(String(a.json || '{}'))) : null
      const pb = b ? /** @type {MindPerson} */ (JSON.parse(String(b.json || '{}'))) : /** @type {MindPerson} */ ({ id: main, name: pa?.name || '', aliases: [], firstSeen: pa?.firstSeen || now(), lastSeen: 0 })
      if (pa) {
        const names = [pa.name || '', ...(pa.aliases || [])].filter((n) => n && n !== pb.name && !(pb.aliases || []).includes(n))
        pb.aliases = [...(pb.aliases || []), ...names]
        pb.firstSeen = Math.min(pb.firstSeen || Infinity, pa.firstSeen || Infinity)
        pb.lastSeen = Math.max(pb.lastSeen || 0, pa.lastSeen || 0)
        if (!pb.rel && pa.rel) pb.rel = pa.rel
        if (!pb.tom && pa.tom) pb.tom = pa.tom
        const mergedFields = [...new Set([...(pb.ownerFields || []), ...(pa.ownerFields || [])])]
        if (mergedFields.length) pb.ownerFields = mergedFields
        store.prep('DELETE FROM people WHERE id = ?').run(from)
      }
      pb.ids = [...new Set([...(pb.ids || []), ...(pa?.ids || []), from, other])].filter((x) => x !== main)
      store.prep('INSERT INTO people (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(main, JSON.stringify({ ...pb, id: main }))
      store.prep('UPDATE perception SET who = ? WHERE who = ?').run(main, from)
      // 合并 about 索引命中与 json 字段预筛（结构化替换 about / speaker / who，避免误改正文）
      const epQ = store.prep('SELECT id, json FROM episodes WHERE about = ? UNION SELECT id, json FROM episodes WHERE instr(json, ?) > 0')
      const updEp = store.prep('UPDATE episodes SET json = ? WHERE id = ?')
      for (const r of epQ.all(from, JSON.stringify(from))) {
        /** @type {Record<string, unknown>} */
        let data
        try { data = /** @type {Record<string, unknown>} */ (JSON.parse(String(r.json || '{}'))) } catch { continue }
        let changed = false
        if (data.about === from) { data.about = main; changed = true }
        if (data.speaker === from) { data.speaker = main; changed = true }
        if (Array.isArray(data.who) && data.who.includes(from)) {
          data.who = [...new Set(data.who.map((x) => (x === from ? main : x)))]
          changed = true
        }
        if (changed) updEp.run(JSON.stringify(data), r.id)
      }
    })
    if (isOwner(main)) { setOwnerId(main); memory.touchAudience() }
    log.info(`${other} 和 ${main} 连成了同一个人`)
    return { ok: true, main }
  }
  /**
   * 解除非主 ID 的跨平台关联（不拆离核心主 ID，且在单一事务内更新 person.same 与 people 行；自动兼容未归一前缀别名）。
   * @param {string} otherId
   */
  function unlinkPerson(otherId) {
    const raw = String(otherId || '').trim()
    if (!raw) return { ok: false, message: 'id 是空的' }
    let target = raw
    let main = ''
    /** @type {string | null} */
    let rejectMsg = null
    store.tx(() => {
      const map = sameMap()
      const candidates = [...new Set([raw, !raw.includes(':') ? `qq:${raw}` : '', raw.startsWith('qq:') ? raw.slice(3) : ''].filter(Boolean))]
      const directKey = candidates.find((k) => k in map)
      if (!directKey) {
        rejectMsg = isOwner(canon(raw)) ? '核心管理员主账号不能直接解绑' : '这个账号目前没有关联到其他身份上'
        return
      }
      main = map[directKey]
      target = directKey.includes(':') ? directKey : (/^\d+$/.test(directKey) ? `qq:${directKey}` : directKey)
      const aliasKeys = Object.keys(map).filter((k) => {
        if (map[k] !== main) return false
        const norm = k.includes(':') ? k : (/^\d+$/.test(k) ? `qq:${k}` : k)
        return k === raw || k === directKey || norm === target
      })
      for (const k of aliasKeys) delete map[k]
      store.set('person.same', map)
      const dropSet = new Set([raw, directKey, target, ...aliasKeys])
      const b = store.prep('SELECT json FROM people WHERE id = ?').get(main)
      if (b) {
        const pb = /** @type {MindPerson} */ (JSON.parse(String(b.json || '{}')))
        pb.ids = (pb.ids || []).filter((x) => !dropSet.has(x))
        store.prep('INSERT INTO people (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json').run(main, JSON.stringify({ ...pb, id: main }))
      }
      if (!store.prep('SELECT id FROM people WHERE id = ?').get(target)) {
        const standalone = /** @type {MindPerson} */ ({ id: target, name: '', aliases: [], firstSeen: now(), lastSeen: 0 })
        store.prep('INSERT INTO people (id, json) VALUES (?, ?)').run(target, JSON.stringify(standalone))
      }
    })
    if (rejectMsg) return { ok: false, message: rejectMsg }
    memory.touchAudience()
    log.info(`已解绑 ${target}（原属 ${main}）`)
    return { ok: true, other: target, main }
  }

  /** 这个人连着哪些 id（含主 id）。 @param {unknown} id */
  function idsOf(id) {
    const main = canon(id)
    return [main, ...Object.entries(sameMap()).filter(([, v]) => v === main).map(([k]) => k)]
  }


  return { person, notePerson, listPeople, savePerson, linkPerson, unlinkPerson, idsOf }
}
