// 她的画作：生图时顺手存下来的图（data/imagegen/）。
// 直接按文件列出画作，文件名里已有时间和提示词。
//
// 存多久：**一直存着**，插件不会自动删；面板里可以一张张删，也可以直接开文件夹清理。

import { readdirSync, statSync, unlinkSync, existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { basename, extname, isAbsolute, join, normalize, relative } from 'node:path'
import { dataDir, ensureDir, writeFileDurable } from '../core/store.js'
import { mimeOf } from '../core/image-info.js'

const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const dir = () => dataDir('imagegen')
/** @param {unknown} prompt */
const paintingSlug = (prompt) => String(prompt || '图').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 20)

/**
 * 按最大保留张数清理最旧的画作（默认 maxKeep <= 0 不自动清理，避免误删历史数据）。
 * @param {number} maxKeep
 * @returns {number} 清理掉的文件数
 */
export function prunePaintings (maxKeep = 0) {
  const cap = Number(maxKeep)
  if (!Number.isFinite(cap) || cap <= 0) return 0
  const d = dir()
  /** @type {Array<{ file: string, at: number }>} */
  const list = []
  let names = []
  try {
    names = readdirSync(d).filter((f) => IMG_EXT.has(extname(f).toLowerCase()))
  } catch {
    return 0
  }
  for (const file of names) {
    try {
      const st = statSync(join(d, file))
      const m = metaOf(file)
      list.push({ file, at: m.at || st.mtimeMs })
    } catch {}
  }
  if (list.length <= cap) return 0
  list.sort((a, b) => a.at - b.at || a.file.localeCompare(b.file))
  const drop = list.slice(0, list.length - Math.floor(cap))
  let removed = 0
  for (const entry of drop) {
    try {
      unlinkSync(join(d, entry.file))
      removed++
    } catch {}
  }
  return removed
}

/**
 * 把画好的图原子 + durable 存一份，返回文件路径；存失败返回 ''。
 * 文件名里带时间和提示词：图库列表直接用它当说明，不用另存元数据。
 * @param {Buffer} buf
 * @param {unknown} prompt
 * @param {{ now?: Date, maxKeep?: number }} [opt]
 */
export function savePainting (buf, prompt, { now = new Date(), maxKeep = 0 } = {}) {
  try {
    const d = dir()
    ensureDir(d)
    /** @param {number} n */
    const p = (n) => String(n).padStart(2, '0')
    const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
    const slug = paintingSlug(prompt)
    /** @type {Record<string, string>} */
    const exts = { 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }
    const ext = exts[String(mimeOf(buf))] || 'png'
    let file = join(d, `${stamp}-${slug}.${ext}`)
    for (let n = 1; existsSync(file); n++) file = join(d, `${stamp}-${String(now.getMilliseconds()).padStart(3, '0')}-${n}-${slug}.${ext}`)
    writeFileDurable(file, buf)
    if (maxKeep > 0) prunePaintings(maxKeep)
    return file
  } catch { 
    return ''
   }
}

/** 文件名安全：只接受本目录下的纯文件名，挡住 ../ 之类。 @param {unknown} file */
export function safeName (file) {
  const name = String(file || '').trim()
  if (!name || name !== basename(name)) return ''
  if (isAbsolute(name) || name.includes('\0')) return ''
  const full = normalize(join(dir(), name))
  if (relative(dir(), full).startsWith('..')) return ''
  return IMG_EXT.has(extname(name).toLowerCase()) ? name : ''
}

/** 文件名形如 20261028-014501-一只橘猫.png → 时间和提示词。 @param {unknown} file */
export function metaOf (file) {
  const base = String(file || '').replace(/\.[^.]+$/, '')
  const m = /^(\d{8})-(\d{6})-(.*)$/.exec(base)
  if (!m) return { at: 0, prompt: base }
  const [, ymd, hms] = m
  const at = new Date(
    Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)),
    Number(hms.slice(0, 2)), Number(hms.slice(2, 4)), Number(hms.slice(4, 6)),
  ).getTime()
  return { at: Number.isFinite(at) ? at : 0, prompt: m[3] || '' }
}

/**
 * 最近画的那几张。
 * @param {{limit?:number}} opts limit 是面板显示数量（1~50 之外会被夹回来）
 */
export function listPaintings ({ limit = 20 } = {}) {
  const raw = Number(limit)
  const base = Number.isFinite(raw) ? raw : 20
  const n = Math.min(50, Math.max(1, Math.round(base)))
  let names = []
  try {
    names = readdirSync(dir()).filter((f) => IMG_EXT.has(extname(f).toLowerCase()))
  } catch {
    return { items: [], total: 0, limit: n }
  }
  const all = []
  for (const file of names) {
    try {
      const st = statSync(join(dir(), file))
      const m = metaOf(file)
      all.push({ file, bytes: st.size, at: m.at || st.mtimeMs, prompt: m.prompt })
    } catch {}
  }
  all.sort((a, b) => b.at - a.at)
  return { items: all.slice(0, n), total: all.length, limit: n }
}

/** 这张图在本机的绝对路径；不合法或不存在返回 ''。 @param {unknown} file @returns {string} */
export function paintingPath (file) {
  const name = safeName(file)
  if (!name) return ''
  const full = join(dir(), name)
  return existsSync(full) ? full : ''
}

// 每个聊天最近画过哪几张（只记在内存里，重启后按目录里的文件重新算）。
// 她换头像 / 收表情时用的是「画作编号 #1」，不是文件路径 —— 路径不外泄。
/** @type {Map<string, string[]>} */
const recent = new Map()
const KEEP = 10

/**
 * 生图成功后登记一张，返回它在当前聊天里的编号。
 * 编号是「最近的第几张」：#1 永远是最新那张（刚画完就是 #1），再往前 #2、#3……
 * @param {string} chatId
 * @param {string} file
 * @returns {number}
 */
export function rememberPainting (chatId, file) {
  const key = String(chatId || '')
  const name = basename(String(file || ''))
  if (!key || !safeName(name)) return 0
  const list = (recent.get(key) || []).filter((f) => f !== name)
  list.push(name)
  recent.set(key, list.slice(-KEEP))
  return 1
}

/** 这个聊天最近几张画（新 → 旧），给「我都画过什么」用。
 * @param {string} chatId
 * @param {number} [limit]
 */
export function recentPaintings (chatId, limit = 10) {
  const list = recent.get(String(chatId || '')) || []
  const n = Math.max(1, Math.min(KEEP, Number(limit) || 10))
  const out = []
  for (let i = 0; i < Math.min(list.length, n); i++) {
    const file = list[list.length - 1 - i]
    const meta = metaOf(file)
    out.push({ index: i + 1, file, prompt: meta.prompt, at: meta.at })
  }
  return out
}

/**
 * 把「画作 #1 / 1 / 最新 / 刚才那张 / 完整文件名」解析成本机路径。
 * 默认只查当前会话已登记的画作。管理员私聊可以查整个图库。
 * 不合法 / 不存在返回 null，不抛。
 * @param {string} chatId
 * @param {unknown} ref
 * @param {{ allowGlobal?: boolean }} [opt]
 */
export function resolvePainting (chatId, ref, { allowGlobal = false } = {}) {
  const s = String(ref == null ? '' : ref).trim()
  if (!s) return null
  const list = recent.get(String(chatId || '')) || []
  let name = ''
  const alias = /^(latest|last|newest|最新|最近|上一张|刚才那张|刚画的|画作)$/i.test(s)
  const num = /^#?(\d{1,2})$/.exec(s)
  if (alias) {
    name = list.at(-1) || ''
    if (!name && allowGlobal) {
      const latest = listPaintings({ limit: 1 }).items[0]
      name = latest ? latest.file : ''
    }
  } else if (num) {
    const i = Number(num[1])
    if (i >= 1 && i <= list.length) name = list[list.length - i]
  } else {
    const file = safeName(s)
    if (allowGlobal || list.includes(file)) name = file
  }
  if (!name) return null
  const full = paintingPath(name)
  if (!full) return null
  const meta = metaOf(name)
  return { file: name, path: full, prompt: meta.prompt, at: meta.at }
}

/** 删掉一张。 @param {unknown} file */
export function removePainting (file) {
  const name = safeName(file)
  if (!name) return { ok: false, message: '文件名不对' }
  const full = join(dir(), name)
  if (!existsSync(full)) return { ok: false, message: '这张已经不在了' }
  try {
    unlinkSync(full)
    return { ok: true, message: '删掉了', file: name }
  } catch (error) {
    return { ok: false, message: '删不掉：' + (error instanceof Error ? error.message : String(error)) }
  }
}

/** 用系统文件管理器打开存图目录。
 * @param {{ run?: (cmd: string, args: string[], opts: Record<string, unknown>) => { on?: (ev: string, fn: (err: unknown) => void) => void, kill?: () => void, unref?: () => void } }} [opt]
 */
export function openPaintFolder ({ run = /** @type {NonNullable<Parameters<typeof openPaintFolder>[0]>['run']} */ (/** @type {unknown} */ (spawn)) } = {}) {
  const d = dir()
  ensureDir(d)
  try {
    const opts = { detached: true, stdio: /** @type {const} */ ('ignore') }
    const child = run ? run('open', [d], opts) : spawn('open', [d], opts)
    if (typeof child.on === 'function') child.on('error', (error) => { try { child.kill?.() } catch {} ; void error })
    child.unref?.()
    return { ok: true, message: '打开了：' + d, path: d }
  } catch (error) {
    return { ok: false, message: '打不开文件夹：' + (error instanceof Error ? error.message : String(error)), path: d }
  }
}
