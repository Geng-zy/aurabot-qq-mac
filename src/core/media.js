// 面向模块的媒体读取：返回字节，不暴露全局数据目录或素材文件路径。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './store.js'
import { findFfmpeg } from './img.js'
import { mimeOf } from './image-info.js'
import { parseWav, toMono16k } from './wav.js'
import { stickerFileIn } from './sticker-path.js'

/**
 * @param {{
 *   root: string,
 *   use: (id: string) => { library?: () => { items: Array<{ md5: string, file?: string } & Record<string, unknown>> } } | null | undefined,
 *   config: () => { local?: { ffmpegPath?: string } },
 * }} deps
 */
export function createMediaAccess({ root, use, config }) {
  /** @param {string} path */
  function picture(path) {
    if (!existsSync(path)) return null
    const bytes = readFileSync(path), type = mimeOf(bytes)
    return type.startsWith('image/') ? { bytes, type } : null
  }
  return {
    mimeOf, parseWav, toMono16k,
    ffmpegPath: () => findFfmpeg(config().local?.ffmpegPath || ''),
    avatar: () => picture(existsSync(dataDir('avatar.img')) ? dataDir('avatar.img') : join(root, 'assets', 'dafeiyu.jpg')),
    /** @param {string} md5 */
    sticker(md5) {
      const item = use('stickers')?.library?.().items.find((i) => i.md5 === md5)
      return item ? picture(stickerFileIn(dataDir('stickers'), item)) : null
    },
  }
}
