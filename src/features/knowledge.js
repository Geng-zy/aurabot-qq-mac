// 通用知识库：data/knowledge/raw 与 notes 下的 Markdown/文本，按当前会话提供检索和阅读。
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { dataDir, writeFileDurable } from '../core/store.js'

const TEXT_EXT = new Set(['.md', '.txt'])
const MAX_FILE = 2 * 1024 * 1024

function root() { return dataDir('knowledge') }
function rawDir() { return join(root(), 'raw') }
function notesDir() { return join(root(), 'notes') }
function ensure() { mkdirSync(rawDir(), { recursive: true }); mkdirSync(notesDir(), { recursive: true }) }

/** @param {string} dir @param {string[]} [out] @param {number} [depth] @returns {string[]} */
function files(dir, out = [], depth = 0) {
  if (depth > 6) return out
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const full = join(dir, e.name)
    if (e.isDirectory()) files(full, out, depth + 1)
    else if (e.isFile() && TEXT_EXT.has(extname(e.name).toLowerCase())) out.push(full)
  }
  return out
}

/** @param {string} text @param {string} q */
function snippet(text, q, max = 240) {
  const at = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  const start = Math.max(0, at < 0 ? 0 : at - 80)
  return text.slice(start, start + max).replace(/\s+/g, ' ').trim()
}

/** @param {unknown} rel */
function safePath(rel) {
  const name = String(rel || '').trim()
  if (!name || name.includes('\0') || name.includes('..') || name.startsWith('/') || name.startsWith('\\')) return null
  const base = root()
  const full = resolve(base, name)
  if (!full.startsWith(base + sep)) return null
  try {
    const realBase = realpathSync(base)
    if (existsSync(full)) {
      if (lstatSync(full).isSymbolicLink()) return null
      const realFull = realpathSync(full)
      if (!realFull.startsWith(realBase + sep)) return null
    } else if (existsSync(dirname(full))) {
      const realParent = realpathSync(dirname(full))
      if (realParent !== realBase && !realParent.startsWith(realBase + sep)) return null
    }
  } catch {
    return null
  }
  return full
}

/** @param {unknown} text */
function declaredScope(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/^\s*?(?=---\s*\n)/u, '')
  const m = /^---\s*\n([\s\S]*?)\n---/u.exec(clean)
  if (!m) return null
  const line = m[1].split(/\r?\n/).find((x) => /^\s*(scope|visibility)\s*:/i.test(x))
  return line ? line.replace(/^\s*(scope|visibility)\s*:\s*/i, '').trim().replace(/^['"]|['"]$/g, '') : null
}
/** @param {unknown} text */
function scopeOf(text) {
  const declared = declaredScope(text)
  return declared === null ? 'all' : declared
}
/** @param {string} scope @param {unknown} chatId */
function scopeAllows(scope, chatId) {
  if (scope === '') return false // 显式空范围不是公开，拒绝跨会话读取
  if (!scope || scope === 'all') return true
  const id = String(chatId || '')
  if (scope === id) return true
  if (scope === 'private') return /:private:/i.test(id)
  if (scope === 'group') return /:group:/i.test(id)
  return false
}

/** @param {unknown} error */
const errMsg = (error) => (error instanceof Error ? error.message : String(error))

export function createKnowledge() {
  ensure()
  /** @typedef {{ mtimeMs: number, size: number, path: string, title: string, scope: string, text: string, hay: string, bytes: number }} KnowledgeIndexEntry */
  /** @type {Map<string, KnowledgeIndexEntry>} */
  const indexCache = new Map()

  /**
   * 按 mtimeMs + size 维护轻量内存索引缓存，命中时避免重复 readFileSync 全量文档。
   * @returns {KnowledgeIndexEntry[]}
   */
  function getIndex() {
    const currentRoot = root()
    const currentFiles = files(rawDir()).concat(files(notesDir()))
    const seen = new Set(currentFiles)
    for (const key of indexCache.keys()) {
      if (!seen.has(key)) indexCache.delete(key)
    }
    /** @type {KnowledgeIndexEntry[]} */
    const out = []
    for (const file of currentFiles) {
      let st
      try { st = statSync(file) } catch { indexCache.delete(file); continue }
      if (!st.isFile() || st.size > MAX_FILE) { indexCache.delete(file); continue }
      const cached = indexCache.get(file)
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        out.push(cached)
        continue
      }
      let text = ''
      try { text = readFileSync(file, 'utf8') } catch { indexCache.delete(file); continue }
      /** @type {KnowledgeIndexEntry} */
      const entry = {
        mtimeMs: st.mtimeMs,
        size: st.size,
        path: relative(currentRoot, file),
        title: basename(file, extname(file)),
        scope: scopeOf(text),
        text,
        hay: (basename(file) + '\n' + text).toLowerCase(),
        bytes: Buffer.byteLength(text),
      }
      indexCache.set(file, entry)
      out.push(entry)
    }
    return out
  }

  /** @param {unknown} query @param {{ limit?: number, offset?: number, chatId?: string, admin?: boolean }} [opt] */
  function search(query, { limit = 5, offset = 0, chatId = '', admin = false } = {}) {
    const q = String(query || '').trim()
    if (!q) return []
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return getIndex().map((entry) => {
      if (!admin && !scopeAllows(entry.scope, chatId)) return null
      const score = words.reduce((n, w) => n + (entry.hay.includes(w) ? 1 : 0), 0)
      if (!score) return null
      return { path: entry.path, title: entry.title, score, snippet: snippet(entry.text, q) }
    }).filter(/** @type {(x: { path: string, title: string, score: number, snippet: string } | null) => x is { path: string, title: string, score: number, snippet: string }} */ ((x) => Boolean(x)))
      .sort((a, b) => b.score - a.score).slice(Math.max(0, Number(offset) || 0), Math.max(0, Number(offset) || 0) + Math.max(1, Math.min(50, Number(limit) || 5)))
  }

  /** @param {unknown} rel @param {{ offset?: number, limit?: number, chatId?: string, admin?: boolean }} [opt] */
  function read(rel, { offset = 0, limit = 12000, chatId = '', admin = false } = {}) {
    const full = safePath(rel)
    if (!full || !existsSync(full)) return null
    try {
      if (!statSync(full).isFile() || statSync(full).size > MAX_FILE) return null
      const text = readFileSync(full, 'utf8')
      if (!admin && !scopeAllows(scopeOf(text), chatId)) return null
      const start = Math.max(0, Math.min(text.length, Number(offset) || 0))
      const len = Math.max(1, Math.min(30000, Number(limit) || 12000))
      return { path: String(rel || ''), text: text.slice(start, start + len), total: text.length, truncated: start + len < text.length }
    } catch { return null }
  }

  /** @param {unknown} title @param {unknown} content @param {{ scope?: string, folder?: string }} [opt] */
  function createNote(title, content, { scope = 'all', folder = '' } = {}) {
    const name = String(title || '').trim().replace(/[\\/:*?"<>|\0]/g, '-').slice(0, 60) || 'note'
    const body = String(content || '').trim()
    if (!body) return { ok: false, message: '笔记内容不能为空' }
    const declared = declaredScope(body)
    if (declared === '') return { ok: false, message: '导入文件的 scope 为空，请明确指定可见范围' }
    const sc = String(declared ?? scope ?? 'all').trim()
    if (!sc) return { ok: false, message: '导入文件的 scope 为空，请明确指定可见范围' }
    if (!/^(all|private|group|[a-z0-9_-]+:(?:private|group):[a-z0-9_-]+)$/i.test(sc)) return { ok: false, message: 'scope 要写 all、private、group 或 渠道:private/group:id' }
    const parts = String(folder || '').split('/').map((x) => x.trim().replace(/[\\:*?"<>|\0]/g, '-')).filter((x) => x && x !== '.' && x !== '..').slice(0, 6)
    ensure()
    const dir = parts.length ? join(notesDir(), ...parts) : notesDir()
    mkdirSync(dir, { recursive: true })
    let file = join(dir, name + '.md')
    for (let n = 2; existsSync(file); n++) file = join(dir, `${name}-${n}.md`)
    const text = `---\nscope: ${sc}\n---\n\n${body}${body.endsWith('\n') ? '' : '\n'}`
    if (Buffer.byteLength(text) > MAX_FILE) return { ok: false, message: '笔记超过 2MB，没有写入' }
    writeFileDurable(file, text, { encoding: 'utf8' })
    indexCache.delete(file)
    return { ok: true, path: relative(root(), file), message: `已写入 ${relative(root(), file)}` }
  }

  function list() {
    return getIndex()
      .map((entry) => ({ path: entry.path, title: entry.title, scope: entry.scope, bytes: entry.bytes }))
      .sort((a, b) => a.path.localeCompare(b.path))
  }

  /** @param {unknown} rel @param {unknown} title */
  function rename(rel, title) {
    const full = safePath(rel)
    if (!full || !existsSync(full) || !statSync(full).isFile()) return { ok: false, message: '找不到这个知识库文件' }
    const name = String(title || '').trim().replace(/[\\/:*?"<>|\0]/g, '-').slice(0, 80)
    if (!name) return { ok: false, message: '新文件名不能为空' }
    const ext = extname(full) || '.md'
    const target = join(dirname(full), name.replace(/\.(md|txt)$/i, '') + ext)
    if (target === full) return { ok: true, path: rel }
    if (existsSync(target)) return { ok: false, message: '已经有同名文件了' }
    try { renameSync(full, target); indexCache.delete(full); indexCache.delete(target); return { ok: true, path: relative(root(), target) } } catch (error) { return { ok: false, message: errMsg(error) } }
  }

  /** @param {unknown} rel */
  function remove(rel) {
    const full = safePath(rel)
    if (!full || !existsSync(full) || !statSync(full).isFile()) return { ok: false, message: '找不到这个知识库文件' }
    try { unlinkSync(full); indexCache.delete(full); return { ok: true, path: rel } } catch (error) { return { ok: false, message: errMsg(error) } }
  }

  /** @param {unknown} rel @param {unknown} scope */
  function setScope(rel, scope) {
    const full = safePath(rel)
    if (!full || !existsSync(full) || !statSync(full).isFile()) return { ok: false, message: '找不到这个知识库文件' }
    const sc = String(scope == null ? 'all' : scope).trim()
    if (!sc) return { ok: false, message: 'scope 不能为空；显式公开请写 all' }
    if (!/^(all|private|group|[a-z0-9_-]+:(?:private|group):[a-z0-9_-]+)$/i.test(sc)) return { ok: false, message: 'scope 要写 all、private、group 或 渠道:private/group:id' }
    let text = ''
    try { text = readFileSync(full, 'utf8') } catch (error) { return { ok: false, message: errMsg(error) } }
    const m = /^---\s*\n([\s\S]*?)\n---\n?/u.exec(text)
    if (m) {
      const body = m[1].split(/\r?\n/).filter((x) => !/^\s*(scope|visibility)\s*:/i.test(x))
      text = '---\n' + [...body, `scope: ${sc}`].join('\n') + '\n---\n' + text.slice(m[0].length)
    } else text = `---\nscope: ${sc}\n---\n\n` + text
    writeFileDurable(full, text, { encoding: 'utf8' })
    indexCache.delete(full)
    return { ok: true, path: rel, scope: sc }
  }

  return { root, rawDir, notesDir, search, read, createNote, list, setScope, remove, rename }
}
