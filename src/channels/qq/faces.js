// QQ 系统表情（小黄脸）：名字 ↔ 编号。她在回复里写 <face:捂脸>，发的时候换成 QQ 自带的表情，和文字在同一条消息里。
// 目录从网关现取（SnowLuma 的 fetch_sys_faces，缓存一天）；接的是别的 OneBot、取不到时用下面这份常用的兜底。

import { FACE_TABLE } from './face-table.js'
import { FACE_TAG, FACE_EXAMPLES, faceTagName, stripFaceTags, splitSpeakable, speakableText } from '../../core/tags.js'
export { FACE_EXAMPLES, stripFaceTags, splitSpeakable, speakableText }

/**
 * 系统表情（名字 → 编号），取不到网关目录时用。
 * 以前这里只兜底 65 个常用表情，别人贴了个表里没有的，回应就只剩一个数字编号；
 * 现在直接用 QQ 的整张表（329 条），同名的取第一个，优先客户端还显示的那些。
 */
export const COMMON_FACES = (() => {
  /** @type {Record<string, number>} */
  const out = {}
  for (const f of FACE_TABLE) if (!f.hide && out[f.name] === undefined) out[f.name] = Number(f.id)
  for (const f of FACE_TABLE) if (out[f.name] === undefined) out[f.name] = Number(f.id)
  return out
})()

/** 给她看的几个例子在 core/tags.js（由顶部 re-export）。 */


/**
 * 网关目录（{ packs: [{ pack_name, emojis: [{ q_sid, q_des, emoji_name_alias, is_super }] }] }）→ 名字 / 编号对照。
 * 只要数字编号的（emoji 分组的编号是字符，不是系统表情）；同名的优先普通表情，没有再用超级表情。
 * @param {{ packs?: Array<{ emojis?: Array<{ q_sid?: unknown, q_des?: unknown, emoji_name_alias?: unknown[], is_super?: unknown }> }> } | null | undefined} catalog
 */
export function buildFaceIndex(catalog) {
  /** @type {Map<string, number>} */
  const byName = new Map()
  /** @type {Map<string, string>} */
  const byId = new Map()
  /** @type {Array<{ q_sid?: unknown, q_des?: unknown, emoji_name_alias?: unknown[], is_super?: unknown }>} */
  const entries = []
  for (const p of catalog?.packs || []) for (const e of p.emojis || []) entries.push(e)
  entries.sort((a, c) => Number(Boolean(a.is_super)) - Number(Boolean(c.is_super)))
  for (const e of entries) {
    const id = String(e.q_sid ?? '')
    if (!/^\d+$/.test(id)) continue
    const name = String(e.q_des || '').replace(/^\//, '').trim()
    if (!name) continue
    if (!byId.has(id)) byId.set(id, name)
    for (const n of [name, ...(e.emoji_name_alias || [])].map((x) => String(x).replace(/^\//, '').trim()).filter(Boolean)) {
      if (!byName.has(n)) byName.set(n, Number(id))
    }
  }
  return { byName, byId }
}

const COMMON_INDEX = (() => {
  const byName = new Map(Object.entries(COMMON_FACES))
  // 编号 → 名字用整张表（含客户端已不显示的老表情），被贴了冷门表情也能翻出名字
  const byId = new Map(FACE_TABLE.map((f) => [String(f.id), f.name]))
  for (const [n, id] of Object.entries(COMMON_FACES)) if (!byId.has(String(id))) byId.set(String(id), n)
  return { byName, byId }
})()

/**
 * 把 <face:名字> 和 [表情:名字] 换成 QQ 消息段（文字段和表情段交替）；认不出的名字直接去掉。
 * idOf(name) → 编号或 undefined。
 * @param {unknown} text
 * @param {(name: string) => number | undefined} idOf
 */
export function textToSegments(text, idOf) {
  /** @type {Array<{ type: 'text', data: { text: string } } | { type: 'face', data: { id: string } }>} */
  const out = []
  const s = String(text ?? '')
  let last = 0
  for (const m of s.matchAll(FACE_TAG)) {
    if (m.index > last) out.push({ type: 'text', data: { text: s.slice(last, m.index) } })
    const id = idOf(faceTagName(m))
    if (id !== undefined && id !== null) out.push({ type: 'face', data: { id: String(id) } })
    last = m.index + m[0].length
  }
  if (last < s.length) out.push({ type: 'text', data: { text: s.slice(last) } })
  // 相邻的文字段合并；整条只剩空白的文字段去掉
  /** @type {typeof out} */
  const merged = []
  for (const seg of out) {
    const prev = merged[merged.length - 1]
    if (seg.type === 'text' && prev?.type === 'text') prev.data.text += seg.data.text
    else merged.push(seg)
  }
  return merged.filter((seg) => seg.type !== 'text' || seg.data.text.trim())
}



/** 系统表情对照：先用常用的，第一次用到时再去网关拉完整目录（一天刷新一次）。 @param {{ onebot?: { call?: (action: string, params?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown> }, log?: { debug?: (...a: unknown[]) => void } }} [o] */
export function createFaces({ onebot, log } = {}) {
  let index = COMMON_INDEX
  let at = 0
  /** @type {Promise<void> | null} */
  let loading = null
  function refresh() {
    if (loading || (at && Date.now() - at < 24 * 3600_000)) return loading
    loading = Promise.resolve(onebot?.call?.('fetch_sys_faces', {}, { timeoutMs: 15000 }))
      .then((r) => {
        const rec = r && typeof r === 'object' ? /** @type {Record<string, unknown>} */ (r) : null
        const built = buildFaceIndex(/** @type {Parameters<typeof buildFaceIndex>[0]} */ (rec?.packs ? rec : rec?.data))
        if (built.byName.size) index = { byName: new Map([...COMMON_INDEX.byName, ...built.byName]), byId: new Map([...COMMON_INDEX.byId, ...built.byId]) }
      })
      .catch((/** @type {unknown} */ error) => log?.debug?.('取 QQ 系统表情目录失败，用内置的常用表情：', error instanceof Error ? error.message : String(error)))
      .finally(() => { at = Date.now(); loading = null })
    return loading
  }
  return {
    refresh,
    idOf: (/** @type {unknown} */ name) => { refresh(); return index.byName.get(String(name || '').replace(/^\//, '').trim()) },
    nameOf: (/** @type {unknown} */ id) => { refresh(); return index.byId.get(String(id)) },
    /**
     * 整张目录 `[{ id, name }]`（按编号升序）。面板的「系统表情」列表与文本里的 `<face:名字>` 转换
     * 用**同一份**索引 —— 以前面板那条走的是另一个函数，自己再发一次 fetch_sys_faces、自己合并一次，
     * 于是同一台机器上「面板看到的目录」和「能转换的名字」会不一致，且每开一次面板就多一次网关往返。
     * 这里只是把已经缓存的索引摊开：刷新由 refresh() 负责（一天一次），不会额外请求。
     */
    async list() {
      const pending = refresh()
      if (pending) await pending
      return [...index.byId.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => Number(a.id) - Number(b.id))
    },
  }
}
