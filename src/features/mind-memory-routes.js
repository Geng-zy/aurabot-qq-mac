// @ts-check
// 心智面板接口：记忆查询、关联、删除、加强、隐私标记与限定分享。

import { LEGACY_PLATFORM, normChat, parseChat } from '../channels/index.js'
import { createMindRoute } from '../panel/route-kit.js'

/**
 * @typedef {import('node:http').IncomingMessage} IncomingMessage
 * @typedef {(path: string, handler: (req?: IncomingMessage) => Promise<unknown> | unknown) => void} RouteRegistrar
 * @typedef {{
 *   mind: {
 *     status: () => unknown,
 *     budget: { spent: () => unknown },
 *     _store: { get: (key: string, fallback: unknown) => unknown[] },
 *     memory: {
 *       pendingWindows: () => unknown[],
 *       vectorProgress: () => Record<string, unknown>,
 *       list: (opts: Record<string, unknown>) => unknown[],
 *       counts: () => unknown,
 *       sourceCounts: (status: string) => unknown,
 *       related: (id: string) => unknown,
 *       deleteEpisode: (id: string) => boolean,
 *       boost: (id: string) => boolean,
 *       setPrivateOnly: (id: string, enabled: boolean) => boolean,
 *       shareEpisode: (id: string, opts: { text: unknown, audience: string }) => unknown,
 *       revokeShare: (id: string) => boolean,
 *     },
 *     inner: { deferredCount: () => number },
 *   },
 *   embeddingStatus: () => Record<string, unknown>,
 *   invalidateMemory: () => void,
 * }} MindMemoryAdapter
 */

/**
 * 注册心智记忆组面板路由。
 * @param {{
 *   route: RouteRegistrar,
 *   readBody: (req: IncomingMessage) => Promise<Record<string, unknown>>,
 *   query: (req: IncomingMessage) => Record<string, string>,
 *   getMind: () => MindMemoryAdapter | null | undefined,
 * }} deps
 */
export function registerMindMemoryRoutes({ route, readBody, query, getMind }) {
  const mroute = createMindRoute(route, getMind)

  mroute('/mind/state', (mind) => {
    const m = mind.mind
    return {
      ok: true,
      status: m.status(),
      usage: m.budget.spent(),
      sleep: m._store.get('sleep.lastReport', null),
      dreams: m._store.get('dreams.log', []).slice(0, 10),
      pending: m.memory.pendingWindows().length,
      deferredThoughts: m.inner.deferredCount(),
    }
  })

  mroute('/mind/vectors', (mind) => ({
    ok: true,
    ...mind.mind.memory.vectorProgress(),
    ...mind.embeddingStatus(),
  }))

  mroute('/mind/memories', (mind, req) => {
    const qs = query(req)
    const status = ['live', 'archived'].includes(qs.status) ? qs.status : 'live'
    const limit = Math.max(1, Math.min(200, Math.trunc(Number(qs.limit)) || 200))
    const offset = Math.max(0, Math.min(1_000_000, Math.trunc(Number(qs.offset)) || 0))
    const memory = mind.mind.memory
    const items = memory.list({ status, kind: qs.kind || '', q: String(qs.q || '').slice(0, 100), limit: limit + 1, offset })
    return {
      ok: true,
      items: items.slice(0, limit),
      next: items.length > limit ? offset + limit : null,
      counts: memory.counts(),
      ...(offset ? {} : { sources: memory.sourceCounts(status) }),
    }
  })

  mroute('/mind/memory/related', (mind, req) => ({
    ok: true,
    items: mind.mind.memory.related(String(query(req).id || '').slice(0, 200)),
  }))

  mroute('/mind/memory/delete', async (mind, req) => {
    const b = await readBody(req)
    const deleted = mind.mind.memory.deleteEpisode(String(b.id || ''))
    if (deleted) mind.invalidateMemory()
    return deleted ? { ok: true, message: '已删除。有关的记忆、人格证据和故事会随之删除或重算。' } : { ok: false, message: '没有这条' }
  })

  mroute('/mind/memory/boost', async (mind, req) => {
    const b = await readBody(req)
    return mind.mind.memory.boost(String(b.id || '')) ? { ok: true, message: '加强了，她会记得更牢' } : { ok: false, message: '没有这条' }
  })

  mroute('/mind/memory/private', async (mind, req) => {
    const b = await readBody(req)
    const ok = mind.mind.memory.setPrivateOnly(String(b.id || ''), b.enabled === true)
    if (ok) mind.invalidateMemory()
    return { ok, message: ok ? (b.enabled ? '仅在与你的私聊中使用' : '已取消手动限制') : '没有这条记忆' }
  })

  mroute('/mind/memory/share', async (mind, req) => {
    if (req.method !== 'POST') return { ok: false, message: '请在记忆面板操作' }
    const b = await readBody(req)
    const target = parseChat(b.audience)
    if (!target || (target.platform === LEGACY_PLATFORM && !/^\d+$/.test(target.id))) return { ok: false, message: '群号或账号格式不正确' }
    const id = mind.mind.memory.shareEpisode(String(b.id || ''), { text: b.text, audience: normChat(b.audience) })
    mind.invalidateMemory()
    return { ok: true, id, message: '已保存。这段内容可以在指定会话里提起。' }
  })

  mroute('/mind/memory/share/revoke', async (mind, req) => {
    if (req.method !== 'POST') return { ok: false, message: '请在记忆面板操作' }
    const b = await readBody(req)
    const ok = mind.mind.memory.revokeShare(String(b.id || ''))
    if (ok) mind.invalidateMemory()
    return { ok, message: ok ? '已撤回分享' : '没有这个分享' }
  })
}
