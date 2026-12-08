// Bilibili 截图/封面本地相册：防目录穿越校验、分页查询、容量与过期自动清理。

import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'

export const SAFE_SHOT_FILE_RE = /^bili-[a-zA-Z0-9_-]{4,64}\.(?:jpg|jpeg|png|webp)$/
const MAX_SHOT_BYTES = 5 * 1024 * 1024
const DEFAULT_MAX_AGE_MS = 14 * 86_400_000

/** @param {string} baseDir @param {string} candidatePath */
function isContainedPath(baseDir, candidatePath) {
  const root = resolve(baseDir)
  const target = resolve(candidatePath)
  return target.startsWith(root + sep)
}

/** @param {string} file */
function mimeFromExt(file) {
  const lower = file.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  return 'image/jpeg'
}

/**
 * @typedef {{ file: string, bvid: string, title: string, page: number, source: string, bytes: number, createdAt: number }} BiliShotEntry
 * @param {{
 *   dir: string,
 *   getMaxEntries?: () => number,
 *   maxAgeMs?: number,
 *   now?: () => number,
 * }} deps
 */
export function createBiliGallery({ dir, getMaxEntries = () => 48, maxAgeMs = DEFAULT_MAX_AGE_MS, now = () => Date.now() }) {
  const indexFile = join(dir, 'index.json')
  /** @type {BiliShotEntry[]} */
  let entries = []
  let loaded = false

  function ensureLoaded() {
    if (loaded) return
    loaded = true
    try {
      if (existsSync(indexFile)) {
        const parsed = JSON.parse(readFileSync(indexFile, 'utf8'))
        if (Array.isArray(parsed)) {
          entries = parsed.filter((it) => it && typeof it.file === 'string' && SAFE_SHOT_FILE_RE.test(it.file))
        }
      }
    } catch {
      entries = []
    }
  }

  function persist() {
    mkdirSync(dir, { recursive: true })
    writeFileSync(indexFile, JSON.stringify(entries, null, 2))
  }

  /** @param {string} filename */
  function safeFilePath(filename) {
    const raw = String(filename || '').trim()
    if (!raw || raw.includes('/') || raw.includes('\\') || raw.includes('..')) return ''
    const clean = basename(raw)
    if (!SAFE_SHOT_FILE_RE.test(clean)) return ''
    const full = join(dir, clean)
    return isContainedPath(dir, full) ? full : ''
  }

  function prune() {
    ensureLoaded()
    const cutoff = now() - Math.max(60_000, maxAgeMs)
    const maxN = Math.max(8, Math.min(240, Number(getMaxEntries()) || 48))
    /** @type {BiliShotEntry[]} */
    const kept = []
    for (const item of entries) {
      const full = safeFilePath(item.file)
      if (!full || !existsSync(full) || item.createdAt < cutoff) {
        if (full && existsSync(full)) { try { unlinkSync(full) } catch {} }
        continue
      }
      kept.push(item)
    }
    while (kept.length > maxN) {
      const removed = kept.pop()
      if (removed) {
        const full = safeFilePath(removed.file)
        if (full && existsSync(full)) { try { unlinkSync(full) } catch {} }
      }
    }
    if (kept.length !== entries.length) {
      entries = kept
      persist()
    }
  }

  /**
   * @param {{ bvid?: string, title?: string, page?: number, buf: Buffer, ext?: string, source?: string }} input
   * @returns {BiliShotEntry}
   */
  function saveShot({ bvid = '', title = '', page = 1, buf, ext = 'jpg', source = 'cover' }) {
    ensureLoaded()
    if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('截图数据为空')
    if (buf.length > MAX_SHOT_BYTES) throw new Error('单张截图体积超过 5 MB 上限')
    const safeExt = ['png', 'webp', 'jpg'].includes(String(ext).toLowerCase()) ? String(ext).toLowerCase() : 'jpg'
    const tag = String(bvid || 'shot').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'shot'
    const file = `bili-${tag}-${now().toString(36)}-${randomUUID().slice(0, 6)}.${safeExt}`
    mkdirSync(dir, { recursive: true })
    const full = safeFilePath(file)
    if (!full) throw new Error('生成的截图文件名不合法')
    writeFileSync(full, buf)
    /** @type {BiliShotEntry} */
    const entry = {
      file,
      bvid: String(bvid || ''),
      title: String(title || '').slice(0, 120),
      page: Math.max(1, Number(page) || 1),
      source: String(source || 'cover'),
      bytes: buf.length,
      createdAt: now(),
    }
    entries.unshift(entry)
    prune()
    persist()
    return entry
  }

  /** @param {{ page?: number, pageSize?: number }} [opts] */
  function listShots({ page = 1, pageSize = 12 } = {}) {
    prune()
    const size = Math.max(1, Math.min(48, Math.floor(Number(pageSize) || 12)))
    const total = entries.length
    const totalPages = Math.max(1, Math.ceil(total / size))
    const p = Math.max(1, Math.min(totalPages, Math.floor(Number(page) || 1)))
    const start = (p - 1) * size
    return {
      items: entries.slice(start, start + size),
      total,
      page: p,
      pageSize: size,
      totalPages,
    }
  }

  /** @param {string} filename */
  function readShot(filename) {
    ensureLoaded()
    const full = safeFilePath(filename)
    if (!full) return null
    const st = lstatSync(full, { throwIfNoEntry: false })
    if (!st || st.isSymbolicLink() || !st.isFile()) return null
    try {
      const realRoot = realpathSync(dir)
      const realTarget = realpathSync(full)
      if (!realTarget.startsWith(realRoot + sep)) return null
    } catch {
      return null
    }
    return { buf: readFileSync(full), mime: mimeFromExt(basename(full)) }
  }

  /** @param {string} filename */
  function deleteShot(filename) {
    ensureLoaded()
    const full = safeFilePath(filename)
    if (!full) return false
    const clean = basename(full)
    const idx = entries.findIndex((e) => e.file === clean)
    const st = lstatSync(full, { throwIfNoEntry: false })
    if (st && !st.isSymbolicLink()) {
      try { unlinkSync(full) } catch {}
    }
    if (idx >= 0) {
      entries.splice(idx, 1)
      persist()
      return true
    }
    return false
  }

  function clearAll() {
    ensureLoaded()
    const count = entries.length
    for (const item of entries) {
      const full = safeFilePath(item.file)
      if (full && existsSync(full)) { try { unlinkSync(full) } catch {} }
    }
    entries = []
    persist()
    return { cleared: count }
  }

  function stats() {
    prune()
    return { count: entries.length, maxEntries: Math.max(8, Math.min(240, Number(getMaxEntries()) || 48)) }
  }

  return { saveShot, listShots, readShot, deleteShot, clearAll, stats, prune }
}
