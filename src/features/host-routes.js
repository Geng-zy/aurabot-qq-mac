// 宿主接触面的取证接口：只读，给面板和实机验收查询全局工具探测结果与挂载计划。
import { probeGlobalTools } from '../integration/host-tools.js'
import { planMount } from '../chat/mount-plan.js'
import { levelFor } from '../chat/access.js'

/**
 * @param {{
 *   route: (path: string, fn: (req: { url?: string }) => Promise<unknown>) => void,
 *   ctx?: { tools?: unknown },
 *   getConfig?: () => import('../../types/aurabot-core.d.ts').ConfigObject | undefined,
 * }} deps
 */
export function registerHostRoutes({ route, ctx, getConfig }) {
  // 只读：给一个假设的聊天与级别，算出「这套挂载权限与指纹是什么」。
  route('/host/mount-plan', async (req) => {
    const q = new URL(String(req?.url || '/'), 'http://127.0.0.1').searchParams
    const chatId = String(q.get('chat') || '')
    const level = /** @type {'full' | 'social' | 'chat'} */ (String(q.get('level') || 'chat'))
    if (!chatId) return { ok: false, message: '给一个 chat，例如 ?chat=qq:group:123&level=chat' }
    const kind = chatId.includes(':group:') ? 'group' : chatId.includes(':private:') ? 'private' : 'system'
    const tail = chatId.split(':').pop() || ''
    // levelFor 会按 userId / groupId 查白名单，字段必须从 chatId 里还原出来，否则一律判成「无权限」
    const chat = { kind, chatId, userId: kind === 'private' ? tail : '', groupId: kind === 'group' ? tail : '', nickname: '' }
    const config = getConfig ? getConfig() : undefined
    const plan = planMount({
      chatKind: kind, level, groupLevel: levelFor(config, chat),
      botQQ: config?.botQQ, ownerRevision: '',
      toolNames: [], generation: 0,
    })
    return { ok: true, chat: { chatId, kind, level }, groupLevel: levelFor(config, chat), plan }
  })

  route('/host/tools', async () => {
    // 宿主没注入 tools 时，读属性本身就会抛（cordis: cannot get property … without inject）。
    // 这是**能力缺失**，不是错误：如实报 view: 'none' 并带上原因，别让面板拿到一个 500。
    let tools = null
    let missing = ''
    try { tools = ctx?.tools ?? null } catch (error) { missing = String((error instanceof Error && error.message) || error).slice(0, 160) }
    const probe = probeGlobalTools(tools)
    if (missing && !probe.error) probe.error = missing
    return { ok: true, probe }
  })
}
