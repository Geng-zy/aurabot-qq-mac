import type { AurabotConfig, ChannelMeta, ChannelStatus, PanelState, PlatformEntryConfig } from '../types'
import { clone } from './format'

export interface PlatformCatalogItem extends ChannelMeta {
  search: string
  badge: string
  capPreview: string[]
}

export const AUTH_LABELS: Record<string, string> = {
  'onebot-ws': 'OneBot 网关',
  'bot-token': 'Bot Token',
  qr: '扫码登录',
  webhook: 'Webhook 回调',
  oauth: 'OAuth 长连接',
  bridge: '标准 Bridge',
}

export const STATE_LABELS: Record<string, string> = {
  connected: '已连接',
  connecting: '连接中',
  stopped: '未启动',
  paused: '已暂停',
  disconnected: '已断开',
  error: '异常',
}

/** 8 个官方内置平台目录：供按需「+ 添加平台」与动态侧边栏导航共享。 */
export const PLATFORM_CATALOG: PlatformCatalogItem[] = [
  {
    id: 'qq',
    label: 'QQ',
    authType: 'onebot-ws',
    badge: 'OneBot v11 · 空间日记',
    configPath: 'platforms.qq',
    configSection: 'qq',
    navTarget: 'platform:qq',
    description: '通过 OneBot v11 正向 WebSocket / HTTP 连接 QQ 网关（SnowLuma、NapCat、LLOneBot），集成空间日记与互动。',
    docsHint: '填写网关 WS/HTTP 地址与令牌，并在「QQ 空间」分栏管理日记与空间互动。',
    capPreview: ['文字与引用', '表情包/小黄脸', '语音条/戳一戳', '群管与 QQ 空间'],
    search: 'QQ SnowLuma NapCat LLOneBot OneBot 网关 QQ空间 说说 日记',
  },
  {
    id: 'telegram',
    label: 'Telegram',
    authType: 'bot-token',
    badge: '长轮询 Bot API',
    configPath: 'platforms.telegram',
    configSection: 'telegram',
    description: '长轮询 Bot API，免公网端口；支持私聊与群组文本、话题线程、引用回复及图片收发。',
    docsHint: '在 @BotFather 创建 Bot 后填写 Token 与白名单 ID。',
    capPreview: ['私聊与群组', 'Markdown 与引用', '话题线程', '图片收发'],
    search: 'Telegram TG 电报 BotFather Token 长轮询',
  },
  {
    id: 'feishu',
    label: '飞书 / Lark',
    authType: 'oauth',
    badge: 'PBBP2 长连接 / Webhook',
    configPath: 'platforms.feishu',
    configSection: 'feishu',
    description: '优先使用飞书官方 WebSocket 长连接事件订阅（免公网 IP），支持私聊/群聊、引用回复、图片与文件收发。',
    docsHint: '在飞书开放平台创建企业自建应用，开启机器人并选择长连接或加密 Webhook。',
    capPreview: ['PBBP2 长连接', '引用与 Markdown', '图片/文件', '加密 Webhook'],
    search: '飞书 Lark Feishu PBBP2 AppID 长连接 字节 办公',
  },
  {
    id: 'qqbot',
    label: 'QQ 官方 Bot',
    authType: 'oauth',
    badge: 'Gateway / Ed25519',
    configPath: 'platforms.qqbot',
    configSection: 'qqbot',
    description: '接入腾讯开放平台 QQ 官方机器人，支持 WebSocket Gateway 长连接与 Ed25519 签名 Webhook，支持沙箱测试。',
    docsHint: '在 QQ 开放平台获取 AppID 与 ClientSecret，开启单聊/群 @ 机器人消息能力。',
    capPreview: ['C2C 与群 @', 'Markdown 排版', '文件/图文', 'Ed25519 验签'],
    search: 'QQ 官方 Bot 腾讯开放平台 AppID Ed25519 Gateway',
  },
  {
    id: 'dingtalk',
    label: '钉钉',
    authType: 'oauth',
    badge: 'Stream / Webhook',
    configPath: 'platforms.dingtalk',
    configSection: 'dingtalk',
    description: '接入钉钉企业内部机器人，优先采用官方 Stream Mode 长连接（免公网 IP）与 sessionWebhook 快速回复。',
    docsHint: '在钉钉开放平台创建应用机器人并开启 Stream 模式，填写 Client ID 与 Client Secret。',
    capPreview: ['Stream 长连接', 'sessionWebhook', 'Markdown 排版', '加签 Webhook'],
    search: '钉钉 DingTalk Stream ClientID 阿里 企业内部机器人',
  },
  {
    id: 'wecom',
    label: '企业微信',
    authType: 'webhook',
    badge: 'AES Webhook / WS',
    configPath: 'platforms.wecom',
    configSection: 'wecom',
    description: '接入企业微信自建应用，支持 AES-256-CBC 加密 Webhook（含 GET echostr 核验）与可选 WebSocket 中继。',
    docsHint: '在企业微信管理后台创建应用并配置接收消息服务器（Token + EncodingAESKey）。',
    capPreview: ['AES-256-CBC 加密', 'echostr 校验', '图片与文件', '可选 WS 中继'],
    search: '企业微信 WeCom CorpID AgentID EncodingAESKey Webhook 微信企业',
  },
  {
    id: 'wechat-clawbot',
    label: '微信 ClawBot',
    authType: 'qr',
    badge: '扫码登录 · iLink',
    configPath: 'platforms.wechat-clawbot',
    configSection: 'wechat-clawbot',
    description: '接入微信 ClawBot / iLink 个人微信号通道，支持面板直接扫码登录、0o600 本机凭据隔离与语音降级转码。',
    docsHint: '点击下方生成二维码，用微信扫码授权即可，无需公网域名。',
    capPreview: ['二维码扫码授权', '引用回复', '图片与文件', '语音降级/转码'],
    qrRoutes: {
      startPath: '/platforms/wechat-clawbot/qr/start',
      pollPath: '/platforms/wechat-clawbot/qr/poll',
      cancelPath: '/platforms/wechat-clawbot/qr/cancel',
      logoutPath: '/platforms/wechat-clawbot/qr/logout',
    },
    search: '微信 WeChat ClawBot iLink 扫码 二维码 个人微信',
  },
  {
    id: 'bridge',
    label: '通用 Bridge',
    authType: 'bridge',
    badge: 'WS / HMAC-SHA256',
    configPath: 'platforms.bridge',
    configSection: 'bridge',
    description: '通过标准 JSON 协议接入任意外部消息网关（支持出站 WebSocket 客户端与 HMAC 防重放 Webhook + HTTP POST）。',
    docsHint: '适合接入自定义桥接服务或第三方协议网关，支持图文、引用、话题线程与文件。',
    capPreview: ['出站 WebSocket', 'HMAC-SHA256 防重放', '图文与文件', '话题线程'],
    search: 'Bridge 通用桥接 JSON Webhook WebSocket HMAC 自定义协议',
  },
]

const CATALOG_MAP = new Map<string, PlatformCatalogItem>(PLATFORM_CATALOG.map((p) => [p.id, p]))

export function resolvePlatformMeta(id: string, st?: Pick<PanelState, 'channels'> | null): PlatformCatalogItem {
  const base = CATALOG_MAP.get(id) || {
    id,
    label: id,
    authType: 'custom',
    badge: '自定义通道',
    configPath: `platforms.${id}`,
    configSection: id,
    description: '',
    capPreview: [],
    search: id,
  }
  const runtime = (st?.channels || []).find((c) => c.platform === id)
  return {
    ...base,
    ...runtime?.meta,
    label: runtime?.meta?.label || runtime?.label || base.label,
    badge: base.badge,
    capPreview: base.capPreview,
    search: base.search,
  }
}

function asMap(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function nonEmpty(v: unknown): boolean {
  return typeof v === 'string' && v.trim().length > 0
}

/** 检测某平台是否已在保存配置中填过有效凭据或网关地址。 */
export function hasPlatformCredentials(cfg: Partial<AurabotConfig> | null | undefined, id: string): boolean {
  if (!cfg) return false
  const platforms = asMap(cfg.platforms)
  const p = asMap(platforms[id])
  if (id === 'qq') {
    const snow = asMap(cfg.snowluma)
    return Boolean(
      nonEmpty(p.wsUrl) || nonEmpty(p.httpUrl) || nonEmpty(p.wsToken) || nonEmpty(p.httpToken)
      || p.wsTokenSet || p.httpTokenSet || nonEmpty(p.botQQ)
      || nonEmpty(snow.wsUrl) || nonEmpty(snow.httpUrl) || nonEmpty(snow.wsToken) || nonEmpty(snow.httpToken)
      || snow.wsTokenSet || snow.httpTokenSet || nonEmpty(cfg.botQQ),
    )
  }
  if (id === 'telegram') return Boolean(nonEmpty(p.token) || p.tokenSet)
  if (id === 'feishu') return Boolean(nonEmpty(p.appId) || nonEmpty(p.appSecret) || p.appSecretSet || p.encryptKeySet || p.verificationTokenSet)
  if (id === 'qqbot') return Boolean(nonEmpty(p.appId) || nonEmpty(p.clientSecret) || p.clientSecretSet)
  if (id === 'dingtalk') return Boolean(nonEmpty(p.clientId) || nonEmpty(p.clientSecret) || p.clientSecretSet)
  if (id === 'wecom') return Boolean(nonEmpty(p.corpId) || nonEmpty(p.wsUrl) || p.secretSet || p.tokenSet || p.encodingAesKeySet)
  if (id === 'wechat-clawbot') return Boolean(nonEmpty(p.botToken) || p.botTokenSet)
  if (id === 'bridge') return Boolean(nonEmpty(p.wsUrl) || nonEmpty(p.httpPostUrl) || p.accessTokenSet || p.webhookSecretSet)
  return false
}

/**
 * 判断平台是否已接入工作台（决定是否出现在「平台总览」与侧栏「平台」子菜单）。
 * 规则：已启用、已连接/就绪、或已保存凭据。
 */
export function isPlatformAdded(
  cfg: Partial<AurabotConfig> | null | undefined,
  st: Partial<Pick<PanelState, 'channels' | 'onebot'>> | null | undefined,
  id: string,
): boolean {
  const ch = (st?.channels || []).find((c) => c.platform === id)
  if (ch && (ch.state === 'connected' || ch.ready === true || Boolean(ch.login))) return true
  if (id === 'qq' && st?.onebot?.state === 'connected') return true
  const platforms = asMap(cfg?.platforms)
  const entry = asMap(platforms[id])
  if (entry.enabled === true) return true
  return hasPlatformCredentials(cfg, id)
}

export function addedPlatformItems(
  cfg: Partial<AurabotConfig> | null | undefined,
  st: Partial<Pick<PanelState, 'channels' | 'onebot'>> | null | undefined,
): PlatformCatalogItem[] {
  const fromCatalog = PLATFORM_CATALOG.filter((p) => isPlatformAdded(cfg, st, p.id))
  const extraIds = (st?.channels || [])
    .map((c) => c.platform)
    .filter((id) => !CATALOG_MAP.has(id) && isPlatformAdded(cfg, st, id))
  return [...fromCatalog, ...extraIds.map((id) => resolvePlatformMeta(id, st))]
}

export function unaddedPlatformItems(
  cfg: Partial<AurabotConfig> | null | undefined,
  st: Partial<Pick<PanelState, 'channels' | 'onebot'>> | null | undefined,
): PlatformCatalogItem[] {
  return PLATFORM_CATALOG.filter((p) => !isPlatformAdded(cfg, st, p.id))
}

const CLEARED_FIELDS: Record<string, Record<string, unknown>> = {
  qq: { enabled: false, wsUrl: '', httpUrl: '', wsToken: '', httpToken: '', botQQ: '', wsTokenSet: false, httpTokenSet: false },
  telegram: { enabled: false, token: '', tokenSet: false, ownerQQ: '', allow: { private: [], groups: [] } },
  feishu: { enabled: false, appId: '', appSecret: '', appSecretSet: false, encryptKey: '', encryptKeySet: false, verificationToken: '', verificationTokenSet: false, ownerQQ: '', allow: { private: [], groups: [] } },
  qqbot: { enabled: false, appId: '', clientSecret: '', clientSecretSet: false, ownerQQ: '', allow: { private: [], groups: [] } },
  dingtalk: { enabled: false, clientId: '', clientSecret: '', clientSecretSet: false, robotCode: '', ownerQQ: '', allow: { private: [], groups: [] } },
  wecom: { enabled: false, corpId: '', agentId: '', secret: '', secretSet: false, token: '', tokenSet: false, encodingAesKey: '', encodingAesKeySet: false, wsUrl: '', ownerQQ: '', allow: { private: [], groups: [] } },
  'wechat-clawbot': { enabled: false, botToken: '', botTokenSet: false, ownerQQ: '', allow: { private: [], groups: [] } },
  bridge: { enabled: false, wsUrl: '', httpPostUrl: '', accessToken: '', accessTokenSet: false, webhookSecret: '', webhookSecretSet: false, ownerQQ: '', allow: { private: [], groups: [] } },
}

const ADDED_DEFAULTS: Record<string, Record<string, unknown>> = {
  qq: { enabled: true },
  telegram: { enabled: true, apiBase: 'https://api.telegram.org' },
  feishu: { enabled: true, mode: 'ws', domain: 'feishu' },
  qqbot: { enabled: true, mode: 'ws', sandbox: false },
  dingtalk: { enabled: true, mode: 'stream' },
  wecom: { enabled: true, mode: 'webhook' },
  'wechat-clawbot': { enabled: true, apiBase: 'https://ilinkai.weixin.qq.com', botType: '3' },
  bridge: { enabled: true, mode: 'ws' },
}

export function buildAddedPlatformDraft(draft: AurabotConfig, id: string): AurabotConfig {
  const next = clone(draft)
  const platforms = next.platforms || ({} as AurabotConfig['platforms'])
  const cur = (platforms[id] || {}) as Record<string, unknown>
  platforms[id] = { ...ADDED_DEFAULTS[id], ...cur, enabled: true } as PlatformEntryConfig
  next.platforms = platforms
  return next
}

export function restorePlatformDraft(draft: AurabotConfig, savedCfg: Partial<AurabotConfig> | null | undefined, id: string): AurabotConfig {
  const next = clone(draft)
  const platforms = next.platforms || ({} as AurabotConfig['platforms'])
  const savedEntry = savedCfg?.platforms?.[id]
  if (savedEntry) platforms[id] = clone(savedEntry)
  else delete platforms[id]
  next.platforms = platforms
  return next
}

export function buildClearedPlatformDraft(draft: AurabotConfig, id: string): AurabotConfig {
  const next = clone(draft)
  const platforms = next.platforms || ({} as AurabotConfig['platforms'])
  const cur = (platforms[id] || {}) as Record<string, unknown>
  const cleared = CLEARED_FIELDS[id] || { enabled: false, allow: { private: [], groups: [] } }
  platforms[id] = { ...cur, ...clone(cleared) } as PlatformEntryConfig
  next.platforms = platforms
  if (id === 'qq') {
    next.botQQ = ''
    next.snowluma = { ...next.snowluma, wsUrl: '', httpUrl: '', wsToken: '', httpToken: '', wsTokenSet: false, httpTokenSet: false }
  }
  return next
}

export function webhookEndpointUrl(platformId: string): string {
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'http://127.0.0.1'
  return `${origin}/aurabot/api/webhook/${encodeURIComponent(platformId)}`
}

export function platformNavId(id: string): string {
  return `platform:${id}`
}

export function findChannelStatus(st: Pick<PanelState, 'channels'> | null | undefined, id: string): ChannelStatus | undefined {
  return (st?.channels || []).find((c) => c.platform === id)
}
