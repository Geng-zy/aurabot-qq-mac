/**
 * @typedef {{ id: string, path?: string }} WorkspaceRecord
 * @typedef {{ list: () => WorkspaceRecord[], create: (dir: string, title: string) => Promise<WorkspaceRecord> }} WorkspaceRegistry
 * @param {{
 *   channels: { platforms?: () => string[], get: (p: string) => { label?: string } | null | undefined },
 *   chatInfo: (chatId: string) => { platform: string, kind: string, id: string },
 *   dsh: { get?: (k: string) => unknown, workspaceRegistry?: WorkspaceRegistry | null },
 *   getConfig: () => { ownerQQ?: unknown, platforms?: Record<string, { ownerQQ?: unknown } | undefined> } & Record<string, unknown>,
 *   groupKey: (chatId: string) => string,
 *   groupNames: Map<string, string>,
 *   log: { info: (...a: unknown[]) => void },
 *   mkdirSync: (p: string, o?: { recursive?: boolean }) => void,
 *   ownerLabel: () => string,
 *   parseChat: (chatId: string) => { platform?: string } | null | undefined,
 *   workspaceDirOf: (cfg: Record<string, unknown>, platform?: string) => string,
 *   workspaceTitleOf: (platform: string) => string,
 * }} deps
 */
export function createWorkspaceHelpers({ channels, chatInfo, dsh, getConfig, groupKey, groupNames, log, mkdirSync, ownerLabel, parseChat, workspaceDirOf, workspaceTitleOf }) {
  async function ensureWorkspace(platform = 'qq') {
    const reg = /** @type {WorkspaceRegistry | null | undefined} */ (dsh.get?.('workspaceRegistry') ?? (() => { try { return dsh.workspaceRegistry } catch { return null } })())
    if (!reg) throw new Error('宿主没有 workspaceRegistry（需要 DSH 桌面版 / Web 组合）')
    const dir = workspaceDirOf(getConfig(), platform)
    mkdirSync(dir, { recursive: true })
    /** @param {unknown} p */
    const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase()
    let ws = reg.list().find((w) => norm(w.path) === norm(dir))
    if (!ws) {
      const title = workspaceTitleOf(platform)
      ws = await reg.create(dir, title)
      log.info('建好了工作区「' + title + '」：' + dir)
    }
    return ws
  }

  function controller() {
    const c = /** @type {Record<string, unknown> | null | undefined} */ (dsh.get?.('sessionController'))
    if (!c) throw new Error('宿主没有 sessionController（需要 DSH 桌面版 / Web 组合）')
    return c
  }

  /** @param {string} chatId */
  function platformLabel(chatId) {
    const platform = parseChat(chatId)?.platform || channels.platforms?.()[0] || 'qq'
    return channels.get(platform)?.label || (platform === 'qq' ? 'QQ' : platform || '平台')
  }
  /** @param {{ chatId: string, kind: string, title?: string, groupId?: unknown, nickname?: string, userId?: unknown }} chat */
  function titleFor(chat) {
    const owner = ownerLabel()
    const label = platformLabel(chat.chatId)
    if (chat.kind === 'system') {
      // 扩展模块传进来的 title 可能自带「QQ · 」前缀，别再拼一次
      const t = String(chat.title || '后台')
      return t.startsWith(`${label} · `) ? t : `${label} · ${t}`
    }
    if (chat.kind === 'group') return `${label} 群 · ${groupNames.get(groupKey(chat.chatId)) || chat.groupId}`
    const info = chatInfo(chat.chatId)
    const ownerId = String(getConfig().platforms?.[info.platform]?.ownerQQ || getConfig().ownerQQ || '')
    return info.id === ownerId ? `${label} · ${owner}私聊` : `${label} 私聊 · ${chat.nickname || chat.userId}`
  }

  // ---------- 新会话挂不上工作区：按 1、5、15、30、60 分钟退避（来自原项目 4d65ee7） ----------
  /** @param {string} chatId */
  const workspacePlatform = (chatId) => parseChat(chatId)?.platform || 'qq'
  /** @param {string} chatId */
  const workspacePathOf = (chatId) => workspaceDirOf(getConfig(), workspacePlatform(chatId))
  /** @param {string} path */
  const isCurrentWorkspacePath = (path) => (channels.platforms?.() || []).some((p) => workspaceDirOf(getConfig(), p) === path)
  return { ensureWorkspace, controller, platformLabel, titleFor, workspacePathOf, isCurrentWorkspacePath }
}
