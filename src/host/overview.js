// 面板概览聚合：把宿主状态压成一个 /state 响应。

import { readPendingRestart } from '../core/update.js'

/**
 * @typedef {{ cost?: { offPeakHolidays?: string[] }, bridge: { dshTools?: unknown, http?: unknown, token?: unknown } }} OverviewConfig
 * @param {{
 *   getConfig: () => OverviewConfig,
 *   version: string,
 *   apiVersion: string | number,
 *   dataDir?: string,
 *   homedir: () => string,
 *   publicConfig: (cfg: OverviewConfig) => unknown,
 *   qq: { status: () => Promise<unknown> },
 *   channels: { status: () => unknown },
 *   outbox: { status: () => unknown },
 *   hub: { stats: () => unknown, sessions: () => unknown, sessionHealth: () => unknown },
 *   nextChange: (now: Date, opts: { holidays: string[] }) => { at?: number } | null | undefined,
 *   isPeak: (now: Date, opts: { holidays: string[] }) => boolean,
 *   getMind: () => { mind: { feeling: () => { mood: { v: number, label: string }, body: { asleep?: boolean }, emotions: Array<{ name: string }> }, _store: { get: (k: string, d: unknown) => unknown }, budget: { spent: () => unknown }, status: () => { counts: unknown } } } | null | undefined,
 *   stickers: { library: () => { items: unknown[] } },
 *   use: (id: string) => { history?: () => unknown[], state?: () => unknown, edgeInstalled?: () => boolean, status?: () => unknown } | null | undefined,
 *   avatarInfo: () => unknown,
 *   workspaceDirOf: (cfg: OverviewConfig) => string,
 *   realWorkspace: (dir: string) => unknown,
 *   listPersonas: () => unknown,
 *   mods: { status: () => unknown },
 *   bridge: { deniedTools: () => unknown[] },
 *   ctx: { get?: (k: string) => unknown },
 * }} deps
 */
export function createOverview({
  getConfig, version, apiVersion, dataDir, homedir, publicConfig, qq, channels, outbox, hub,
  nextChange, isPeak, getMind, stickers, use, avatarInfo, workspaceDirOf, realWorkspace,
  listPersonas, mods, bridge, ctx,
}) {
  return async function overview() {
    const cfg = getConfig()
    const mind = getMind()
    const diary = use('diary')
    return {
      ok: true,
      version,
      apiVersion,
      pendingRestart: readPendingRestart(dataDir, version),
      home: homedir(),
      config: publicConfig(cfg),
      onebot: await qq.status(),
      channels: channels.status(),
      outbox: outbox.status(),
      stats: hub.stats(),
      offpeak: (() => {
        const now = new Date()
        const holidays = cfg.cost?.offPeakHolidays || []
        const next = nextChange(now, { holidays })
        return { peak: isPeak(now, { holidays }), next: next?.at || 0 }
      })(),
      mood: (() => {
        try {
          if (!mind) throw new Error('uninitialized')
          const f = mind.mind.feeling()
          return { value: Math.round((f.mood.v + 1) * 50), label: f.body.asleep ? '睡着了' : f.mood.label, reason: f.emotions[0] ? f.emotions[0].name : '', history: [] }
        } catch {
          return { value: 0, label: '心智核心没起来', reason: '', history: [] }
        }
      })(),
      stickers: { count: stickers.library().items.length },
      diary: { next: '', last: diary?.history?.()[0] || null },
      qzoneSocial: use('qzone-social')?.state?.() ?? null,
      mind: mind ? { sleep: mind.mind._store.get('sleep.lastReport', null), usage: mind.mind.budget.spent(), counts: mind.mind.status().counts } : null,
      avatar: avatarInfo(),
      voice: { edgeInstalled: use('voice')?.edgeInstalled?.() ?? false },
      song: use('song')?.status?.() ?? null,
      sessions: hub.sessions(),
      sessionHealth: hub.sessionHealth(),
      workspaceDir: workspaceDirOf(cfg),
      workspaceReal: realWorkspace(workspaceDirOf(cfg)),
      personas: listPersonas(),
      modules: mods.status(),
      bridge: { dshTools: cfg.bridge.dshTools, http: cfg.bridge.http, hasToken: Boolean(cfg.bridge.token), tools: bridge.deniedTools(), toolsService: Boolean(ctx.get?.('tools')) },
    }
  }
}
