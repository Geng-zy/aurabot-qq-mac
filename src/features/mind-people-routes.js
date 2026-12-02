// @ts-check
// 心智关系、遗忘/恢复、惦记事项、权限与本地小模型面板接口。

import { MIND_OFF, createMindRoute } from '../panel/route-kit.js'

/**
 * @typedef {import('node:http').IncomingMessage} IncomingMessage
 * @typedef {(path: string, handler: (req?: IncomingMessage) => Promise<unknown> | unknown) => void} RouteRegistrar
 * @typedef {{
 *   mind: {
 *     setting: (key: string) => unknown,
 *     updateSettings: (patch: Record<string, unknown>, by?: 'owner' | 'self') => unknown,
 *     identity: () => { exclusive?: unknown, sexualDesire?: unknown, name?: string, timezone?: string },
 *     motivation: { closeWant: (id: string, reason: string) => boolean },
 *     relations: {
 *       list: () => unknown[],
 *       groups: () => Array<{ id: unknown } & Record<string, unknown>>,
 *       edit: (id: string, patch?: Record<string, unknown>) => unknown,
 *     },
 *     memory: {
 *       followups: () => unknown[],
 *       closeFollowup: (id: string, by: string) => boolean,
 *     },
 *     peopleGraph: () => Record<string, unknown>,
 *     peopleGraphAsync?: () => Promise<Record<string, unknown>>,
 *     forgottenList: () => unknown[],
 *   },
 *   local: {
 *     status: () => { python?: string, modelDir?: string, lastError?: string } & Record<string, unknown>,
 *     check?: () => { ok: boolean, reason?: string },
 *     chat: (msgs: Array<{ role: string, content: string }>, opts: { maxTokens: number }) => Promise<string | null>,
 *   },
 *   decide: (n: number, yes: boolean, by: string) => { granted: boolean } | null | undefined,
 *   revoke: (key: string) => void,
 *   runAction: (id: string) => Promise<{ ok?: boolean, summary?: string } | null | undefined>,
 *   forgetPerson: (id: string, mode: string, opts: { clear: boolean }) => { ok?: boolean } & Record<string, unknown>,
 *   restorePerson: (id: unknown) => Promise<unknown> | unknown,
 * }} MindPeopleAdapter
 */

/**
 * 注册心智关系与本地能力面板路由。
 * @param {{
 *   route: RouteRegistrar,
 *   readBody: (req: IncomingMessage) => Promise<Record<string, unknown>>,
 *   getMind: () => MindPeopleAdapter | null | undefined,
 *   getConfig?: () => { ownerQQ?: string, mind?: { embedKey?: string }, persona: { current: string } },
 *   parsePerson: (raw: unknown) => { platform: string, id: string } | null,
 *   legacyPlatform: string,
 *   hub: { groupNames?: Map<string, string> } | null | undefined,
 *   log: { info: (...args: unknown[]) => void, warn: (...args: unknown[]) => void },
 *   localInstaller: {
 *     supported: boolean,
 *     status: () => { running?: boolean } & Record<string, unknown>,
 *     install: (opts: { python?: string, model?: string }) => Promise<{ ok?: boolean | null, python?: string }>,
 *   },
 * }} deps
 */
export function registerMindPeopleRoutes({
  route, readBody, getMind, getConfig: _getConfig, parsePerson, legacyPlatform, hub, log, localInstaller,
}) {
  const mroute = createMindRoute(route, getMind)

  mroute('/mind/want/close', async (mind, req) => {
    const b = await readBody(req)
    return { ok: mind.mind.motivation.closeWant(String(b.id || ''), 'dropped') }
  })

  mroute('/mind/permission/decide', async (mind, req) => {
    const b = await readBody(req)
    const r = mind.decide(Number(b.n), Boolean(b.yes), 'panel')
    return r ? { ok: true, message: r.granted ? '批准了' : '没批准' } : { ok: false, message: '这条已经处理过了' }
  })

  mroute('/mind/permission/revoke', async (mind, req) => {
    const b = await readBody(req)
    mind.revoke(String(b.key || ''))
    return { ok: true, message: '收回了' }
  })

  route('/mind/local/install', async (req) => {
    if (req?.method !== 'POST') return { ok: false, message: '请从面板发起安装。' }
    const mind = getMind()
    if (!mind) return MIND_OFF
    if (!localInstaller.supported) return { ok: false, message: '一键安装需要 Apple 芯片 Mac。' }
    if (localInstaller.status().running) return { ok: false, message: '已经在装了' }
    const { python, modelDir } = mind.local.status()
    const before = mind.mind.setting('models.localPython')
    localInstaller.install({ python, model: modelDir }).then((result) => {
      if (result.ok && result.python !== python && before === mind.mind.setting('models.localPython')) {
        mind.mind.updateSettings({ 'models.localPython': '' }, 'owner')
      }
    }).catch((error) => log.warn('本地小模型安装状态更新失败：', error instanceof Error ? error.message : String(error)))
    return { ok: true, message: '正在检查本地环境，只会下载安装缺少的部分。' }
  })

  route('/mind/local/install/status', async () => {
    const mind = getMind()
    return {
      ...localInstaller.status(),
      ...(mind ? { local: mind.local.status() } : {}),
    }
  })

  mroute('/mind/local/test', async (mind) => {
    const c = mind.local.check ? mind.local.check() : { ok: false, reason: '本地小模型不支持测试' }
    if (!c.ok) return { ok: false, message: c.reason }
    const t0 = Date.now()
    const out = await mind.local.chat([{ role: 'user', content: '用一句话说说你现在在想什么。' }], { maxTokens: 60 })
    return out
      ? { ok: true, message: `能用（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：${out.slice(0, 60)}` }
      : { ok: false, message: '没跑起来：' + (mind.local.status().lastError || '原因不明') }
  })

  mroute('/mind/act', async (mind, req) => {
    const b = await readBody(req)
    const r = await mind.runAction(String(b.id || ''))
    return { ok: Boolean(r?.ok), message: r?.summary || (r?.ok ? '做完了' : '没做成') }
  })

  mroute('/mind/people', (mind) => {
    const { exclusive, sexualDesire } = mind.mind.identity()
    return {
      ok: true,
      list: mind.mind.relations.list(),
      groups: mind.mind.relations.groups().map((g) => ({ ...g, name: hub?.groupNames?.get?.(String(g.id)) || '' })),
      exclusive,
      passionEnabled: sexualDesire,
    }
  })

  mroute('/mind/people/forget', async (mind, req) => {
    const b = await readBody(req)
    const person = parsePerson(b.id)
    if (!person || (person.platform === legacyPlatform && !/^\d+$/.test(person.id))) return { ok: false, message: '要忘掉谁？' }
    if (b.confirm !== true && b.mode === 'delete') return { ok: false, message: '要再确认一次' }
    const id = `${person.platform}:${person.id}`
    const r = mind.forgetPerson(id, String(b.mode || ''), { clear: b.clear === true })
    if (r.ok) log.info(`关系：${id} → ${b.mode}${b.clear ? '（清掉以前的）' : ''}`)
    return r
  })

  mroute('/mind/followups', (mind) => ({ ok: true, list: mind.mind.memory.followups() }))

  mroute('/mind/followups/close', async (mind, req) => (
    mind.mind.memory.closeFollowup(String((await readBody(req)).id || ''), 'owner')
      ? { ok: true, message: '好，不问了' }
      : { ok: false, message: '没有这件事' }
  ))

  mroute('/mind/people/graph', async (mind) => {
    const graph = await (mind.mind.peopleGraphAsync ? mind.mind.peopleGraphAsync() : mind.mind.peopleGraph())
    return { ok: true, ...graph, self: mind.mind.identity().name || '她' }
  })

  mroute('/mind/people/forgotten', (mind) => ({ ok: true, list: mind.mind.forgottenList() }))

  mroute('/mind/people/restore', async (mind, req) => mind.restorePerson((await readBody(req)).id))

  mroute('/mind/people/edit', async (mind, req) => {
    const b = await readBody(req)
    if (!b.id) return { ok: false, message: '要改谁？' }
    const patch = b.patch && typeof b.patch === 'object' ? /** @type {Record<string, unknown>} */ (b.patch) : {}
    const g = mind.mind.relations.edit(String(b.id), patch)
    return { ok: true, person: g, message: '改好了' }
  })
}
