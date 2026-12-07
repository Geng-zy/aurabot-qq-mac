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
 * 写 JSON：先写临时文件，再 atomic rename —— 任何时刻读到的都是「旧的完整内容」或「新的完整内容」。
 *
 * 三条保证（都是踩过的坑）：
 * 1. 临时文件唯一：`<file>.tmp-<pid>-<序号>-<时间36进制>`。旧版只用 pid，进程崩在一次写到一半之后
 *    留下的 `<file>.tmp-<pid>` 会被下一次同 pid 的写覆盖/复用，写到一半的内容可能被 rename 成正式文件。
 * 2. 失败清理：写或 rename 抛错时删掉临时文件，不在数据目录里留残渣（备份、清单都按扩展名扫目录）。
 * 3. 可选落盘：rename 是原子的，但数据没 fsync 时掉电会留下空文件。默认不 fsync（热点路径每次消息都会写），
 *    配置这种「丢了很疼」的文件传 `{ durable: true }`。
 *
 * 注意：这是**同步**写。同步 I/O 在事件循环里天然串行，所以同进程并发调用不会交错；
 * 唯一的并发风险来自跨进程，靠临时文件名里的 pid + 序号 + 时间区分。
 * @param {string} file
 * @param {unknown} value
 * @param {{ durable?: boolean, mode?: number }} [opts]
 */
export function writeJson(file, value, { durable = false, mode } = {}) {
  ensureDir(dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${(tmpSeq = (tmpSeq + 1) % 1e9)}-${Date.now().toString(36)}`
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), mode !== undefined ? { encoding: 'utf8', mode } : 'utf8')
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
