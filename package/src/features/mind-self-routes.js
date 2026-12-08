// @ts-check
// 心智自我、版本快照与性格演化面板接口。

import { createMindRoute } from '../panel/route-kit.js'

/**
 * @typedef {import('node:http').IncomingMessage} IncomingMessage
 * @typedef {(path: string, handler: (req?: IncomingMessage) => Promise<unknown> | unknown) => void} RouteRegistrar
 * @typedef {{ id: unknown, at: unknown, by: unknown, reason: unknown, pinned: unknown, kind?: unknown, data: { name?: unknown, nickname?: unknown, card?: unknown } & Record<string, unknown> }} VersionRecord
 * @typedef {{
 *   mind: {
 *     identity: () => { timezone?: string, exclusive?: unknown, sexualDesire?: unknown, name?: string },
 *     personaCard: () => unknown,
 *     selfPrompt: () => unknown,
 *     listVersions: (kind: string, n: number, before?: number) => VersionRecord[],
 *     getVersion: (id: string | number) => VersionRecord | null | undefined,
 *     deleteVersion: (id: string | number) => number,
 *     deleteVersions: (kind: string, range: { from: number, through: number }) => number,
 *     pinVersion: (id: number, pinned: boolean) => void,
 *     restorePersona: (id: number) => void,
 *     self: {
 *       profile: () => unknown,
 *       ownerCall: () => unknown,
 *       canChangeOwnerCall: () => boolean | string,
 *       dropGoal: (text: string) => boolean,
 *       restore: (id: number) => unknown,
 *     },
 *     personality: {
 *       state: () => unknown,
 *       restore: (id: number) => void,
 *       restoreHabits: (id: number) => void,
 *       confirm: (base: Record<string, number>) => unknown,
 *       readAlerts: () => void,
 *     },
 *   },
 *   changeSelf: (patch: { what: string, content: unknown, why?: string, trait?: string, dir?: number }, by?: string) => Promise<unknown> | unknown,
 *   inferTraits: (opts: { force: boolean }) => Promise<unknown>,
 * }} MindSelfAdapter
 */

/**
 * 注册心智自我、版本与性格路由。
 * @param {{
 *   route: RouteRegistrar,
 *   readBody: (req: IncomingMessage) => Promise<Record<string, unknown>>,
 *   query: (req: IncomingMessage) => Record<string, string>,
 *   getMind: () => MindSelfAdapter | null | undefined,
 *   getConfig: () => { persona: { current: string } },
 *   readPersona: (id: string) => { name?: string, tags?: string[], nickname?: string } | null | undefined,
 *   savePersona: (id: string, data: Record<string, unknown>) => void,
 * }} deps
 */
export function registerMindSelfRoutes({ route, readBody, query, getMind, getConfig, readPersona, savePersona }) {
  const mroute = createMindRoute(route, getMind)

  mroute('/mind/self', (mind) => {
    const m = mind.mind
    /** @param {string} kind @param {number} n */
    const ver = (kind, n) => m.listVersions(kind, n).map((v) => ({
      id: v.id,
      at: v.at,
      by: v.by,
      reason: v.reason,
      pinned: v.pinned,
      data: kind === 'persona'
        ? { name: v.data.name, nickname: v.data.nickname, chars: String(v.data.card || '').length, card: v.data.card }
        : v.data,
    }))
    return {
      ok: true,
      identity: m.identity(),
      card: m.personaCard(),
      profile: m.self.profile(),
      ownerCall: m.self.ownerCall(),
      ownerCallOk: m.self.canChangeOwnerCall(),
      personality: m.personality.state(),
      versions: { persona: ver('persona', 30), self: ver('self', 50), traits: ver('traits', 50), habits: ver('habits', 50) },
      prompt: m.selfPrompt(),
    }
  })

  mroute('/mind/self/change', async (mind, req) => {
    const b = await readBody(req)
    return mind.changeSelf({
      what: String(b.what || ''),
      content: b.content,
      why: String(b.why || '管理员在面板里改的'),
      trait: b.trait !== undefined ? String(b.trait) : undefined,
      dir: b.dir !== undefined ? Number(b.dir) : undefined,
    }, 'owner')
  })

  mroute('/mind/self/goal/drop', async (mind, req) => {
    const b = await readBody(req)
    return { ok: mind.mind.self.dropGoal(String(b.text || '')) }
  })

  mroute('/mind/self/restore', async (mind, req) => {
    const b = await readBody(req)
    try {
      if (b.kind === 'persona') {
        mind.mind.restorePersona(Number(b.id))
        const id = getConfig().persona.current
        const cur = readPersona(id)
        if (cur) savePersona(id, { name: cur.name, tags: cur.tags, body: mind.mind.personaCard(), nickname: cur.nickname })
        return { ok: true, message: '人格卡退回了' }
      }
      if (b.kind === 'traits') { mind.mind.personality.restore(Number(b.id)); return { ok: true, message: '性格退回了' } }
      if (b.kind === 'habits') { mind.mind.personality.restoreHabits(Number(b.id)); return { ok: true, message: '习惯退回了' } }
      if (b.kind === 'self') return mind.mind.self.restore(Number(b.id))
      return { ok: false, message: '不认识的版本' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  mroute('/mind/version/pin', async (mind, req) => {
    const b = await readBody(req)
    mind.mind.pinVersion(Number(b.id), b.pinned !== false)
    return { ok: true }
  })

  mroute('/mind/version/list', (mind, req) => {
    const { kind, before } = query(req)
    if (!['persona', 'self', 'traits', 'habits'].includes(kind)) return { ok: false, message: '不认识的版本类别' }
    const cursor = Number(before)
    const versions = mind.mind.listVersions(kind, 51, Number.isSafeInteger(cursor) && cursor > 0 ? cursor : undefined)
    return { ok: true, items: versions.slice(0, 50).map(({ data: _data, ...meta }) => meta), hasMore: versions.length > 50 }
  })

  mroute('/mind/version/compare', (mind, req) => {
    const { first, second } = query(req)
    const a = mind.mind.getVersion(first || '')
    const b = mind.mind.getVersion(second || '')
    return a && b && a.kind === b.kind ? { ok: true, versions: [a, b] } : { ok: false, message: '请选择同一类别的两个版本' }
  })

  mroute('/mind/version/delete', async (mind, req) => {
    const b = await readBody(req)
    try {
      const n = b.id ? mind.mind.deleteVersion(String(b.id)) : mind.mind.deleteVersions(String(b.kind), { from: Number(b.from), through: Number(b.through) })
      return { ok: true, message: `清理了 ${n} 个版本` }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
  })

  mroute('/mind/traits/confirm', async (mind, req) => {
    const b = await readBody(req)
    const base = b.base && typeof b.base === 'object' ? /** @type {Record<string, number>} */ (b.base) : {}
    mind.mind.personality.confirm(base)
    return { ok: true, message: '确认好了：这就是她本来的样子' }
  })

  mroute('/mind/traits/infer', async (mind) => {
    try {
      const r = await mind.inferTraits({ force: true })
      return r ? { ok: true, inferred: r, message: '推好了，看看像不像她，再确认' } : { ok: false, message: '没推出来（人格卡是空的，或者模型没接上）' }
    } catch (error) {
      return { ok: false, message: '没推出来：' + (error instanceof Error ? error.message : String(error)) }
    }
  })

  mroute('/mind/traits/alerts/read', (mind) => {
    mind.mind.personality.readAlerts()
    return { ok: true }
  })
}
