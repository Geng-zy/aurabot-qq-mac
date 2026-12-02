// 工作区搬家：DSH 把会话路径写在日志头、工作区表和缓存里，没有改路径的接口，运行中也不能动这些文件。
// 所以文件搬到新位置，原路径留一个符号链接：DSH 和已有会话照常用原路径，东西实际在新位置。

import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

/** @param {string} dir @returns {{ files: number, bytes: number }} */
function tally(dir) {
  let files = 0
  let bytes = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) {
      const sub = tally(p)
      files += sub.files
      bytes += sub.bytes
    } else {
      files++
      bytes += lstatSync(p).size
    }
  }
  return { files, bytes }
}

/** @param {string} p */
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink() } catch { return false } }
/** @param {string} dir @returns {string} */
function containsLink(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (isLink(p)) return p
    if (e.isDirectory() && containsLink(p)) return p
  }
  return ''
}
/** @param {string} parent @param {string} child */
const inside = (parent, child) => { const r = relative(parent, child); return r === '' || (r !== '..' && !r.startsWith('../') && !isAbsolute(r)) }

// realpath 只能解析存在的路径。先解析最近的父目录，再接上尚未创建的路径。
/** @param {string} path @returns {string} */
function realTarget(path) {
  try { return realpathSync(path) } catch (error) {
    const parent = dirname(path)
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code !== 'ENOENT' || parent === path) throw error
    return join(realTarget(parent), relative(parent, path))
  }
}

/** 现在文件实际在哪（搬过就是新位置）。 @param {string} dir */
export function realWorkspace(dir) {
  try { return realpathSync(dir) } catch { return dir }
}

/** 把工作区搬到 to，原路径 from 留联接。失败时一切恢复原样。 @param {string} from @param {unknown} to */
export function moveWorkspace(from, to) {
  if (!String(to || '').trim() || !isAbsolute(String(to).trim())) return { ok: false, message: `要填完整路径，比如 ${join(homedir(), 'Aurabot', 'qq-chats')}` }
  let target
  try { target = realTarget(resolve(String(to).trim())) }
  catch (error) { return { ok: false, message: '无法读取新位置：' + (error instanceof Error ? error.message : String(error)) } }
  mkdirSync(from, { recursive: true })
  const real = realpathSync(from)
  if (inside(real, target) || inside(target, real)) return { ok: false, message: '新位置不能和现在的位置重叠' }
  if (existsSync(target) && (!statSync(target).isDirectory() || readdirSync(target).length)) return { ok: false, message: '新位置已经有东西了，换一个空文件夹' }
  const linked = isLink(from)
  const badLink = containsLink(real)
  if (badLink) return { ok: false, message: '工作区里有符号链接，搬家可能改变它指向；先移除或改成绝对链接：' + badLink }
  const hold = `${from}.moving`
  if (existsSync(hold)) return { ok: false, message: `${hold} 已存在，上次搬家可能没做完，先看看里面的东西` }
  const undoCopy = () => rmSync(target, { recursive: true, force: true })
  try {
    mkdirSync(dirname(target), { recursive: true })
    cpSync(real, target, { recursive: true, verbatimSymlinks: true })
    const a = tally(real)
    const b = tally(target)
    if (a.files !== b.files || a.bytes !== b.bytes) throw new Error(`复制不完整（${b.files}/${a.files} 个文件）`)
  } catch (error) {
    undoCopy()
    return { ok: false, message: '复制失败，什么都没动：' + (error instanceof Error ? error.message : String(error)) }
  }
  try {
    renameSync(from, hold)
  } catch (error) {
    undoCopy()
    return { ok: false, message: '有文件正在被使用，等她忙完再搬：' + (error instanceof Error ? error.message : String(error)) }
  }
  try {
    symlinkSync(target, from, 'dir')
  } catch (error) {
    renameSync(hold, from)
    undoCopy()
    return { ok: false, message: '建不了联接，什么都没动：' + (error instanceof Error ? error.message : String(error)) }
  }
  let leftover = ''
  try {
    if (linked) {
      unlinkSync(hold)
      rmSync(real, { recursive: true, force: true })
    } else rmSync(hold, { recursive: true, force: true })
  } catch { 
    leftover = linked ? real : hold
   }
  return { ok: true, target, message: `搬好了，文件现在在 ${target}` + (leftover ? `。旧文件没删干净，可以手动删掉 ${leftover}` : '') }
}
