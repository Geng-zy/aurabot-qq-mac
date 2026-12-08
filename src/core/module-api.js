import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir } from './store.js'
import { scopeCoreForModule, lazyProxy, deepMerge } from './module-code.js'

/**
 * @typedef {Record<string, unknown>} ApiDynRec
 * @typedef {import('./module-state.js').ModuleRec} ModuleRec
 * @param {{
 *   state: ReturnType<typeof import('./module-state.js').createModuleState>,
 *   isDisposed: () => boolean,
 *   logger: import('../../types/aurabot-core.d.ts').LoggerFactory,
 *   getConfig: () => ApiDynRec & { ext?: Record<string, ApiDynRec>, debug?: boolean, ownerQQ?: string },
 *   setConfig: (c: ApiDynRec) => void,
 *   version: string,
 *   API_VERSION: number,
 *   BUILTIN_DIR: string,
 *   core: ApiDynRec & {
 *     mindFor?: (id: string, source: string) => (ApiDynRec & { offer: (a: unknown) => () => void }) | null,
 *     hub: {
 *       deliver: (chatId: string, text: string) => Promise<unknown>,
 *       sendBackground?: (chatId: string, segs: unknown[], note?: string) => Promise<unknown>,
 *       sendText: (chatId: string, text: string, replyTo?: unknown) => Promise<unknown>,
 *       sendImage: (chatId: string, src: unknown) => Promise<unknown>,
 *       sendSegments: (chatId: string, segs: unknown[], note?: string) => Promise<unknown>,
 *       sendFile: (chatId: string, file: unknown, name?: unknown) => Promise<unknown>,
 *       sendVoiceFile: (chatId: string, file: unknown, note?: string) => Promise<unknown>,
 *       runSystemTurn: (id: string, title: string, prompt: string, opts?: ApiDynRec) => Promise<unknown>,
 *     },
 *     ask: (opts: ApiDynRec) => Promise<unknown>,
 *     channels?: {
 *       of?: (ref: string) => unknown,
 *       get?: (platform: string) => unknown,
 *       features?: (ref: string) => ApiDynRec | null,
 *       can?: (ref: string, cap: string) => boolean,
 *       require?: (ref: string, cap: string, reason?: string) => unknown,
 *     },
 *     onebot: { call: (action: string, params?: unknown, opts?: unknown) => Promise<unknown> },
 *     bridge?: { refresh?: () => void },
 *   },
 *   ctx: unknown,
 *   lib: (k: string) => unknown,
 *   defineTool: typeof import('./tools.js').defineTool,
 *   routesAtRoot: (id: string) => boolean,
 *   emit: (event: string, ...args: unknown[]) => void,
 *   cleanup: (fn: () => unknown) => void,
 * }} deps
 */
export function createModuleApi({ state, isDisposed, logger, getConfig, setConfig, version, API_VERSION, BUILTIN_DIR, core, ctx, lib, defineTool, routesAtRoot, emit, cleanup }) {
  const { live, listeners, routes } = state
  const log = logger.child('modules')
  // ---------- 给模块的 api ----------
  /** @param {string} id @param {string} source @param {ModuleRec} rec */
  function makeApi(id, source, rec) {
    const mlog = logger.child(id)
    const active = () => !isDisposed() && !rec.stopped && live.get(id) === rec
    /** @template {(...args: never[]) => unknown} F @param {string} label @param {F} fn @returns {F} */
    const writable = (label, fn) => /** @type {F} */ (/** @type {unknown} */ ((/** @type {unknown[]} */ ...args) => {
      if (!active()) {
        const error = new Error(`模块「${id}」已停止，不能调用 ${label}`)
        mlog.warn(error.message)
        throw error
      }
      return Reflect.apply(fn, undefined, args)
    }))
    /** @param {string} label @param {(...args: unknown[]) => unknown} fn */
    const guard = (label, fn) => (/** @type {unknown[]} */ ...args) => {
      if (!active()) return
      try {
        const r = fn(...args)
        if (r && typeof r === 'object' && 'then' in r && typeof r.then === 'function') return /** @type {Promise<unknown>} */ (r).catch((/** @type {unknown} */ error) => { note(id, label, error); throw error })
        return r
      } catch (error) {
        note(id, label, error)
        throw error
      }
    }
    /** @param {unknown} off */
    const track = (off) => {
      if (typeof off === 'function') {
        const offFn = /** @type {() => unknown} */ (off)
        if (active()) rec.offs.push(offFn)
        else cleanup(offFn)
      }
      return off
    }
    // 内置模块和替换它的版本用原来的路径（内置的面板页照常能用）；新模块放在 /ext/模块id/ 下
    const prefix = routesAtRoot(id) ? '' : `/ext/${id}`
    const def = rec.def
    // 模块拿到的 core：hub 换成「宿主按模块身份封装」的白名单副本（三审 #177：原型链斩断，
    // 模块摸不到原始 runSubagentTurn / subagentFor）；core 本体用 Proxy 转发，
    // getPrototypeOf 也掐断，防 getPrototypeOf(api.core).hub 绕回原始入口。
    const scopedCore = scopeCoreForModule(core, id)
    /** @type {Record<string, unknown> & { settings: () => Record<string, unknown> }} */
    const api = {
      id,
      source,
      // 模块自己的文件夹（读自己带的数据文件用这个；import.meta.url 指向的是加载快照）
      dir: rec.dir || join(BUILTIN_DIR, id),
      apiVersion: API_VERSION,
      version,
      log: mlog,
      // ---- 配置 ----
      // 只读快照：模块不能原地改宿主配置，再借下一次保存落盘。
      config: () => structuredClone(getConfig()),

      setConfig: writable('setConfig', (/** @type {unknown} */ patch) => setConfig(typeof patch === 'function' ? patch(getConfig()) : /** @type {ApiDynRec} */ (deepMerge(getConfig(), patch)))),
      settings: () => ({ ...(typeof def.defaults === 'object' && def.defaults ? def.defaults : null), ...(typeof getConfig().ext?.[id] === 'object' && getConfig().ext?.[id] ? getConfig().ext?.[id] : null) }),
      saveSettings: writable('saveSettings', (/** @type {Record<string, unknown>} */ patch) => {
        const cfg = getConfig()
        setConfig({ ...cfg, ext: { ...cfg.ext, [id]: { ...(typeof cfg.ext?.[id] === 'object' && cfg.ext?.[id] ? cfg.ext?.[id] : null), ...patch } } })
        return api.settings()
      }),
      dataDir: (/** @type {string[]} */ ...parts) => { const d = dataDir('modules-data', id); mkdirSync(d, { recursive: true }); return join(d, ...parts) },
      // ---- 别的模块和插件内部 ----
      use: (/** @type {string} */ other) => exportsOf(other),
      lazy: (/** @type {string} */ other) => lazyProxy(() => exportsOf(other)),
      has: (/** @type {string} */ other) => live.has(other),
      features: (/** @type {string} */ ref) => core.channels?.features?.(String(ref || '')) ?? null,
      can: (/** @type {string} */ ref, /** @type {string} */ cap) => Boolean(core.channels?.can?.(String(ref || ''), String(cap || ''))),
      require: (/** @type {string} */ ref, /** @type {string} */ cap, /** @type {string} */ reason = '') => {
        const chApi = core.channels
        if (typeof chApi?.require === 'function') return chApi.require(String(ref || ''), String(cap || ''), reason)
        if (!chApi?.can?.(String(ref || ''), String(cap || ''))) {
          const err = Object.assign(new Error(`平台暂不支持能力「${cap}」${reason ? '：' + reason : ''}`), {
            name: 'FeatureUnavailableError',
            platform: String(ref || '').split(':')[0] || '未知平台',
            capability: String(cap || ''),
            reason: String(reason || ''),
          })
          throw err
        }
        return chApi.of?.(String(ref || '')) || chApi.get?.(String(ref || '')) || null
      },
      core: scopedCore,
      // 心智核心：模块只能往她的经历里添她做过、看过的事，和查她记得的事；不能替她做决定、不能改她
      mind: (() => {
        const m = typeof core.mindFor === 'function' ? core.mindFor(id, source) : null
        // 模块停了（关掉、热重载、替换），它交给她的事跟着撤掉，免得她去调用一个已经停了的模块
        return m ? Object.freeze({ ...m, offer: (/** @type {unknown} */ a) => track(m.offer(a)) }) : null
      })(),
      dsh: ctx,
      lib,
      // ---- 往插件里加东西 ----
      tool: (/** @type {unknown} */ builder) => { delete rec.toolNamesCache; rec.tools.push(builder); return () => { delete rec.toolNamesCache; remove(rec.tools, builder) } },
      defineTool,
      context: (/** @type {(args: unknown) => unknown} */ fn) => { rec.contexts.push(fn); return () => remove(rec.contexts, fn) },
      rule: (/** @type {unknown} */ fn) => { rec.rules.push(fn); return () => remove(rec.rules, fn) },
      command: (/** @type {import('./module-state.js').ModuleCommand | null | undefined} */ c) => {
        if (!c || !c.name || typeof c.run !== 'function') throw new Error('command 要有 name 和 run')
        const item = { ...c, module: id }
        rec.commands.push(item)
        return () => remove(rec.commands, item)
      },
      on: (/** @type {string} */ event, /** @type {(...a: unknown[]) => unknown} */ fn) => {
        const item = { id, fn: guard(`事件 ${event}`, fn) }
        const list = listeners.get(event) || []
        list.push(item)
        listeners.set(event, list)
        const off = () => listeners.set(event, (listeners.get(event) || []).filter((x) => x !== item))
        track(off)
        return off
      },
      emit: writable('emit', (/** @type {string} */ event, /** @type {unknown[]} */ ...args) => emit(event, ...args)),
      every: (/** @type {number} */ ms, /** @type {() => unknown} */ fn, label = '定时任务') => {
        const t = setInterval(() => {
          if (!active()) return
          // 调试模式不跑定时任务：逛空间这些都别在调试里自己动
          if (getConfig().debug) return
          Promise.resolve().then(() => { if (active()) return fn() }).catch((error) => note(id, label, error))
        }, Math.max(1000, Number(ms) || 60_000))
        t.unref?.()
        return track(() => clearInterval(t))
      },
      later: (/** @type {number} */ ms, /** @type {() => unknown} */ fn) => {
        const t = setTimeout(() => { Promise.resolve().then(() => { if (active()) return fn() }).catch((error) => note(id, '延时任务', error)) }, Math.max(0, Number(ms) || 0))
        t.unref?.()
        return track(() => clearTimeout(t))
      },
      route: (/** @type {string} */ path, /** @type {(...a: unknown[]) => unknown} */ handler, /** @type {{ access?: string | null }} */ options = {}) => {
        if (!active()) return () => {}
        if (options.access != null && options.access !== 'panel') throw new Error('路由 access 只支持 panel')
        const full = '/aurabot/api' + prefix + (String(path).startsWith('/') ? path : '/' + path)
        const cur = routes.get(full)
        if (cur && cur.id !== id && live.has(cur.id)) throw new Error(`接口 ${full} 已经被模块「${cur.id}」占了`)
        const route = { id, handler: guard(`接口 ${path}`, handler), access: options.access || null }
        routes.set(full, route)
        return track(() => { if (routes.get(full) === route) routes.delete(full) })
      },
      onDispose: (/** @type {() => unknown} */ fn) => track(fn),
      // ---- 常用操作的捷径（都是 core 里的东西包了一层）----
      send: writable('send', (/** @type {string} */ chatId, /** @type {unknown} */ text) => core.hub.deliver(String(chatId), String(text ?? ''))),
      sendText: writable('sendText', (/** @type {string} */ chatId, /** @type {unknown} */ text) => core.hub.sendBackground
        ? core.hub.sendBackground(String(chatId), [{ type: 'text', data: { text: String(text ?? '') } }], `[${id}]`)
        : core.hub.sendText(String(chatId), String(text ?? ''))),
      // 回某一条消息：群里以「引用回复」发出，私聊直接发
      reply: writable('reply', (/** @type {{ chatId: unknown, kind?: string, messageId?: unknown }} */ msg, /** @type {unknown} */ text) => core.hub.sendBackground
        ? core.hub.sendBackground(String(msg.chatId), [{ type: 'text', data: { text: String(text ?? '') } }, ...(msg.kind === 'group' && msg.messageId ? [{ type: 'reply', data: { id: String(msg.messageId) } }] : [])], `[${id}]`)
        : core.hub.sendText(String(msg.chatId), String(text ?? ''), msg.kind === 'group' ? msg.messageId : undefined)),
      isOwner: (/** @type {unknown} */ userId) => String(userId) === String(getConfig().ownerQQ),
      sendImage: writable('sendImage', (/** @type {string} */ chatId, /** @type {unknown} */ src) => core.hub.sendImage(String(chatId), src)),
      sendSegments: writable('sendSegments', (/** @type {string} */ chatId, /** @type {unknown[]} */ segs, /** @type {string | undefined} */ note) => core.hub.sendBackground
        ? core.hub.sendBackground(String(chatId), segs, note || `[${id}]`)
        : core.hub.sendSegments(String(chatId), segs, note || `[${id}]`)),
      // 发任意文件（文档 / 压缩包 / 音频 / 视频……）：本机绝对路径，或网关能取到的网址 / base64://
      sendFile: writable('sendFile', (/** @type {string} */ chatId, /** @type {unknown} */ file, /** @type {unknown} */ name) => core.hub.sendFile(String(chatId), file, name)),
      // 把一个音频文件当语音条发出去（不走念文字）
      sendVoiceFile: writable('sendVoiceFile', (/** @type {string} */ chatId, /** @type {unknown} */ file, /** @type {string | undefined} */ note) => core.hub.sendVoiceFile(String(chatId), file, note || `[${id}] 语音`)),
      // module: id —— 这次模型调用的用量记到哪个模块名下（面板「概览」的 token 明细）
      ask: writable('ask', (/** @type {string | ApiDynRec} */ opts) => core.ask(typeof opts === 'string' ? { text: opts, module: id } : { ...opts, module: id })),
      think: writable('think', (/** @type {unknown} */ prompt, /** @type {{ title?: string } & ApiDynRec} */ opts = {}) => core.hub.runSystemTurn(`ext-${id}`, opts.title || def.name || id, String(prompt), opts)),
      onebot: writable('onebot', (/** @type {string} */ action, /** @type {unknown} */ params, /** @type {unknown} */ opts) => core.onebot.call(action, params, opts)),
      dshTool: (/** @type {ApiDynRec} */ tool) => { if (!active()) return () => {}; rec.dshTools.push(tool); core.bridge?.refresh?.(); return () => { remove(rec.dshTools, tool); core.bridge?.refresh?.() } },
    }
    return api
  }

  /** @template T @param {T[]} list @param {T} item */
  function remove(list, item) {
    const i = list.indexOf(item)
    if (i >= 0) list.splice(i, 1)
  }

  /** @param {string} id @param {string} label @param {unknown} error */
  function note(id, label, error) {
    const msg = error instanceof Error ? error.message : String(error)
    const message = String(msg).slice(0, 500)
    const rec = live.get(id)
    if (rec) {
      rec.errors.unshift({ at: Date.now(), label, message })
      rec.errors.length = Math.min(rec.errors.length, 8)
    }
    log.warn(`模块「${id}」${label}出错：`, message)
  }

  /** @param {string} id */
  function exportsOf(id) {
    const rec = live.get(id)
    return rec ? rec.exports : null
  }


  return { makeApi, remove, note, exportsOf }
}
