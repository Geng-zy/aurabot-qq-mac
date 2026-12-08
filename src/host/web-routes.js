// @ts-check
// Web 面板路由挂载与 desktop / web / headless 按需注入适配（从 src/host.js 拆出）。

import { createHttpKit } from './http.js'
import { registerAllRoutes } from './routes.js'
import { POST_ONLY } from './post-only.js'

const READ_ONLY_SUFFIX = /\/(?:status|progress)$/
const WRITE_LIKE_PATH = /(?:^|\/)(?:save|delete|delete-batch|reset|restore|remove|create|reload|install|upload|push|config|revoke|share|change|feed|wake|sleepnow|sleep|close|drop|edit|use|pin|infer|confirm|act|test-send|move|trust|setup|sync|reconnect|tidy|organize|forget|boost|private|scope|note)(?:\/|$)/
const MODULE_POST_ONLY = new Set([
  '/image/open-folder',
  '/image/appearance/primary',
  '/image/appearance/description',
  '/image/appearance/describe',
  '/image/codex/login',
  '/image/codex/logout',
  '/image/codex/complete',
  '/image/codex/cancel',
  '/sticker/primary',
  '/sticker/caption-all',
  '/sticker/caption-stop',
  '/song/voice/profile',
  '/voice/asr-prepare',
  '/voice/breeze-claim',
  '/video/test',
  '/video/understand/cache/clear',
  '/bili/qr/start',
  '/bili/qr/poll',
  '/bili/qr/cancel',
  '/bili/qr/logout',
  '/bili/shots/delete',
  '/bili/resume',
])

/** @typedef {Record<string, unknown>} DynamicRecord */

/** @param {string} method */
const isWriteMethod = (method) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method || 'GET').toUpperCase())

/** @param {import('./http.js').HttpRes} res @param {(r: import('./http.js').HttpRes, code: number, body: unknown) => void} send */
function rejectGetOnly(res, send) {
  try { res.setHeader?.('Allow', 'POST') } catch {}
  send(res, 405, { ok: false, message: '这个接口只能用 POST' })
  return undefined
}

/**
 * 装配 HTTP 面板套件并按宿主环境挂载精确路由与 `/kith/api` 模块前缀路由。
 * @param {object} deps
 * @param {DynamicRecord} deps.ctx
 * @param {string} deps.prefix
 * @param {() => DynamicRecord} deps.getConfig
 * @param {{ info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void }} deps.log
 * @param {() => { handle: (path: string, req: unknown, res: unknown) => unknown }} deps.getMods
 * @param {() => DynamicRecord} deps.getRouteDeps
 * @param {(platform: string) => ((req: DynamicRecord) => Promise<DynamicRecord>) | null} [deps.getWebhookHandler]
 * @param {(platform: string) => DynamicRecord | null} [deps.getChannel]
 */
export function createWebMount({ ctx, prefix, getConfig, log, getMods, getRouteDeps, getWebhookHandler, getChannel }) {
  const { send, readBody, readRaw, query, answer, panelBlocked, adminHostBlocked, csrfBlocked } = createHttpKit({
    getConfig,
    log,
    prefix,
  })

  /**
   * 独立隔离的第三方平台 Webhook 入口：严格 Fail-Closed，严禁穿透到面板或模块路由。
   * @param {string} subPath
   * @param {import('./http.js').HttpReq & { url?: string, method?: string }} req
   * @param {import('./http.js').HttpRes} res
   */
  async function handleWebhookRequest(subPath, req, res) {
    const plat = subPath.slice('/webhook/'.length).replace(/\/+$/, '')
    if (!/^[a-z][a-z0-9_-]{1,31}$/u.test(plat)) {
      send(res, 404, { ok: false, message: '未知平台 Webhook 入口' })
      return undefined
    }
    const site = String(req.headers?.['sec-fetch-site'] || '').trim().toLowerCase()
    if (site === 'cross-site') {
      send(res, 403, { ok: false, message: '拒绝跨站浏览器请求 Webhook' })
      return undefined
    }
    const cfg = getConfig()
    const platforms = /** @type {Record<string, DynamicRecord | undefined> | undefined} */ (cfg?.platforms)
    if (!cfg?.enabled || !platforms?.[plat]?.enabled) {
      send(res, 404, { ok: false, message: '平台未启用或总开关已关闭' })
      return undefined
    }
    const wh = getWebhookHandler?.(plat)
    if (typeof wh !== 'function') {
      send(res, 404, { ok: false, message: '该平台未注册 Webhook 验签处理器' })
      return undefined
    }
    /** @type {Buffer} */
    let rawBody
    try {
      rawBody = await readRaw(req, 1024 * 1024)
    } catch (error) {
      send(res, 413, { ok: false, message: error instanceof Error ? error.message : String(error) })
      return undefined
    }
    try {
      const result = await wh({
        method: String(req.method || 'GET').toUpperCase(),
        headers: req.headers || {},
        query: query(req),
        rawBody,
        bodyText: rawBody.toString('utf8'),
      })
      const status = typeof result?.status === 'number' && result.status >= 200 && result.status < 600 ? result.status : 403
      const contentType = typeof result?.contentType === 'string' && result.contentType ? result.contentType : 'application/json; charset=utf-8'
      send(res, status, result?.body ?? { ok: status >= 200 && status < 300 }, contentType)
    } catch (error) {
      log.warn(`平台 Webhook [${plat}] 处理异常：`, error instanceof Error ? error.message : String(error))
      send(res, 403, { ok: false, message: 'Webhook 验签或解析失败' })
    }
    return undefined
  }

  /** @param {DynamicRecord} webCtx */
  const registerWebRoutes = (webCtx) => {
    const effectFn = /** @type {(fn: () => unknown, desc: string) => void} */ (webCtx.effect)
    const webServer = /** @type {{ register: (spec: DynamicRecord) => unknown }} */ (webCtx.webServer)

    /**
     * @param {string} path
     * @param {(req: DynamicRecord, res: DynamicRecord) => unknown} handler
     * @param {{ skipHostCheck?: boolean }} [opts]
     */
    const route = (path, handler, opts = {}) => effectFn(() => webServer.register({
      kind: 'exact',
      path: prefix + path,
      handler: (/** @type {import('./http.js').HttpReq & { method: string }} */ req, /** @type {import('./http.js').HttpRes} */ res) => answer(res, () => {
        if (panelBlocked(req, res)) return undefined
        if (!opts.skipHostCheck && adminHostBlocked(req, res)) return undefined
        if (csrfBlocked(req, res)) return undefined
        if (((WRITE_LIKE_PATH.test(path) && !READ_ONLY_SUFFIX.test(path)) || POST_ONLY.has(path)) && !isWriteMethod(req.method)) return rejectGetOnly(res, send)
        return handler(/** @type {DynamicRecord} */ (/** @type {unknown} */ (req)), /** @type {DynamicRecord} */ (/** @type {unknown} */ (res)))
      }),
    }), `kith: 路由 ${path}`)

    effectFn(() => webServer.register({
      kind: 'prefix',
      path: prefix,
      handler: (/** @type {import('./http.js').HttpReq & { url?: string, method?: string }} */ req, /** @type {import('./http.js').HttpRes} */ res) => answer(res, async () => {
        const path = URL.parse(String(req.url || ''), 'http://x')?.pathname ?? ''
        const subPath = path.startsWith(prefix) ? path.slice(prefix.length) : path
        if (subPath === '/webhook' || subPath.startsWith('/webhook/')) {
          return handleWebhookRequest(subPath, req, res)
        }
        if (csrfBlocked(req, res)) return undefined
        if (adminHostBlocked(req, res)) return undefined
        if (panelBlocked(req, res, true)) return undefined
        const qrMatch = /^\/platforms\/([a-z][a-z0-9_-]{1,31})\/qr\/(start|poll|cancel|logout)$/.exec(subPath)
        if (qrMatch) {
          if (!isWriteMethod(req.method || 'GET')) return rejectGetOnly(res, send)
          const ch = getChannel?.(qrMatch[1])
          const qrAction = ch && typeof ch.qrAction === 'function' ? /** @type {(a: string, b: DynamicRecord) => Promise<unknown>} */ (ch.qrAction) : null
          if (!qrAction) {
            send(res, 404, { ok: false, message: '该平台不支持二维码扫码接口' })
            return undefined
          }
          const body = await readBody(req)
          return qrAction(qrMatch[2], body)
        }
        if (((WRITE_LIKE_PATH.test(subPath) && !READ_ONLY_SUFFIX.test(subPath)) || MODULE_POST_ONLY.has(subPath)) && !isWriteMethod(req.method || 'GET')) {
          return rejectGetOnly(res, send)
        }
        return getMods().handle(path, req, res)
      }),
    }), 'kith: 模块接口')

    const registerRoutes = /** @type {(deps: DynamicRecord) => void} */ (registerAllRoutes)
    registerRoutes({
      route,
      http: { send, readBody, readRaw, query },
      ...getRouteDeps(),
      ctx: webCtx,
      send,
    })
  }

  function mount() {
    const injectFn = /** @type {((deps: string[], fn: (c: DynamicRecord) => void) => void) | undefined} */ (ctx.inject)
    const getFn = /** @type {((name: string) => unknown) | undefined} */ (ctx.get)
    if (typeof injectFn === 'function') {
      if (!getFn?.call(ctx, 'webServer')) log.info('当前宿主未挂载 webServer，将以 headless 模式运行（webServer 就绪后自动注册面板路由）')
      injectFn.call(ctx, ['webServer'], registerWebRoutes)
    } else if (getFn?.call(ctx, 'webServer') || (() => { try { return ctx.webServer } catch { return null } })()) {
      registerWebRoutes(ctx)
    } else {
      log.info('当前宿主无 webServer 服务，跳过面板路由注册')
    }
  }

  return {
    http: { body: readBody, raw: readRaw, query, send },
    mount,
  }
}
