// 给模型的图片准入：把这条消息里的图片交给 DSH 的 attachments 服务校验；数量或总大小超限时
// 只留第一张继续这一轮，全失败就退化成一句文字说明（否则整轮请求会被拒，她就一个字都回不了）。
// 从 chat/hub.js 拆出（2026-11-30 R3 第九刀）。

/**
 * @typedef {{ type?: string, text?: string } & Record<string, unknown>} AdmissionBlock
 * @param {{
 *   optionalService: (name: string) => Record<string, unknown> | null | undefined,
 *   withoutImageBlocks: <T extends AdmissionBlock>(content: T[], keep?: T) => T[],
 *   log: { warn: (...a: unknown[]) => void },
 *   redact: (msg: string) => unknown,
 * }} deps
 */
export function createImageAdmission({ optionalService, withoutImageBlocks, log, redact }) {
    /** @param {AdmissionBlock[]} content */
    async function admit(content) {
      const images = content.filter((part) => part.type === 'image')
      if (!images.length) return content
      const att = optionalService('attachments')
      const admitFn = typeof att?.admitPromptContent === 'function' ? /** @type {(c: AdmissionBlock[]) => Promise<AdmissionBlock[]>} */ (att.admitPromptContent.bind(att)) : null
      const nonImages = withoutImageBlocks(content)
      if (admitFn) {
        try {
          return await admitFn(content)
        } catch (error) {
          const err = error && typeof error === 'object' ? /** @type {{ code?: unknown, message?: unknown }} */ (error) : {}
          const code = String(err.code || '')
          log.warn(`DSH 图片准入失败${code ? `（${code}）` : ''}：`, redact(typeof err.message === 'string' ? err.message : String(error)))
          // DSH 对整批图片原子校验。数量或总大小超限时，留一张可查看的图继续这一轮。
          if (images.length > 1 && ['TOO_MANY_IMAGES', 'IMAGES_TOO_LARGE'].includes(code)) {
            try {
              const first = images[0]
              const reduced = withoutImageBlocks(content, first)
              const admitted = await admitFn(reduced)
              return [...admitted, { type: 'text', text: '（这次只交给你第一张图片，其余图片超出宿主的单次限制。）' }]
            } catch {}
          }
        }
      }
      return [...nonImages, { type: 'text', text: `（这次的 ${images.length} 张图片未能交给你查看，可请对方重发。）` }]
    }
  return admit
}
