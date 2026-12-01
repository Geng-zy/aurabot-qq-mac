// @ts-check
// QQ 空间 Web API 客户端门面。
//
// 当网关没有 QZone 扩展 action 时，可通过 OneBot 的 get_credentials / get_cookies /
// get_csrf_token 拿到登录 Cookie，用 QZone 自己的 Web CGI 实现日记与空间互动所需的 action。
//
// 速率控制：默认由每个客户端实例持有的节流器串行限速（间隔 1.5s，写操作不并发）；
// 需要跨客户端共享速率时可通过 `limiter` 参数显式注入 createQzoneRateLimiter()。

import { jsonFromBody, parseJsLiteral } from './qzone-parse.js'
import { createQzoneRateLimiter, createQzoneSession } from './qzone-session.js'
import { createQzoneOps } from './qzone-ops.js'

export { jsonFromBody, parseJsLiteral, createQzoneRateLimiter }

/**
 * @typedef {import('./qzone-session.js').OneBotCaller} OneBotCaller
 * @typedef {import('./qzone-session.js').QzoneLogger} QzoneLogger
 * @typedef {import('./qzone-session.js').FetchFn} FetchFn
 * @typedef {import('./qzone-session.js').SleepFn} SleepFn
 * @typedef {import('./qzone-session.js').QzoneRateLimiter} QzoneRateLimiter
 */

export const QZONE_ACTIONS = new Set([
  'send_qzone_msg',
  'delete_qzone_msg',
  'get_qzone_msg_list',
  'get_qzone_msg_detail',
  'get_qzone_feeds',
  'like_qzone',
  'unlike_qzone',
  'comment_qzone',
])

/**
 * 创建基于 Web CGI 的 QZone 客户端。
 * @param {object} [options]
 * @param {OneBotCaller} [options.onebot]
 * @param {QzoneLogger} [options.log]
 * @param {FetchFn} [options.fetchImpl]
 * @param {SleepFn} [options.sleepImpl]
 * @param {number} [options.minIntervalMs]
 * @param {QzoneRateLimiter} [options.limiter]
 */
export function createQzoneClient({
  onebot,
  log = console,
  fetchImpl,
  sleepImpl,
  minIntervalMs,
  limiter,
} = {}) {
  if (!onebot?.call) throw new Error('createQzoneClient 需要 onebot')
  const session = createQzoneSession({ onebot, log, fetchImpl, sleepImpl, minIntervalMs, limiter })
  const ops = createQzoneOps(session)

  /**
   * @param {string} action
   * @param {Record<string, unknown>} [params]
   */
  async function call(action, params = {}) {
    switch (action) {
      case 'get_qzone_msg_list': return ops.getList(params)
      case 'get_qzone_msg_detail': return ops.getDetail(params)
      case 'get_qzone_feeds': return ops.getFeeds(params)
      case 'send_qzone_msg': return ops.sendMessage(params)
      case 'delete_qzone_msg': return ops.deleteMessage(params)
      case 'like_qzone': return ops.likeMessage(params, true)
      case 'unlike_qzone': return ops.likeMessage(params, false)
      case 'comment_qzone': return ops.commentMessage(params)
      default: throw new Error(`未实现的 QZone action：${action}`)
    }
  }

  return { call, credential: session.credential }
}

/**
 * 兼容模式开启时才在本地处理 QZone action；否则原样走网关，不跨路重试。
 * @param {object} [options]
 * @param {OneBotCaller} [options.onebot]
 * @param {() => { diary?: { qzoneWebCompat?: boolean } }} [options.getConfig]
 * @param {QzoneLogger} [options.log]
 * @param {FetchFn} [options.fetchImpl]
 * @param {SleepFn} [options.sleepImpl]
 * @param {number} [options.minIntervalMs]
 * @param {QzoneRateLimiter} [options.limiter]
 */
export function createQzoneOneBot({ onebot, getConfig, log, fetchImpl, sleepImpl, minIntervalMs, limiter } = {}) {
  /** @type {ReturnType<typeof createQzoneClient> | null} */
  let client = null
  const getClient = () => (client ??= createQzoneClient({ onebot, log, fetchImpl, sleepImpl, minIntervalMs, limiter }))
  return {
    /**
     * @param {string} action
     * @param {Record<string, unknown>} [params]
     * @param {Record<string, unknown>} [callOptions]
     */
    call(action, params, callOptions) {
      if (QZONE_ACTIONS.has(action) && getConfig?.()?.diary?.qzoneWebCompat === true) return getClient().call(action, params)
      if (!onebot?.call) throw new Error('createQzoneOneBot 需要 onebot')
      return onebot.call(action, params, callOptions)
    },
    credential: () => getClient().credential(),
  }
}
