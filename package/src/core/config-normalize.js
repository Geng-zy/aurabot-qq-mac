// @ts-check
// 配置归一化：把「手改过的 / 旧版本留下的 / 面板刚提交的」原始对象整理成当前形状。
// 核心/安全/浏览器/平台配置在此归一化，媒体与群聊模块分别委托 config-normalize-media / config-normalize-chat。

import { DEFAULTS } from './config-defaults.js'
import { LEVELS, PROFILE_PERM_KEYS, PROFILE_PERM_LEVELS, profilePermDefault } from './access.js'
import { normalizeChatModels } from './chat-model.js'
import { normalizeChatAndSystemConfig } from './config-normalize-chat.js'
import { normalizeMediaConfig } from './config-normalize-media.js'
import { normalizeMirrorConfig } from './github-mirror.js'

/**
 * 判断值是否为非数组普通对象。
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
export const isObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v))

/**
 * 递归深合并配置对象（忽略原型污染键）。
 * @template T
 * @param {T} base
 * @param {unknown} over
 * @returns {T}
 */
export function deepMerge(base, over) {
  if (!isObj(over)) return structuredClone(base)
  const out = /** @type {Record<string, unknown>} */ (structuredClone(base))
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v)
    else if (v !== undefined) out[k] = v
  }
  return /** @type {T} */ (out)
}

const BIG = 1e6 // 没有天然上限的数值：只防手滑填出离谱值，不当真限制
/** @param {unknown} v @param {number} d @param {number} lo @param {number} hi */
const num = (v, d, lo, hi) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d
}
/** @param {unknown} v @param {boolean} d */
const bool = (v, d) => (typeof v === 'boolean' ? v : d)
/** @param {unknown} v */
const qq = (v) => String(v ?? '').replace(/\D/g, '')
/** @param {unknown} v */
const qqList = (v) => [...new Set((Array.isArray(v) ? v : String(v || '').split(/[\s,，;；]+/)).map(qq).filter(Boolean))]
/** @param {unknown} v @param {string} d */
const hhmm = (v, d) => (/^([01]?\d|2[0-3]):[0-5]\d$/.test(String(v)) ? String(v) : d)
// 严格校验 'YYYY-MM-DD'（面板手填/配置文件手改都可能乱），非法日期当没填。
/** @param {unknown} v */
const dateKey = (v) => {
  const s = String(v ?? '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return ''
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? s : ''
}

// 上报开关：总开关 + 按工作区的覆盖。覆盖项只认布尔值，别的一律当「没写」，跟随总开关。
/** @param {unknown} v @param {unknown} legacyNotify */
function normalizeNotice(v, legacyNotify) {
  const o = isObj(v) ? v : {}
  /** @type {Record<string, { approval?: boolean, question?: boolean }>} */
  const workspaces = {}
  const out = { enabled: bool(o.enabled, true), approval: typeof o.approval === 'boolean' ? o.approval : legacyNotify !== false, question: bool(o.question, true), workspaces }
  for (const [key, val] of Object.entries(isObj(o.workspaces) ? o.workspaces : {})) {
    const path = String(key || '').trim()
    if (!path) continue
    const w = isObj(val) ? val : {}
    /** @type {{ approval?: boolean, question?: boolean }} */
    const item = {}
    if (typeof w.approval === 'boolean') item.approval = w.approval
    if (typeof w.question === 'boolean') item.question = w.question
    out.workspaces[path] = item
  }
  return out
}

/**
 * 归一化 QQ / Telegram 平台接入与老 SnowLuma 镜像字段。
 * @param {Record<string, unknown>} c
 * @param {Record<string, unknown>} raw
 */
function normalizePlatformsAndAllow(c, raw) {
  const allow = /** @type {Record<string, unknown>} */ (c.allow)
  const rawPlatforms = isObj(raw?.platforms) ? raw.platforms : null
  const platforms = /** @type {Record<string, unknown>} */ (c.platforms)
  const qqAccount = isObj(platforms.qq) ? platforms.qq : {}
  // 在平台专用设置页出现之前，顶层账号/白名单是权威来源，平台字段只做镜像。
  qqAccount.botQQ = qq(c.botQQ)
  qqAccount.ownerQQ = qq(c.ownerQQ)
  qqAccount.allow = { private: qqList(allow.private), groups: qqList(allow.groups) }
  c.platforms = { ...(isObj(c.platforms) ? c.platforms : {}), qq: qqAccount }
  const platformsMap = /** @type {Record<string, unknown>} */ (c.platforms)
  // 平台工作区目录只接受绝对路径；否则会被 workspaceDirOf 优先捡起来当根目录。
  for (const p of Object.values(platformsMap)) {
    if (!isObj(p)) continue
    const w = String(p.workspaceDir || '').trim()
    p.workspaceDir = w.startsWith('/') ? w : ''
  }
  c.botQQ = qqAccount.botQQ
  c.ownerQQ = qqAccount.ownerQQ
  c.allow = qqAccount.allow
  const tg = isObj(platformsMap.telegram) ? platformsMap.telegram : {}
  /** @param {unknown} v */
  const idList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[\s,，;；]+/)).map((x) => String(x).trim()).filter(Boolean)
  /** @param {string} key @param {string} label @param {Record<string, unknown>} fields */
  const normPlatform = (key, label, fields) => {
    const rawPlat = isObj(platformsMap[key]) ? platformsMap[key] : {}
    const rawInputPlat = rawPlatforms && isObj(rawPlatforms[key]) ? rawPlatforms[key] : null
    const rawAllow = isObj(rawPlat.allow) ? rawPlat.allow : {}
    const owner = String((rawInputPlat && rawInputPlat.ownerId !== undefined ? rawInputPlat.ownerId : (rawPlat.ownerId || rawPlat.ownerQQ)) ?? '').trim()
    return {
      ...rawPlat,
      ...fields,
      label,
      enabled: bool(rawPlat.enabled, false),
      ownerId: owner,
      ownerQQ: owner,
      allow: { private: idList(rawAllow.private), groups: idList(rawAllow.groups) },
    }
  }
  platformsMap.telegram = normPlatform('telegram', 'Telegram', {
    token: String(tg.token || '').trim(),
    apiBase: String(tg.apiBase || 'https://api.telegram.org').trim().replace(/\/+$/, ''),
  })
  const fs = isObj(platformsMap.feishu) ? platformsMap.feishu : {}
  platformsMap.feishu = normPlatform('feishu', '飞书 / Lark', {
    mode: String(fs.mode || 'ws').trim().toLowerCase() === 'webhook' ? 'webhook' : 'ws',
    domain: String(fs.domain || 'feishu').trim().toLowerCase() === 'lark' ? 'lark' : 'feishu',
    appId: String(fs.appId || '').trim(),
    appSecret: String(fs.appSecret || '').trim(),
    encryptKey: String(fs.encryptKey || '').trim(),
    verificationToken: String(fs.verificationToken || '').trim(),
  })
  const qb = isObj(platformsMap.qqbot) ? platformsMap.qqbot : {}
  platformsMap.qqbot = normPlatform('qqbot', 'QQ 官方 Bot', {
    mode: String(qb.mode || 'ws').trim().toLowerCase() === 'webhook' ? 'webhook' : 'ws',
    sandbox: bool(qb.sandbox, false),
    appId: String(qb.appId || '').trim(),
    clientSecret: String(qb.clientSecret || '').trim(),
  })
  const dt = isObj(platformsMap.dingtalk) ? platformsMap.dingtalk : {}
  platformsMap.dingtalk = normPlatform('dingtalk', '钉钉', {
    mode: String(dt.mode || 'stream').trim().toLowerCase() === 'webhook' ? 'webhook' : 'stream',
    clientId: String(dt.clientId || '').trim(),
    clientSecret: String(dt.clientSecret || '').trim(),
    robotCode: String(dt.robotCode || '').trim(),
  })
  const wc = isObj(platformsMap.wecom) ? platformsMap.wecom : {}
  platformsMap.wecom = normPlatform('wecom', '企业微信', {
    mode: String(wc.mode || 'webhook').trim().toLowerCase() === 'ws' ? 'ws' : 'webhook',
    corpId: String(wc.corpId || '').trim(),
    agentId: String(wc.agentId || '').trim(),
    secret: String(wc.secret || '').trim(),
    token: String(wc.token || '').trim(),
    encodingAesKey: String(wc.encodingAesKey || '').trim(),
    wsUrl: String(wc.wsUrl || '').trim(),
  })
  const wx = isObj(platformsMap['wechat-clawbot']) ? platformsMap['wechat-clawbot'] : {}
  platformsMap['wechat-clawbot'] = normPlatform('wechat-clawbot', '微信 ClawBot', {
    apiBase: String(wx.apiBase || 'https://ilinkai.weixin.qq.com').trim().replace(/\/+$/, ''),
    botType: String(wx.botType || '3').trim() || '3',
    botToken: String(wx.botToken || '').trim(),
  })
  const br = isObj(platformsMap.bridge) ? platformsMap.bridge : {}
  platformsMap.bridge = normPlatform('bridge', '通用 Bridge', {
    mode: String(br.mode || 'ws').trim().toLowerCase() === 'webhook' ? 'webhook' : 'ws',
    wsUrl: String(br.wsUrl || '').trim(),
    httpPostUrl: String(br.httpPostUrl || '').trim(),
    accessToken: String(br.accessToken || '').trim(),
    webhookSecret: String(br.webhookSecret || '').trim(),
  })
  const rawDrawAllow = isObj(c.drawAllow) ? c.drawAllow : {}
  const drawablePrivate = new Set(qqList(rawDrawAllow.private))
  const drawableGroups = new Set(qqList(rawDrawAllow.groups))
  const qqAllowObj = /** @type {{ private: string[], groups: string[] }} */ (c.allow)
  const drawAllow = {
    private: qqAllowObj.private.filter((id) => id !== c.ownerQQ && id !== c.botQQ && drawablePrivate.has(id)),
    groups: qqAllowObj.groups.filter((id) => drawableGroups.has(id)),
  }
  c.drawAllow = drawAllow
  qqAccount.drawAllow = { private: [...drawAllow.private], groups: [...drawAllow.groups] }
  platformsMap.qq = qqAccount

  // 老配置里插件自己管 SnowLuma 用的设置（只有原版的 Windows 才有），这里用不到
  const snow = /** @type {Record<string, unknown>} */ (c.snowluma)
  for (const k of ['dir', 'autoStart', 'webuiPort', 'webuiPassword', 'passwordAuto', 'autoAttach']) delete snow[k]
  // 平台配置：新代码读 platforms.qq，旧代码仍读 snowluma；两边保持同步。
  const rawQq = rawPlatforms && isObj(rawPlatforms.qq) ? rawPlatforms.qq : {}
  /** @param {string} k */
  const pick = (k) => String(rawQq[k] !== undefined ? rawQq[k] : (qqAccount[k] || snow[k] || '')).trim()
  platformsMap.qq = {
    ...qqAccount,
    label: String(qqAccount.label || 'QQ'),
    enabled: bool(qqAccount.enabled, true),
    httpUrl: pick('httpUrl'),
    wsUrl: pick('wsUrl'),
    httpToken: pick('httpToken'),
    wsToken: pick('wsToken'),
  }
  const syncedQq = /** @type {Record<string, unknown>} */ (platformsMap.qq)
  c.snowluma = { ...snow, httpUrl: syncedQq.httpUrl, wsUrl: syncedQq.wsUrl, httpToken: syncedQq.httpToken, wsToken: syncedQq.wsToken }
}

/**
 * 将原始配置对象归一化为完整的运行时配置结构。
 * @param {unknown} rawInput
 * @returns {Record<string, unknown>}
 */
export function normalize(rawInput) {
  const raw = isObj(rawInput) ? rawInput : {}
  /** @typedef {Omit<typeof DEFAULTS, 'browser' | 'cost' | 'files' | 'profilePerms' | 'security' | 'alerts' | 'update'> & { adultChat?: unknown, gateway: string, browser: { useDshSidebar?: boolean }, cost: { offPeak: boolean, offPeakHolidays: string[] }, files: { enabled: boolean, maxMB: number, imageByPath: boolean, relay: boolean, relayHost: string, dirs: string[] }, profilePerms: Record<string, unknown>, security: { dangerConfirm: boolean, ssrfMode: string, panelRemoteAccess: boolean, trustedProxy: string, publicHostname: string }, alerts?: Record<string, unknown>, update?: { mirror?: unknown } } & Record<string, unknown>} ConfigDraft */
  const c = /** @type {ConfigDraft} */ (/** @type {unknown} */ (deepMerge(DEFAULTS, raw)))
  // 手改/旧备份可能把整段写成字符串；先把对象段恢复成默认对象，否则后面一赋值就崩在启动阶段。
  for (const [k, v] of Object.entries(DEFAULTS)) if (isObj(v) && !isObj(c[k])) c[k] = structuredClone(v)
  c.enabled = bool(c.enabled, false)
  c.dryRun = bool(c.dryRun, true)
  c.debug = bool(c.debug, false)
  // 调试比试运行更严：它本身就包含「不真发」，所以内部一律当成 dryRun（下面所有 dryRun 判断都自动生效）。
  if (c.debug) c.dryRun = true
  c.botQQ = qq(c.botQQ)
  c.ownerQQ = qq(c.ownerQQ)
  delete c.communityMigrated
  delete c.approvalNotify
  c.freedom = bool(c.freedom, true)
  c.notice = normalizeNotice(isObj(raw?.notice) ? raw.notice : null, raw?.approvalNotify)
  c.approvalViaQQ = bool(c.approvalViaQQ, true)
  c.qqApi.enabled = bool(c.qqApi.enabled, true)
  c.gateway = 'onebot'
  c.workspaceDir = String(c.workspaceDir || '').trim()
  if (c.workspaceDir && !String(c.workspaceDir).startsWith('/')) c.workspaceDir = ''
  c.model.vision = c.model.vision === 'on' || c.model.vision === 'off' ? c.model.vision : 'auto'
  const vm = isObj(c.model.visionModel) ? /** @type {Record<string, unknown>} */ (c.model.visionModel) : {}
  const vp = typeof vm.provider === 'string' ? vm.provider.trim() : ''
  const vmod = typeof vm.model === 'string' ? vm.model.trim() : ''
  c.model.visionModel = vp && vmod ? { provider: vp, model: vmod } : { provider: '', model: '' }
  c.model.visionReasoningEffort = ['low', 'high', 'max'].includes(String(c.model.visionReasoningEffort)) ? c.model.visionReasoningEffort : 'low'
  c.setupDone = bool(c.setupDone, false)
  c.ownerName = String(c.ownerName || '').trim() || '管理员'
  // 旧默认称呼迁移：老配置里的旧默认值统一改成“管理员”；自定义称呼保持原样。
  if (c.ownerName === '\u4e3b\u4eba') c.ownerName = '管理员'
  c.ownerLevel = LEVELS.includes(String(c.ownerLevel)) ? c.ownerLevel : 'full'
  c.longTasks = bool(c.longTasks, true)
  c.subagentBackground = bool(c.subagentBackground, false)
  c.chatModels = normalizeChatModels(/** @type {Parameters<typeof normalizeChatModels>[0]} */ (c.chatModels))
  const curPerms = isObj(c.profilePerms) ? c.profilePerms : {}
  c.profilePerms = Object.fromEntries(PROFILE_PERM_KEYS.map((k) => [k, PROFILE_PERM_LEVELS.includes(String(curPerms[k])) ? curPerms[k] : profilePermDefault(k)]))

  normalizePlatformsAndAllow(c, raw)
  delete c.adultChat

  if (!isObj(c.files)) c.files = /** @type {ConfigDraft['files']} */ ({})
  if (!isObj(c.security)) c.security = /** @type {ConfigDraft['security']} */ ({})
  c.security.dangerConfirm = bool(c.security.dangerConfirm, false)
  c.security.ssrfMode = c.security.ssrfMode === 'loose' ? 'loose' : 'strict'
  c.security.panelRemoteAccess = bool(c.security.panelRemoteAccess, false)
  c.security.trustedProxy = String(c.security.trustedProxy || '').trim()
  c.security.publicHostname = String(c.security.publicHostname || '').trim().toLowerCase()
  if (!isObj(c.browser)) c.browser = {}
  c.browser.useDshSidebar = bool(c.browser.useDshSidebar, false)
  if (!isObj(c.cost)) c.cost = /** @type {ConfigDraft['cost']} */ ({})
  c.cost.offPeak = bool(c.cost.offPeak, false)
  const rawHolidays = Array.isArray(c.cost.offPeakHolidays) ? c.cost.offPeakHolidays : String(c.cost.offPeakHolidays || '').split(/[\n,，;；\s]+/)
  c.cost.offPeakHolidays = [...new Set(rawHolidays.map(dateKey).filter(Boolean))].sort().slice(0, 60)
  c.files.enabled = bool(c.files.enabled, true)
  c.files.maxMB = num(c.files.maxMB, 50, 1, BIG)
  c.files.imageByPath = bool(c.files.imageByPath, DEFAULTS.files.imageByPath)
  c.files.relay = bool(c.files.relay, true)
  c.files.relayHost = /^[A-Za-z0-9.-]{1,253}$/.test(String(c.files.relayHost || '').trim()) ? String(c.files.relayHost).trim() : 'host.docker.internal'
  c.files.dirs = (Array.isArray(c.files.dirs) ? c.files.dirs : String(c.files.dirs || '').split(/[\n,，;；]+/)).map((s) => String(s).trim()).filter((s) => s.startsWith('/')).slice(0, 20)

  const prim = { BIG, isObj, num, bool, qqList, hhmm, defaults: DEFAULTS }
  if (!isObj(c.alerts)) c.alerts = {}
  const alertsObj = /** @type {Record<string, unknown>} */ (c.alerts)
  const rawDisc = isObj(alertsObj.disconnect) ? alertsObj.disconnect : {}
  const rawHook = String(rawDisc.webhookUrl || '').trim()
  alertsObj.disconnect = {
    enabled: bool(rawDisc.enabled, false),
    debounceSec: num(rawDisc.debounceSec, 30, 0, 3600),
    cooldownMin: num(rawDisc.cooldownMin, 30, 0, 1440),
    telegramChatId: String(rawDisc.telegramChatId || '').trim(),
    qqbotTarget: String(rawDisc.qqbotTarget || '').trim(),
    webhookUrl: /^https:\/\//i.test(rawHook) ? rawHook : '',
    webhookSecret: String(rawDisc.webhookSecret || '').trim(),
  }
  const rawUpdate = isObj(c.update) ? /** @type {Record<string, unknown>} */ (c.update) : {}
  c.update = { mirror: normalizeMirrorConfig(rawUpdate.mirror) }
  normalizeChatAndSystemConfig(c, raw, prim)
  normalizeMediaConfig(c, raw, prim)
  return c
}
