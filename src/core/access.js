// 谁能跟她说话、她在每个会话里有多大权限。纯函数。
import { LEGACY_PLATFORM, normPerson, parseChat, parsePerson, refOfChat } from './ids.js'

/** 权限档位：full = DSH 完整工具；social = 只有 QQ 社交工具；chat = 纯聊天，没有工具。 */
export const LEVELS = ['full', 'social', 'chat']

/** @typedef {{ kind?: string, chatId?: string, userId?: unknown, groupId?: unknown, platform?: string }} AccessChatMsg */
/** @typedef {{ ownerQQ?: unknown, ownerLevel?: string, longTasks?: boolean, freedom?: boolean, allow?: { private?: unknown[], groups?: unknown[] }, platforms?: Record<string, { ownerId?: unknown, ownerQQ?: unknown, allow?: { private?: unknown[], groups?: unknown[] }, drawAllow?: { private?: unknown[], groups?: unknown[] } }>, group?: { ownerTools?: string, ownerToolsGroups?: unknown[] }, profilePerms?: Record<string, string> }} AccessConfig */

/** @param {AccessConfig | null | undefined} cfg @param {string} platform */
function platformCfg(cfg, platform) {
  return cfg?.platforms?.[platform] || {}
}
/** @param {AccessConfig | null | undefined} cfg @param {string} platform */
function platformOwner(cfg, platform) {
  const pc = platformCfg(cfg, platform)
  const own = pc.ownerId || pc.ownerQQ
  // 顶层 ownerQQ/allow 只属于旧 QQ；其他平台必须显式配置，不能被 QQ 号/白名单兜底。
  return normPerson(own || (platform === LEGACY_PLATFORM ? cfg?.ownerQQ : ''), platform)
}
/** @param {AccessConfig | null | undefined} cfg @param {string} platform @param {'private' | 'groups'} kind */
function platformAllow(cfg, platform, kind) {
  const own = platformCfg(cfg, platform).allow
  const allow = own || (platform === LEGACY_PLATFORM ? cfg?.allow : {}) || {}
  return (allow[kind] || []).map((id) => normPerson(id, platform))
}

/**
 * @param {AccessConfig | null | undefined} cfg 插件配置
 * @param {AccessChatMsg} msg
 * @returns {{allowed: boolean, reason: string}}
 */
export function checkAllowed(cfg, msg) {
  const chat = parseChat(msg.chatId)
  const platform = chat?.platform || msg.platform || LEGACY_PLATFORM
  const destination = chat?.kind === msg.kind ? refOfChat(msg.chatId) : ''
  if (chat && !destination) return { allowed: false, reason: '会话类型不符' }
  const owner = platformOwner(cfg, platform)
  if (msg.kind === 'private') {
    const who = destination || normPerson(msg.userId, platform)
    if (chat && destination && msg.userId != null && normPerson(msg.userId, chat.platform) !== destination) return { allowed: false, reason: '私聊账号不符' }
    if (who && who === owner) return { allowed: true, reason: '管理员' }
    const list = platformAllow(cfg, platform, 'private')
    return who && list.includes(who)
      ? { allowed: true, reason: '私聊白名单' }
      : { allowed: false, reason: '不在私聊白名单' }
  }
  const group = destination || normPerson(msg.groupId, platform)
  const groups = platformAllow(cfg, platform, 'groups')
  return group && groups.includes(group)
    ? { allowed: true, reason: '群白名单' }
    : { allowed: false, reason: '不在群白名单' }
}

/** 群聊里给不给本机工具：off = 不给；owner = 只有管理员说话那一轮给。 */
export const GROUP_OWNER_TOOLS = ['off', 'owner']

/**
 * 这个群当前该给哪一档。ownerToolsGroups 非空时只在列出的群里生效（留空 = 所有群）。
 * @param {AccessConfig | null | undefined} cfg
 * @param {AccessChatMsg | null | undefined} chat
 * @returns {'off'|'owner'}
 */
export function groupOwnerTools(cfg, chat) {
  if (!chat || chat.kind !== 'group') return 'off'
  const mode = cfg?.group?.ownerTools
  if (mode !== 'owner') return 'off'
  const platform = parseChat(chat.chatId)?.platform || LEGACY_PLATFORM
  const list = (cfg?.group?.ownerToolsGroups || []).map((id) => normPerson(id, platform)).filter(Boolean)
  if (list.length && !list.includes(refOfChat(chat.chatId) || normPerson(chat.groupId, platform))) return 'off'
  return mode
}

/** 这个会话用哪一档权限。群聊默认不超过 social，除非管理员给这个群开了本机工具。 @param {AccessConfig | null | undefined} cfg @param {AccessChatMsg} chat */
export function levelFor(cfg, chat) {
  if (chat.kind === 'private' && isOwner(cfg, chat.userId, chat.chatId)) {
    return LEVELS.includes(String(cfg?.ownerLevel || '')) ? String(cfg?.ownerLevel) : 'full'
  }
  if (chat.kind === 'group' && groupOwnerTools(cfg, chat) !== 'off') return 'group-full'
  return 'social'
}

/** 档位 → agent preset id。 @param {string} level @param {AccessConfig | null | undefined} [cfg] */
export function presetFor(level, cfg) {
  if (level === 'group-full') return 'aurabot-group-owner'
  if (level !== 'full') return 'aurabot-social'
  return cfg && cfg.longTasks ? 'aurabot-private-long' : 'aurabot-private'
}

/** 只有管理员能做的事（群管、点歌、写文件……）。 @param {AccessConfig | null | undefined} cfg @param {unknown} userId @param {unknown} [chatId] */
export function isOwner(cfg, userId, chatId) {
  const chat = parseChat(chatId)
  const platform = chat?.platform || LEGACY_PLATFORM
  const person = parsePerson(userId, platform)
  return Boolean(person && (!chat || person.platform === chat.platform) && normPerson(userId, platform) === platformOwner(cfg, platform))
}

/** 管理员以外的用户仅能在单独开放生图的 QQ 会话里请求画图。 @param {AccessConfig | null | undefined} cfg @param {unknown} chatId */
export function drawChatAllowed(cfg, chatId) {
  const chat = parseChat(chatId)
  if (chat?.platform !== LEGACY_PLATFORM) return false
  const list = chat.kind === 'private' ? 'private' : 'groups'
  const platform = platformCfg(cfg, chat.platform)
  const id = normPerson(chat.id, chat.platform)
  const allow = (platformAllow(cfg, chat.platform, list) || [])
  const draw = (platform.drawAllow?.[list] || []).map((x) => normPerson(x, chat.platform))
  return allow.includes(id) && draw.includes(id)
}

/** @param {AccessConfig | null | undefined} cfg */
export const freeWill = (cfg) => cfg?.freedom !== false
/** 「只有管理员开口才行」的地方：自由开着就由她决定，关着才要管理员开口。 @param {AccessConfig | null | undefined} cfg @param {unknown} allOwner */
export const ownerOrFree = (cfg, allOwner) => freeWill(cfg) || Boolean(allOwner)

/** 改资料类操作（改昵称 / 签名 / 头像），以及处理好友申请、改白名单的三档权限。 */
export const PROFILE_PERM_LEVELS = ['off', 'owner', 'all']
const OWNER_PROFILE_KEYS = ['qqNickname', 'qqSignature', 'qqAvatar', 'qqFriendRequest', 'whitelist']
export const PROFILE_PERM_KEYS = [...OWNER_PROFILE_KEYS]
/** 没设过的档位：一律默认仅管理员；需要放开时在面板单独开。 @param {string} _key */
export const profilePermDefault = (_key) => 'owner'
/** @param {AccessConfig | null | undefined} cfg @param {string} key */
export const permOf = (cfg, key) => {
  const p = cfg?.profilePerms?.[key]
  return typeof p === 'string' && PROFILE_PERM_LEVELS.includes(p) ? p : profilePermDefault(key)
}

/** 这一档在这个会话里要不要挂工具。owner = 只在管理员私聊里挂；all = 哪都挂；off = 不挂。 @param {AccessConfig | null | undefined} cfg @param {string} key @param {AccessChatMsg} chat */
export function profileToolVisible(cfg, key, chat) {
  const p = permOf(cfg, key)
  if (OWNER_PROFILE_KEYS.includes(key)) {
    if (p === 'off') return false
    return chat.kind === 'group' ? p === 'all' : chat.kind === 'private' && isOwner(cfg, chat.userId, chat.chatId)
  }
  if (p !== 'off' && freeWill(cfg)) return chat.kind === 'private' || chat.kind === 'group'
  if (p === 'all') return chat.kind === 'private' || chat.kind === 'group'
  if (p === 'owner') return chat.kind === 'private' && isOwner(cfg, chat.userId, chat.chatId)
  return false
}

/** 执行时再查一遍（面板可能刚改过）。allOwner = 这一轮说话的人全是管理员。 @param {AccessConfig | null | undefined} cfg @param {string} key @param {AccessChatMsg} chat @param {unknown} allOwner */
export function profilePermits(cfg, key, chat, allOwner) {
  const p = permOf(cfg, key)
  if (p === 'off') return { ok: false, message: '这个操作在面板里关掉了' }
  if (!profileToolVisible(cfg, key, chat)) return { ok: false, message: '这里不能做这个操作' }
  if (OWNER_PROFILE_KEYS.includes(key)) return allOwner ? { ok: true } : { ok: false, message: '只有管理员开口才能做这个操作' }
  if (freeWill(cfg)) return { ok: true }
  if (p === 'owner' && !allOwner) return { ok: false, message: '只有管理员私聊让我改才行' }
  return { ok: true }
}
