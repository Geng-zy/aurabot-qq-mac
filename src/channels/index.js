// 聊天平台的连接层：壳通过这里收发消息，不直接碰任何平台的接口。QQ 是第一个（./qq/），以后的飞书、企业微信照同一个接口写。
// 接口说明见 docs/DESIGN.md「聊天平台的连接层」。

import { PLATFORM_RE, parseChat, parsePerson } from './ids.js'

export * from './ids.js'

/**
 * 一个平台的连接。所有聊天 id 都带平台（qq:private:123），人是「平台:账号」，消息段统一用 OneBot v11 的段格式
 * （text / at / reply / image / record / file / face / mface / json …），平台不支持的段由连接自己换成文字或丢掉。
 * 下面带 ? 的方法按 caps 可以没有：壳和工具先看 caps，没有就不用这个功能（比如不戳一戳、不出现「发名片」工具）。
 *
 * @typedef {object} Channel
 * @property {string} platform           平台 id，写进聊天 id 的那一段（'qq'）
 * @property {string} label              给人看的名字（'QQ'）
 * @property {Record<string, boolean>} caps 能做什么，见 CAPS
 * @property {() => string} selfId       她在这个平台上的号
 * @property {() => boolean} ready        连上并核对过账号，可以收发
 * @property {() => string} state        connecting / connected / stopped …
 * @property {() => void} start
 * @property {() => void} stop
 * @property {() => void} restart
 * @property {() => Promise<Record<string, unknown>>} status  面板「连接」用：{ state, login, endpoint, problem }
 * @property {(fn: (e: ChannelEvent) => void) => () => void} on  订阅事件，返回取消订阅
 * @property {(chatId: string, segments: Record<string, unknown>[], opts?: Record<string, unknown>) => Promise<{messageId?: string, queued?: boolean}>} send
 * @property {(chatId: string, userId: string, opts?: Record<string, unknown>) => Promise<Record<string, unknown>|null>} [member]  群成员（昵称 card / nickname、role、title …）
 * @property {(chatId: string) => Promise<Record<string, unknown>[]>} [members]
 * @property {(userId: string) => Promise<Record<string, unknown>|null>} [user]
 * @property {(chatId: string) => Promise<{name: string}|null>} [group]
 * @property {(chatId: string, count: number) => Promise<Record<string, unknown>[]>} [history]   最近的消息（已经拆成通用形状）
 * @property {(chatId: string, messageId: string) => Promise<Record<string, unknown>|null>} [getMessage]
 * @property {(chatId: string, messageId: string, emoji: string) => Promise<void>} [react]
 * @property {(chatId: string, userId: string) => Promise<void>} [poke]
 * @property {(chatId: string) => Promise<void>} [typing]
 * @property {(messageId: string) => Promise<void>} [recall]
 * @property {{ status?: () => unknown }} [outbox]
 * @property {(action: string, params?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>} [call]  平台自己的接口（只给声明了需要这个平台的模块用）
 */

/**
 * 连接发出来的事件。message 里的 msg 是通用形状（见 qq/convert.js 的 parseMessageEvent）：
 *   { platform, kind, chatId, userId, groupId, nickname, text, mentioned, messageId, replyId, images, stickers, records, files, segments, raw … }
 * @typedef {{ type: 'message', msg: Record<string, unknown> } | { type: 'poke', poke: Record<string, unknown> } | { type: 'notice', notice: Record<string, unknown> } | { type: 'raw', event: Record<string, unknown> } | { type: 'state', state: string } | { type: 'delivered', chatId: string, message: Record<string, unknown>[], note?: string, messageId?: string, system?: boolean }} ChannelEvent
 */

/** 能力标记。连接里没写的一律当 false。 */
export const CAPS = {
  faces: '平台自带的小表情（文字里的 <face:名字>）',
  stickers: '发表情包',
  voice: '发语音条',
  files: '发文件、收文件',
  recall: '撤回',
  poke: '戳一戳',
  react: '给消息贴表情回应',
  typing: '「对方正在输入」',
  history: '拉聊天记录',
  forward: '合并转发',
  card: '发名片',
  friendRequests: '处理好友申请',
  groupRequests: '处理加群申请',
  profile: '改自己的昵称 / 签名 / 头像',
  groupAdmin: '群管（禁言、踢人、改名片……）',
}

export const REQUIRED_CHANNEL_METHODS = Object.freeze(['platform', 'start', 'stop', 'send', 'on', 'ready'])

/**
 * 能力位 → 必须实现的方法。caps 里写 true 却没有对应方法，等于对调用方撒谎：
 * 上层按 caps 判断「能做」再去调，就会在运行时炸。
 * 只列有明确方法名的能力；friendRequests / groupAdmin / profile / card 这些走平台自己的 call()，不在此列。
 */
/** @type {Record<string, readonly string[]>} */
export const CAP_METHODS = Object.freeze({
  voice: ['voiceWav', 'voiceText'],
  files: ['sendFile'],
  forward: ['forward'],
  history: ['history'],
  react: ['react'],
  poke: ['poke'],
  typing: ['typing'],
  recall: ['recall'],
  quote: ['quote'],
})
export const OPTIONAL_CHANNEL_METHODS = Object.freeze([
  'restart', 'status', 'selfId', 'state', 'member', 'members', 'user', 'group', 'history', 'getMessage',
  'react', 'poke', 'typing', 'recall', 'call', 'isDefiniteFailure', 'textSegments', 'meta', 'convert',
])

/**
 * 检查一个平台连接是否符合最小契约。平台适配器可以在自己的目录里做更强的检查；
 * 这里只保证壳不会把“少了 send/on”的实现注册进来，导致运行时才炸。
 * @param {Partial<Channel>} channel
 * @returns {Channel}
 */
export function validateChannel(channel) {
  if (!channel || typeof channel !== 'object') throw new Error('平台连接必须是一个对象')
  const rec = /** @type {Record<string, unknown>} */ (channel)
  for (const k of REQUIRED_CHANNEL_METHODS) {
    if (rec[k] === undefined || rec[k] === null) throw new Error(`连接少了 ${k}`)
    if (k !== 'platform' && typeof rec[k] !== 'function') throw new Error(`连接的 ${k} 必须是函数`)
  }
  if (!PLATFORM_RE.test(String(channel.platform))) throw new Error(`平台 id 不合法：${channel.platform}`)
  if (channel.caps !== undefined && (!channel.caps || typeof channel.caps !== 'object' || Array.isArray(channel.caps))) {
    throw new Error('连接的 caps 必须是对象')
  }
  for (const k of OPTIONAL_CHANNEL_METHODS) {
    if (rec[k] !== undefined && rec[k] !== null && typeof rec[k] !== 'function') throw new Error(`连接的 ${k} 必须是函数`)
  }
  // caps 是给调用方看的承诺：说了能做，就必须真有那个方法
  const caps = channel.caps || {}
  for (const [cap, methods] of Object.entries(CAP_METHODS)) {
    if (caps[cap] !== true) continue
    const missing = methods.filter((m) => typeof rec[m] !== 'function')
    if (missing.length) throw new Error(`caps.${cap} 说支持，但连接缺 ${missing.join('、')}`)
  }
  return /** @type {Channel} */ (channel)
}

/** 所有平台的连接。 */
export function createChannels() {
  /** @type {Map<string, Channel>} */
  const map = new Map()
  return {
    /** 加一个连接；同一个平台只能有一个。 @param {Partial<Channel>} channel */
    add(channel) {
      const ch = validateChannel(channel)
      if (map.has(ch.platform)) throw new Error(`已经有 ${ch.platform} 的连接了`)
      if (!ch.caps) ch.caps = {}
      map.set(ch.platform, ch)
      return ch
    },
    /** @param {string} [platform] */
    get: (platform) => map.get(String(platform || '')) || null,
    /** 这个聊天（或人）走哪个连接；旧写法算 QQ。 @param {string} ref */
    of(ref) {
      const p = parseChat(ref)?.platform || parsePerson(ref)?.platform
      return (p && map.get(p)) || null
    },
    list: () => [...map.values()],
    platforms: () => [...map.keys()],
    /** 这个聊天所在的平台能不能做某件事。 @param {string} ref @param {string} cap */
    can(ref, cap) {
      const ch = this.of(ref)
      return Boolean(ch && ch.caps && ch.caps[cap])
    },
    /** 启动所有已注册连接；单个平台失败不阻止其他平台。 */
    startAll() {
      for (const ch of map.values()) {
        try { Promise.resolve(ch.start()).catch(() => { /* 由适配器自己的 status 报告 */ }) } catch { /* 同步抛错同样不阻断其他平台 */ }
      }
    },
    /** 订阅所有连接的事件。 @param {(e: ChannelEvent & { platform: string }) => void} fn */
    on(fn) {
      const offs = [...map.values()].map((ch) => ch.on((e) => fn({ ...e, platform: ch.platform })))
      return () => offs.forEach((off) => { try { off() } catch {} })
    },
    /** 面板和健康检查用的平台状态；不触发异步网络调用。 */
    status() {
      return [...map.values()].map((ch) => ({
        platform: ch.platform,
        label: ch.label || ch.platform,
        state: typeof ch.state === 'function' ? ch.state() : '',
        ready: typeof ch.ready === 'function' ? Boolean(ch.ready()) : false,
        caps: { ...(typeof ch.caps === 'object' && ch.caps ? ch.caps : null) },
        outbox: ch.outbox?.status ? ch.outbox.status() : null,
      }))
    },
    stopAll() { for (const ch of map.values()) { try { ch.stop() } catch {} } },
  }
}
