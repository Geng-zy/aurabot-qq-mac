// 内置模块：生视频。走「本地接口」的 video 脚本（ComfyUI 等），做完自动发回聊天。
// 生视频要十几分钟，不能让这一轮一直等：工具马上返回，后台做完再发。

import { pathToFileURL } from 'node:url'
import { defineTool, str } from '../../tools/tools.js'
import { ownerOrFree, freeWill } from '../../chat/access.js'

/** @param {unknown} error */
const errMsg = (error) => (error instanceof Error ? error.message : String(error))

/** 脚本的返回值统一成文件路径：字符串或 { file }。
 * @param {unknown} r
 */
export const videoFile = (r) => String(typeof r === 'string' ? r : (r && typeof r === 'object' && 'file' in r ? r.file : '') || '').trim()

export default {
  id: 'video',
  name: '生视频',
  version: '1.0.0',
  description: '用本地脚本生成视频并发到聊天（qq_generate_video）',
  /** @param {import('../aurabot.d.ts').Api} api */
  setup(api) {
    const { hub, local } = api.core
    let running = false
    const lifetime = new AbortController()
    const isCurrent = () => !lifetime.signal.aborted
    // 平台发不了文件/视频时不接任务：避免生成十几分钟后才发现发不出去。
    /** @param {import('../aurabot.d.ts').Chat} [chat] */
    const canDeliver = (chat) => {
      try { return !chat?.chatId || api.core.channels?.of?.(chat.chatId)?.caps?.files !== false } catch { return true }
    }
    api.onDispose?.(() => lifetime.abort(new Error('生视频模块已关闭')))

    /** @param {string} chatId @param {string} file */
    async function deliver(chatId, file) {
      let receipt
      try {
        receipt = await hub.sendSegments?.(chatId, [{ type: 'video', data: { file: pathToFileURL(file).href } }], '[视频]', { throwOnError: true, timeoutMs: 120_000, isCurrent })
      } catch (error) {
        if (!isCurrent()) return
        if (error && typeof error === 'object' && 'uncertain' in error && error.uncertain) throw new Error('视频已生成，可能已发出，网关没有确认')
        api.log.warn('按视频发送失败，改发文件：', errMsg(error))
        try { receipt = await hub.sendFile?.(chatId, file) }
        catch (uploadError) { throw new Error('视频已生成，文件发送未确认：' + errMsg(uploadError)) }
      }
      if (!receipt && isCurrent()) throw new Error('视频已生成，未确认送达')
    }

    /** @param {string} chatId @param {{ prompt: string, seconds?: number }} args */
    async function generate(chatId, args) {
      running = true
      try {
        const file = videoFile(await local.call('video', args, { signal: lifetime.signal }))
        if (!isCurrent()) return
        if (!file) throw new Error('脚本没有返回视频文件')
        await deliver(chatId, file)
      } catch (error) {
        if (isCurrent()) await hub.sendText?.(chatId, `视频任务：${errMsg(error).slice(0, 200)}`).catch(() => {})
      } finally {
        running = false
      }
    }

    api.rule(() => (local.active('video')
      ? ['- 你能用 qq_generate_video 生成视频，' + (freeWill(api.config()) ? '想做就做（别人让你做，做不做你自己定）。' : '只有管理员让你做时才用。') + '生成很慢，通常要十几分钟，开始前先告诉对方要等多久；做好会自动发出来，不用再发一次。']
      : []))

    api.tool(({ chat, sessionId }) => (local.active('video') && chat.kind !== 'system' && canDeliver(chat) ? /** @type {import('../aurabot.d.ts').Tool} */ (defineTool({
      name: 'qq_generate_video',
      description: '生成一段视频，做好后自动发到当前聊天。很慢，通常要十几分钟，开始前先告诉对方要等。' + (freeWill(api.config()) ? '做不做你自己定。' : '只有管理员让你做时才用。'),
      properties: { prompt: str('视频内容描述'), seconds: str('可选：时长（秒）') },
      required: ['prompt'],
      execute: async ({ prompt, seconds }) => {
        if (!ownerOrFree(api.config(), hub.turnSendersAllOwner?.(sessionId))) return { ok: false, message: '只有管理员能让我生成视频' }
        const text = String(prompt || '').trim()
        if (!text) return { ok: false, message: '要生成什么内容？' }
        if (!isCurrent()) return { ok: false, message: '生视频模块已关闭' }
        if (!canDeliver(chat)) return { ok: false, message: '这个平台发不了视频' }
        if (running) return { ok: false, message: '上一段视频还在生成，等它好了再说' }
        generate(chat.chatId, { prompt: text, seconds: Number(seconds) || undefined }).catch(() => {})
        return { ok: true, message: '开始生成了，做好会自动发到这里。告诉对方要等一阵子，这一轮不用再发视频。' }
      },
    })) : []))
  },
}
