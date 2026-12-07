// 平台适配器注册表：借鉴 AstrBot 的 PlatformAdapter / PlatformManager 分层。
// 平台只负责：创建连接、把原始事件转成统一消息、把统一消息发回平台。
import { createQqAdapter } from './qq/adapter.js'
import { createTelegramAdapter } from './telegram/index.js'
import { createFeishuAdapter } from './feishu/index.js'
import { createQqBotAdapter } from './qqbot/index.js'
import { createDingTalkAdapter } from './dingtalk/index.js'
import { createWeComAdapter } from './wecom/index.js'
import { createWeChatClawBotAdapter } from './wechat-clawbot/index.js'
import { createBridgeAdapter } from './bridge/index.js'

/**
 * @typedef {import('./index.js').Channel} Channel
 * @typedef {{
 *   getConfig: () => import('../../types/aurabot-core.d.ts').ConfigObject,
 *   log: import('../../types/aurabot-core.d.ts').LoggerFactory,
 *   canReplayDelivery?: (...a: unknown[]) => boolean,
 *   dataDir?: (platform: string, ...parts: string[]) => string,
 *   qrFor?: (platform: string) => {
 *     create: (input: Record<string, unknown>) => Record<string, unknown> | null,
 *     poll: (id: string) => Promise<Record<string, unknown> | null>,
 *     cancel: (id: string) => Record<string, unknown> | null,
 *     dispose?: () => void,
 *   } | undefined,
 *   getFfmpegPath?: () => string,
 *   registerWebhook?: (platform: string, handler: (req: {
 *     method: string,
 *     headers: Record<string, string | string[] | undefined>,
 *     query: Record<string, string>,
 *     rawBody: Buffer,
 *     bodyText: string,
 *   }) => Promise<{ status: number, contentType?: string, body: unknown }>) => (() => void),
 * }} PlatformCtx
 * @typedef {{
 *   id: string,
 *   label?: string,
 *   description?: string,
 *   authType?: 'onebot-ws' | 'bot-token' | 'qr' | 'webhook' | 'oauth' | 'bridge' | string,
 *   configPath?: string,
 *   configSection?: string,
 *   navTarget?: string,
 *   docsHint?: string,
 *   defaultL2Caps?: Record<string, boolean>,
 *   qrRoutes?: { startPath: string, pollPath: string, cancelPath?: string, logoutPath?: string },
 *   create: (ctx: PlatformCtx) => Channel,
 * }} PlatformAdapterDef
 */

/** @type {PlatformAdapterDef[]} */
const adapters = [
  {
    id: 'qq',
    label: 'QQ',
    description: '通过 OneBot v11 正向 WebSocket / HTTP 连接 QQ 网关（SnowLuma、NapCat、LLOneBot 等），支持丰富 QQ 交互与空间能力。',
    authType: 'onebot-ws',
    configPath: 'platforms.qq',
    navTarget: 'connect',
    docsHint: '在「QQ 会话 → 连接」填写 WebSocket / HTTP 地址与访问令牌',
    defaultL2Caps: { quote: true, audioNative: true, markdown: false, qrLogin: false, threads: false },
    create: ({ getConfig, log, canReplayDelivery }) => /** @type {Channel} */ (/** @type {unknown} */ (createQqAdapter({
      getConfig, log: log.child('onebot'), canReplayDelivery,
    }))),
  },
  {
    id: 'telegram',
    label: 'Telegram',
    description: '长轮询 Bot API，无需公网端口；支持私聊与群聊文本、引用回复与图片收发。',
    authType: 'bot-token',
    configPath: 'platforms.telegram',
    configSection: 'telegram',
    docsHint: '在 @BotFather 创建 Bot 后填写 Token 与白名单 ID',
    defaultL2Caps: { quote: true, markdown: true, threads: true, qrLogin: false, audioNative: false },
    create: ({ getConfig, log }) => /** @type {Channel} */ (/** @type {unknown} */ (createTelegramAdapter({ getConfig, log: log.child('telegram') }))),
  },
  {
    id: 'feishu',
    label: '飞书 / Lark',
    description: '优先使用飞书官方 WebSocket 长连接事件订阅（免公网 IP），支持私聊/群聊、引用回复、图片与文件收发。',
    authType: 'oauth',
    configPath: 'platforms.feishu',
    configSection: 'feishu',
    docsHint: '在飞书开放平台创建企业自建应用，开启机器人并选择「使用长连接接收事件」',
    defaultL2Caps: { quote: true, markdown: true, threads: true, files: true, qrLogin: false, audioNative: false },
    create: ({ getConfig, log, registerWebhook }) => /** @type {Channel} */ (/** @type {unknown} */ (createFeishuAdapter({
      getConfig, log: log.child('feishu'), registerWebhook,
    }))),
  },
  {
    id: 'qqbot',
    label: 'QQ 官方 Bot',
    description: '接入腾讯开放平台 QQ 官方机器人，优先采用 WebSocket Gateway 长连接（或可选 Ed25519 Webhook）。',
    authType: 'oauth',
    configPath: 'platforms.qqbot',
    configSection: 'qqbot',
    docsHint: '在 QQ 开放平台获取 AppID 与 ClientSecret，开启单聊/群 @ 机器人消息能力',
    defaultL2Caps: { quote: true, markdown: true, threads: true, files: true, qrLogin: false, audioNative: false },
    create: ({ getConfig, log, registerWebhook }) => /** @type {Channel} */ (/** @type {unknown} */ (createQqBotAdapter({
      getConfig, log: log.child('qqbot'), registerWebhook,
    }))),
  },
  {
    id: 'dingtalk',
    label: '钉钉',
    description: '接入钉钉企业内部机器人，优先采用官方 Stream Mode 长连接（或可选加签 Webhook），支持私聊与群 @ 对话。',
    authType: 'oauth',
    configPath: 'platforms.dingtalk',
    configSection: 'dingtalk',
    docsHint: '在钉钉开放平台创建应用机器人并开启 Stream 模式（或配置 Webhook 加签）',
    defaultL2Caps: { quote: false, markdown: true, threads: false, files: false, qrLogin: false, audioNative: false },
    create: ({ getConfig, log, registerWebhook }) => /** @type {Channel} */ (/** @type {unknown} */ (createDingTalkAdapter({
      getConfig, log: log.child('dingtalk'), registerWebhook,
    }))),
  },
  {
    id: 'wecom',
    label: '企业微信',
    description: '接入企业微信自建应用，支持 AES-256-CBC 加密 Webhook（含 GET echostr 核验）与可选 WS 中继，支持图片和文件。',
    authType: 'webhook',
    configPath: 'platforms.wecom',
    configSection: 'wecom',
    docsHint: '在企业微信管理后台创建应用并配置接收消息服务器（Token + EncodingAESKey）',
    defaultL2Caps: { quote: false, markdown: true, threads: false, files: true, qrLogin: false, audioNative: false },
    create: ({ getConfig, log, registerWebhook }) => /** @type {Channel} */ (/** @type {unknown} */ (createWeComAdapter({
      getConfig, log: log.child('wecom'), registerWebhook,
    }))),
  },
  {
    id: 'wechat-clawbot',
    label: '微信 ClawBot',
    description: '接入微信 ClawBot / iLink 个人微信号通道：支持扫码登录（0o600 凭据隔离）、长轮询收发与语音优雅降级。',
    authType: 'qr',
    configPath: 'platforms.wechat-clawbot',
    configSection: 'wechat-clawbot',
    docsHint: '生成二维码并在微信客户端确认授权，无需公网服务器',
    defaultL2Caps: { quote: true, markdown: false, threads: false, files: true, qrLogin: true, audioNative: false },
    qrRoutes: {
      startPath: '/platforms/wechat-clawbot/qr/start',
      pollPath: '/platforms/wechat-clawbot/qr/poll',
      cancelPath: '/platforms/wechat-clawbot/qr/cancel',
      logoutPath: '/platforms/wechat-clawbot/qr/logout',
    },
    create: ({ getConfig, log, dataDir, qrFor, getFfmpegPath }) => /** @type {Channel} */ (/** @type {unknown} */ (createWeChatClawBotAdapter({
      getConfig, log: log.child('wechat-clawbot'), dataDir, qrFor, getFfmpegPath,
    }))),
  },
  {
    id: 'bridge',
    label: '通用 Bridge',
    description: '通过标准 JSON 协议接入任意外部消息网关（支持出站 WebSocket 客户端或 HMAC 签名 Webhook 双向模式）。',
    authType: 'bridge',
    configPath: 'platforms.bridge',
    configSection: 'bridge',
    docsHint: '适合连接自定义脚本网关或第三方协议桥，支持引用回复、图文与文件',
    defaultL2Caps: { quote: true, markdown: true, threads: true, files: true, qrLogin: false, audioNative: false },
    create: ({ getConfig, log, registerWebhook }) => /** @type {Channel} */ (/** @type {unknown} */ (createBridgeAdapter({
      getConfig, log: log.child('bridge'), registerWebhook,
    }))),
  },
]

/** 提取不含运行时构造函数的平台元信息，供能力矩阵与前端工作台数据驱动渲染。 @param {PlatformAdapterDef} adapter */
function serializeMeta(adapter) {
  return {
    id: adapter.id,
    label: adapter.label || adapter.id,
    description: adapter.description || '',
    authType: adapter.authType || 'custom',
    configPath: adapter.configPath || `platforms.${adapter.id}`,
    configSection: adapter.configSection || '',
    navTarget: adapter.navTarget || '',
    docsHint: adapter.docsHint || '',
    defaultL2Caps: adapter.defaultL2Caps ? { ...adapter.defaultL2Caps } : {},
    qrRoutes: adapter.qrRoutes ? { ...adapter.qrRoutes } : null,
  }
}

/** @param {string} id */
export function getPlatformMeta(id) {
  const hit = adapters.find((a) => a.id === String(id || '').trim())
  return hit ? serializeMeta(hit) : null
}

export function getPlatformCatalog() {
  return adapters.map(serializeMeta)
}

/** AstrBot 风格的注册入口：后续平台或扩展模块可以注册自己的适配器与元信息。 @param {PlatformAdapterDef} adapter */
export function registerPlatformAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') throw new Error('平台适配器必须是对象')
  const id = String(adapter.id || '').trim()
  if (!/^[a-z][a-z0-9_-]{1,31}$/u.test(id)) throw new Error(`平台适配器 id 不合法：${id}`)
  if (typeof adapter.create !== 'function') throw new Error(`平台适配器 ${id} 缺少 create()`)
  if (adapters.some((a) => a.id === id)) throw new Error(`平台适配器已经注册：${id}`)
  adapters.push({ ...adapter, id })
  return adapter
}

export function listPlatformAdapters() {
  return adapters.map(serializeMeta)
}

/**
 * 按注册表创建所有平台连接。
 * ctx.log 需要是带 child() 的 logger；新增平台只改注册表或调用 registerPlatformAdapter。
 * @param {PlatformCtx} ctx
 */
export function createPlatformChannels(ctx) {
  return adapters.map((adapter) => {
    try {
      return adapter.create(ctx)
    } catch (error) {
      ctx.log.child('channels')?.warn?.(`创建平台 ${adapter.id} 失败：`, error instanceof Error ? error.message : String(error))
      return null
    }
  }).filter((ch) => ch !== null)
}
