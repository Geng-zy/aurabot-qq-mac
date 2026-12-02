// 图片小工具：找 ffmpeg、把图缩小（生图的结果要回传给模型时用，太大的图不能直接塞进上下文）。

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mimeOf } from './image-info.js'

/** ffmpeg 在哪：配置里填的 > PATH 里的 > Homebrew 等常见安装位置（从程序坞打开的 DSH，PATH 里通常没有 Homebrew）。找不到返回 ''。 */
export function findFfmpeg(configured = '', { pathEnv = process.env.PATH || '', exists = existsSync } = {}) {
  const cands = []
  const own = String(configured || '').trim()
  if (own) cands.push(own)
  for (const d of String(pathEnv).split(':')) if (d && d.trim()) cands.push(join(d.trim(), 'ffmpeg'))
  cands.push('/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg')
  for (const c of cands) { try { if (exists(c)) return c } catch {} }
  return ''
}

/**
 * 把图缩到 maxSide 以内，输出 JPEG（走 stdin/stdout，不落临时文件）。
 * 失败 / 没 ffmpeg 返回 null，不抛。
 */
/**
 * 找宿主自带的 sharp：先在插件自己能解析的地方找，再找 DSH（Electron）的 app.asar。
 * 找到了就用它缩图，用户不必另外装 ffmpeg。找不到返回 null。
 * @param {{ resourcesPath?: string, importer?: (u: string) => Promise<Record<string, unknown> & { default?: unknown }> }} [opts]
 */
export async function findSharp({ resourcesPath = (/** @type {NodeJS.Process & { resourcesPath?: string }} */ (process)).resourcesPath, importer = (u) => import(u) } = {}) {
  try {
    const m = await importer('sharp')
    if (m) return m.default || m
  } catch {}
  const cands = resourcesPath ? [
    join(resourcesPath, 'app.asar', 'dsh', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'dsh', 'node_modules', 'sharp', 'dist', 'index.mjs'),
    join(resourcesPath, 'app', 'node_modules', 'sharp', 'dist', 'index.mjs'),
  ] : []
  for (const file of cands) {
    if (!existsSync(file)) continue
    try {
      const m = await importer(pathToFileURL(file).href)
      if (m) return m.default || m
    } catch {}
  }
  return null
}

/** 用 sharp 缩图（输出 JPEG）；sharp 不可用或出错返回 null，不抛。 @param {unknown} sharp @param {Buffer} buf @param {number} maxSide */
export async function shrinkWithSharp(sharp, buf, maxSide) {
  if (typeof sharp !== 'function') return null
  try {
    const fn = /** @type {(b: Buffer) => { rotate: () => { resize: (o: Record<string, unknown>) => { jpeg: (o: Record<string, unknown>) => { toBuffer: () => Promise<Buffer> } } } }} */ (sharp)
    const out = await fn(buf)
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer()
    return Buffer.isBuffer(out) && out.length ? out : null
  } catch { 
    return null
   }
}

/** @param {Buffer} buf @param {number} maxSide @param {string} ffmpeg @param {{ timeoutMs?: number }} [opts] @returns {Promise<Buffer | null>} */
export function shrinkImage(buf, maxSide, ffmpeg, { timeoutMs = 30000 } = {}) {
  if (!ffmpeg) return Promise.resolve(null)
  return new Promise((resolve) => {
    let settled = false
    /** @param {Buffer | null} v */
    const finish = (v) => { if (!settled) { settled = true; resolve(v) } }
    let proc
    try {
      proc = spawn(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        '-i', 'pipe:0',
        '-vf', `scale='min(${maxSide},iw)':-2`,
        '-frames:v', '1', '-q:v', '4', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1',
      ])
    } catch { 
      return finish(null)
     }
    /** @type {Buffer[]} */
    const out = []
    const timer = setTimeout(() => { try { proc.kill() } catch {} ; finish(null) }, timeoutMs)
    proc.stdout.on('data', (d) => out.push(d))
    proc.stderr.on('data', () => {}) // 占位，别让管道堵住
    // ffmpeg 可能在输入写完前退出（坏图、路径不对等）；stdin 的异步错误不能让宿主进程崩溃。
    proc.stdin.on('error', () => { clearTimeout(timer); try { proc.kill() } catch {} ; finish(null) })
    proc.on('error', () => { clearTimeout(timer); finish(null) })
    proc.on('close', () => { clearTimeout(timer); const b = Buffer.concat(out); finish(b.length ? b : null) })
    try { proc.stdin.end(buf) } catch { finish(null) }
  })
}

/**
 * 工具结果里要带的那张图：太大的先缩图，再交给 DSH 的附件服务登记成附件块。
 * @param {{ attachments?: { admitPromptContent?: (blocks: unknown[]) => Promise<unknown[]> }, get?: (k: string) => unknown } | null | undefined} dsh
 * @param {Buffer} buf
 * @param {{ ffmpegPath?: string, maxSide?: number, maxBytes?: number, log?: { debug?: (...a: unknown[]) => void } | null }} [opts]
 */
export async function imageToolBlock (dsh, buf, { ffmpegPath = '', maxSide = 1024, maxBytes = 500 * 1024, log = null } = {}) {
  if (!dsh) return null
  let data = buf
  let mediaType = mimeOf(buf)
  if (buf.length > maxBytes || mediaType === 'image/gif') {
    const ffmpeg = findFfmpeg(ffmpegPath)
    let small = ffmpeg ? await shrinkImage(buf, maxSide, ffmpeg) : null
    // 没装 ffmpeg 时用 DSH 自带的 sharp（libvips），用户不必额外安装
    if (!small) small = await shrinkWithSharp(await findSharp(), buf, maxSide)
    if (!small || small.length > maxBytes) {
      log?.debug?.('图片无法生成安全静态预览，工具结果里就不带图了')
      return null
    }
    log?.debug?.(`工具结果里的图缩到 ${Math.round(small.length / 1024)}KB（原 ${Math.round(buf.length / 1024)}KB）`)
    data = small
    mediaType = 'image/jpeg'
  }
  const att = dsh.attachments || (typeof dsh.get === 'function' ? /** @type {typeof dsh.attachments} */ (dsh.get('attachments')) : null)
  if (!att || typeof att.admitPromptContent !== 'function') return null
  try {
    const [rawBlock] = await att.admitPromptContent([{ type: 'image', data: data.toString('base64'), mediaType }])
    const block = rawBlock && typeof rawBlock === 'object' ? /** @type {Record<string, unknown>} */ (rawBlock) : null
    if (block && block.type === 'image' && block.attachment) {
      const registered = { ...block }
      delete registered.data // 登记过的附件块不再携带原始 base64。
      return registered
    }
    log?.debug?.('宿主没把图登记成附件块，工具结果里不带图')
  } catch (error) {
    log?.debug?.('图片的图登记成附件失败：', error instanceof Error ? error.message : String(error))
  }
  return null
}
