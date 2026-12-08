// 图文日记只取表情、公开浏览记录和管理员明确指定的目录，不读取聊天流水或私人记忆。

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync, readFileSync } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { stickerPath } from '../../../../features/sticker-library.js'
import { dataDir } from '../../../../core/store.js'
import { clipText } from '../../../../core/text.js'

/** @param {unknown} value */
export const clip = (value, max = 160) => clipText(String(value || '').replace(/[\r\n\t]+/g, ' ').trim(), max)
/** @param {unknown} value */
export const sourceId = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 28)
/** @param {unknown} value */
export const publicText = (value) => !/(?:cookie|sessionid|access.token|验证码|身份证|银行卡|密码|手机号|住址|病历|私聊原文|\b\d{7,}\b|[\w.+-]+@[\w.-]+\.[a-z]{2,})/i.test(String(value))

/** @param {unknown} value */
export function imageFolder(value) {
  const folder = String(value || '').trim()
  if (!folder) return ''
  if (!isAbsolute(folder)) throw new Error('请填写图片文件夹的完整路径')
  const path = resolve(folder)
  if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory()) throw new Error('图片目录不能是链接，且必须是文件夹')
  return realpathSync(path)
}

/** @param {string} root @param {string} file */
export function insideFolder(root, file) {
  const rel = relative(root, file)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

// 只信任本模块的归档格式；重新校验链接，避免手改 sidecar 把登录参数带回空间。
/** @param {string} file */
function archiveMetadata(file) {
  try {
    const sidecar = file + '.json'
    const stat = lstatSync(sidecar)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) return {}
    const metadata = JSON.parse(readFileSync(sidecar, 'utf8'))
    if (metadata.schema !== 1 || metadata.kind !== 'browsing') return {}
    const url = new URL(metadata.url)
    let id = ''
    if (metadata.platform === '小红书') id = /^\/explore\/([a-f0-9]{24})\/?$/i.exec(url.pathname)?.[1] || ''
    if (metadata.platform === '触站') id = /^\/draw\/(\d{1,15})\/?$/.exec(url.pathname)?.[1] || ''
    if (metadata.platform === '淘宝') id = url.searchParams.get('id') || ''
    const canonical = sourceLink(metadata.platform, { id })
    if (!canonical || new URL(canonical).hostname !== url.hostname) return {}
    const title = clip(metadata.title, 70)
    const author = clip(metadata.author, 40)
    if (!title || !publicText(title + author)) return {}
    return { sourceKind: 'browsing', platform: String(metadata.platform), title, author, url: canonical, caption: '浏览归档：' + metadata.platform + '《' + title + '》' }
  } catch { return {} }
}

/** 最多三层、1500 个目录项、60 张图；空目录配置不会扫描任何地方。 @param {unknown} folder */
export function localPictures(folder) {
  const root = imageFolder(folder)
  if (!root) return []
  const queue = [{ dir: root, depth: 0 }]
  /** @type {Array<{ id: string, kind: string, src: string, root: string, caption: string, at: number, sourceKind?: string, platform?: string, title?: string, author?: string, url?: string }>} */
  const files = []
  let entries = 0
  while (queue.length && entries < 1500) {
    const next = queue.shift()
    if (!next) break
    const { dir, depth } = next
    let items
    try { items = readdirSync(dir, { withFileTypes: true }) } catch { continue }
    for (const item of items) {
      if (++entries > 1500) break
      if (item.isSymbolicLink()) continue
      const file = join(dir, item.name)
      try {
        const stat = lstatSync(file)
        if (stat.isSymbolicLink() || !insideFolder(root, realpathSync(file))) continue
        if (stat.isDirectory() && depth < 3) queue.push({ dir: file, depth: depth + 1 })
        if (!stat.isFile() || !/\.(png|jpe?g|gif|webp)$/i.test(file) || stat.size <= 0 || stat.size > 8 * 1024 * 1024) continue
        const caption = clip(basename(file, extname(file)), 60)
        if (!publicText(caption)) continue
        files.push({ id: 'local:' + sourceId(file), kind: 'local', src: file, root, caption, at: stat.mtimeMs, ...archiveMetadata(file) })
      } catch { /* 文件被移动或无法读取时跳过。 */ }
    }
  }
  return files.sort((a, b) => b.at - a.at).slice(0, 60)
}

/** @param {unknown} value */
function remoteImage(value) {
  try {
    const url = new URL(String(value || ''))
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

// 公开作品链接重新构造，不把 Cookie、分享令牌或任意查询参数带进正文。
/** @param {string} platform @param {{ id?: unknown }} item */
function sourceLink(platform, item) {
  const id = String(item.id || '')
  if (platform === '小红书' && /^[a-f0-9]{24}$/i.test(id)) return 'https://www.xiaohongshu.com/explore/' + id
  if (platform === '淘宝' && /^\d{5,25}$/.test(id)) return 'https://item.taobao.com/item.htm?id=' + id
  if (platform === '触站' && /^\d{1,15}$/.test(id)) return 'https://www.huashi6.com/draw/' + id
  return ''
}

/**
 * @typedef {{ id: string, kind: string, src: string, root?: string, sourceKind?: string, caption: string, title?: string, author?: string, platform?: string, url?: string, at: number, recent?: boolean }} SourcePicture
 * @param {{ use?: (id: string) => ({ state?: () => { history?: unknown[] }, library?: () => { items?: unknown[] } } | null) }} api
 * @param {{ browsing?: boolean, stickers?: boolean, local?: boolean, folder?: unknown }} settings
 * @param {Array<Record<string, unknown>>} [history]
 * @param {number} [now]
 */
export function collectSources(api, settings, history = [], now = Date.now()) {
  /** @type {Array<{ id: string, text: string, at: number }>} */
  const events = []
  /** @type {SourcePicture[]} */
  const pictures = []
  const seen = new Set()
  const used = new Set(history.filter((row) => row.ok && !row.dryRun).slice(0, 4).flatMap((row) => (Array.isArray(row.media) ? row.media : []).map((/** @type {{ sourceId?: unknown }} */ image) => image.sourceId)))
  const add = (/** @type {SourcePicture} */ picture) => {
    if (!picture.src || seen.has(picture.src)) return
    seen.add(picture.src)
    pictures.push({ ...picture, recent: used.has(picture.id) })
  }
  if (settings.browsing) {
    /** @type {Array<[string, string, string[]]>} */
    const platforms = [
      ['xhs', '小红书', ['read', 'share']],
      ['taobao', '淘宝', ['select', 'share']],
      ['huashi6', '触站', ['read', 'share']],
    ]
    for (const [id, platform, kinds] of platforms) {
      /** @type {unknown[]} */
      let rows = []
      try { rows = api.use?.(id)?.state?.()?.history || [] } catch { continue }
      if (!Array.isArray(rows)) continue
      for (const rawRow of rows.slice(0, 80)) {
        if (!rawRow || typeof rawRow !== 'object') continue
        const row = /** @type {Record<string, unknown>} */ (rawRow)
        if (!kinds.includes(String(row.kind || '')) || row.ok === false || row.dryRun || !(Number(row.at) >= now - 48 * 3600_000 && Number(row.at) <= now)) continue
        const items = row.note ? [row.note] : row.item ? [row.item] : Array.isArray(row.items) ? row.items.slice(0, 2) : [row]
        for (const rawItem of items) {
          if (!rawItem || typeof rawItem !== 'object') continue
          const item = /** @type {Record<string, unknown>} */ (rawItem)
          const title = clip(item.title || row.title, 70)
          const author = clip(item.author, 40)
          const url = sourceLink(platform, item)
          if (!title || !url || !publicText(title + author)) continue
          const key = id + ':' + sourceId(url)
          if (events.some((event) => event.id === key)) continue
          // 不沿用评论、私信或模型旧感想，避免把私人信息写进公开日记。
          events.push({ id: key, text: `浏览了${platform}的公开作品《${title}》`, at: Number(row.at) })
          add({ id: key, kind: 'browsing', src: remoteImage(item.cover || (Array.isArray(item.images) ? item.images[0] : undefined)), caption: platform + '《' + title + '》', title, author, platform, url, at: Number(row.at) })
        }
      }
    }
  }
  if (settings.stickers) {
    /** @type {Array<{ file?: unknown, name?: unknown, tags?: unknown, md5?: unknown, at?: number }>} */
    let items = []
    try { items = /** @type {typeof items} */ (api.use?.('stickers')?.library?.()?.items || []) } catch {}
    if (!Array.isArray(items)) items = []
    for (const item of items.slice(-300)) {
      if (!item || typeof item.file !== 'string' || basename(item.file) !== item.file || /[\\/]/.test(item.file) || !/\.(png|jpe?g|gif|webp)$/i.test(item.file)) continue
      const caption = clip([item.name, ...(Array.isArray(item.tags) ? item.tags : [])].filter(Boolean).join(' · '), 100)
      if (!caption || !publicText(caption)) continue
      const src = stickerPath({ file: item.file })
      if (src) add({ id: 'sticker:' + item.md5, kind: 'sticker', src, root: dataDir('stickers'), caption, at: item.at || 0 })
    }
  }
  let folderError = ''
  if (settings.local && settings.folder) {
    try { localPictures(settings.folder).forEach(add) }
    catch { folderError = '指定的图片目录无法读取，请检查路径和权限。' }
  }
  return { events: events.slice(0, 18), pictures, folderError }
}
