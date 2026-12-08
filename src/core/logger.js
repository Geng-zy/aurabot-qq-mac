// 日志：按天写文件 + 内存里留最近几百条给面板看。所有文本先脱敏。

import { appendFileSync, readdirSync, unlinkSync, statSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir, ensureDir } from './store.js'
import { redact } from './redact.js'

/** @typedef {import('../../types/aurabot-core.d.ts').LogLevel} LogLevel */
/** @typedef {import('../../types/aurabot-core.d.ts').LogEntry} LogEntry */
/** @typedef {import('../../types/aurabot-core.d.ts').DshPluginHost} DshPluginHost */

const RING = 500
/** @type {readonly LogLevel[]} */
const LEVELS = ['debug', 'info', 'warn', 'error']

/**
 * @param {{ dsh?: DshPluginHost, retainDays?: number, maxFileBytes?: number, maxTotalBytes?: number, now?: () => number }} [opts]
 */
export function createLogger({ dsh, retainDays = 14, maxFileBytes = 20 * 1024 * 1024, maxTotalBytes = 100 * 1024 * 1024, now = () => Date.now() } = {}) {
  /** @type {LogEntry[]} */
  const ring = []
  /** @type {Set<(entry: LogEntry) => void>} */
  const listeners = new Set()
  let dirCache = ''
  const dir = () => (dirCache ||= ensureDir(dataDir('logs')))
  let lastCleanup = 0

  /** @param {boolean} [force] @param {string} [activeName] */
  function cleanup(force = false, activeName = '') {
    const t = now()
    if (!force && t - lastCleanup < 6 * 3600_000) return
    lastCleanup = t
    let names = []
    try { names = readdirSync(dir()) } catch { return }
    /** @type {Array<{ name: string, p: string, mtimeMs: number, size: number }>} */
    const kept = []
    let total = 0
    for (const name of names) {
      const p = join(dir(), name)
      try {
        const st = statSync(p)
        if (!st.isFile()) continue
        if (t - st.mtimeMs > retainDays * 86400_000) {
          try { unlinkSync(p) } catch {}
          continue
        }
        kept.push({ name, p, mtimeMs: st.mtimeMs, size: st.size })
        total += st.size
      } catch {}
    }
    if (maxTotalBytes > 0 && total > maxTotalBytes) {
      kept.sort((a, b) => {
        if (a.name === activeName) return 1
        if (b.name === activeName) return -1
        return a.mtimeMs - b.mtimeMs
      })
      for (const item of kept) {
        if (total <= maxTotalBytes) break
        if (item.name === activeName && kept.length > 1) continue
        try {
          unlinkSync(item.p)
          total -= item.size
        } catch {}
      }
    }
  }

  /** @param {LogLevel} level @param {string} area @param {string} message */
  function write(level, area, message) {
    const text = redact(message)
    const d = new Date(now())
    /** @param {number} n */
    const pad = (n) => String(n).padStart(2, '0')
    const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    /** @type {LogEntry} */
    const entry = { t: d.getTime(), time, level, area, text }
    ring.push(entry)
    if (ring.length > RING) ring.shift()
    const fileName = `aurabot-${day}.log`
    const filePath = join(dir(), fileName)
    const line = `${day} ${time} [${level}] [${area}] ${text}\n`
    let rotated = false
    try {
      if (maxFileBytes > 0) {
        let curSize = 0
        try { curSize = statSync(filePath).size } catch {}
        if (curSize > 0 && curSize + Buffer.byteLength(line, 'utf8') > maxFileBytes) {
          const rotatedPath = `${filePath}.1`
          try { unlinkSync(rotatedPath) } catch {}
          try { renameSync(filePath, rotatedPath) } catch {
            try { unlinkSync(filePath) } catch {}
          }
          rotated = true
        }
      }
      appendFileSync(filePath, line, 'utf8')
    } catch {}
    try {
      const fn = level === 'error' ? dsh?.logger?.error : level === 'warn' ? dsh?.logger?.warn : dsh?.logger?.info
      if (level !== 'debug' && dsh?.logger) fn?.call(dsh.logger, `aurabot[${area}]: ${text}`)
    } catch {}
    for (const l of listeners) {
      try { l(entry) } catch {}
    }
    cleanup(rotated, fileName)
    return entry
  }

  const api = {
    /** @param {string} area */
    child(area) {
      /** @type {Record<LogLevel, (...args: unknown[]) => LogEntry>} */
      const c = /** @type {Record<LogLevel, (...args: unknown[]) => LogEntry>} */ ({})
      for (const lv of LEVELS) c[lv] = (...args) => write(lv, area, args.map(fmt).join(' '))
      return c
    },
    /** @param {number} [limit] @param {{ level?: LogLevel, area?: string }} [filter] */
    recent(limit = 500, filter = {}) {
      return ring
        .filter((e) => (!filter.level || LEVELS.indexOf(e.level) >= LEVELS.indexOf(filter.level)) && (!filter.area || e.area === filter.area))
        .slice(-limit)
    },
    /** @param {(entry: LogEntry) => void} fn */
    onEntry(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
  return api
}

/** @param {unknown} v */
function fmt(v) {
  if (v instanceof Error) return v.message
  if (typeof v === 'string') return v
  try { return JSON.stringify(v) } catch { return String(v) }
}
