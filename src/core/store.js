// 数据目录、JSON 读写（UTF-8 无 BOM、先写临时文件再改名）。

import { readFileSync, writeFileSync, mkdirSync, renameSync, openSync, closeSync, fsyncSync, unlinkSync, cpSync, rmSync, chmodSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/** 插件所有数据都放这儿：~/.dsh/plugins-data/aurabot/ @param {...string} parts */
export function dataDir(...parts) {
  const base = process.env.AURABOT_DATA_DIR || join(dshHome(), 'plugins-data', 'aurabot')
  return join(base, ...parts)
}

/** @param {string} p */
export function ensureDir(p) {
  mkdirSync(p, { recursive: true })
  return p
}

/** @param {string} file @param {unknown} [fallback] */
export function readJson(file, fallback) {
  try {
    let text = readFileSync(file, 'utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    return JSON.parse(text)
  } catch { 
    return typeof fallback === 'function' ? fallback() : fallback
   }
}

/** 严格读取：文件不存在才用 fallback；JSON 损坏时把原文件留底并抛出，不能静默当空配置。 @param {string} file @param {unknown} [fallback] */
export function readJsonStrict(file, fallback) {
  let text
  try { text = readFileSync(file, 'utf8') } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return typeof fallback === 'function' ? fallback() : fallback
    throw error
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  try { return JSON.parse(text) } catch (error) {
    const backup = `${file}.broken-${Date.now()}`
    try { renameSync(file, backup) } catch {}
    throw new Error(`配置文件 JSON 损坏，已备份为 ${backup}：${error instanceof Error ? error.message : String(error)}`)
  }
}

let tmpSeq = 0

/**
 * 原子写文件（临时文件 + 可选 fsync + 可选 chmod + atomic rename）。
 * @param {string} file
 * @param {string | Uint8Array} content
 * @param {{ durable?: boolean, mode?: number, encoding?: BufferEncoding }} [opts]
 */
export function writeAtomic(file, content, { durable = false, mode, encoding } = {}) {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${(tmpSeq = (tmpSeq + 1) % 1e9)}-${Date.now().toString(36)}`
  try {
    if (typeof content === 'string') {
      const enc = encoding || 'utf8'
      writeFileSync(tmp, content, mode !== undefined ? { encoding: enc, mode } : enc)
    } else {
      writeFileSync(tmp, content, mode !== undefined ? { mode } : undefined)
    }
    if (mode !== undefined) chmodSync(tmp, mode)
    if (durable) {
      try { const fd = openSync(tmp, 'r'); try { fsyncSync(fd) } finally { closeSync(fd) } } catch {}
    }
    renameSync(tmp, file)
  } catch (error) {
    try { unlinkSync(tmp) } catch {}
    throw error
  }
}

/** 原子 + durable 落盘便捷封装。 @param {string} file @param {string | Uint8Array} content @param {{ mode?: number, encoding?: BufferEncoding }} [opts] */
export function writeFileDurable(file, content, opts = {}) {
  writeAtomic(file, content, { ...opts, durable: true })
}

/**
 * 写 JSON：先写临时文件，再 atomic rename —— 任何时刻读到的都是「旧的完整内容」或「新的完整内容」。
 *
 * 三条保证（都是踩过的坑）：
 * 1. 临时文件唯一：`<file>.tmp-<pid>-<序号>-<时间36进制>`。
 * 2. 失败清理：写或 rename 抛错时删掉临时文件，不在数据目录里留残渣。
 * 3. 可选落盘：`{ durable: true }` 时对临时文件执行 fsync 再 rename。
 * @param {string} file
 * @param {unknown} value
 * @param {{ durable?: boolean, mode?: number }} [opts]
 */
export function writeJson(file, value, { durable = false, mode } = {}) {
  writeAtomic(file, JSON.stringify(value, null, 2), { durable, mode, encoding: 'utf8' })
}

/**
 * 若敏感文件权限过宽（如 0o644/0o666），收紧为指定权限（默认 0o600）。
 * 忽略不存在或只读文件系统错误，不阻塞正常启动读取。
 * @param {string} file
 * @param {number} [mode]
 */
export function tightenFileMode(file, mode = 0o600) {
  try {
    const st = statSync(file)
    if (((st.mode & 0o777) & ~mode) !== 0) chmodSync(file, mode)
  } catch {}
}

/**
 * 移入废纸篓；遇到跨卷 EXDEV 自动 copy+remove，遇到 macOS TCC 权限拒绝（EPERM/EACCES）时回退安全清理，避免抛未捕获异常。
 * @param {string} src
 * @param {string} dest
 * @returns {{ ok: boolean, moved: boolean, fallback?: 'cross-device' | 'direct-remove' }}
 */
export function moveToTrashSafe(src, dest) {
  try {
    ensureDir(dirname(dest))
    renameSync(src, dest)
    return { ok: true, moved: true }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
    if (code === 'EXDEV') {
      try {
        ensureDir(dirname(dest))
        cpSync(src, dest, { recursive: true, force: true })
        rmSync(src, { recursive: true, force: true })
        return { ok: true, moved: true, fallback: 'cross-device' }
      } catch (copyErr) {
        const c2 = copyErr && typeof copyErr === 'object' && 'code' in copyErr ? String(copyErr.code) : ''
        if (c2 !== 'EPERM' && c2 !== 'EACCES') throw copyErr
      }
    } else if (code !== 'EPERM' && code !== 'EACCES') {
      throw error
    }
    rmSync(src, { recursive: true, force: true })
    return { ok: true, moved: false, fallback: 'direct-remove' }
  }
}
