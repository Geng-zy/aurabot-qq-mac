// 心智组的面板接口：记忆、设置、她现在、关系、人格与自我，共 5 组端点。
// 合并原因：这 5 个文件各自只有 46–124 行，都只被 src/host/routes.js 引用一次，
// 拆开只是把「同一块领域」切碎（审计 features 区 5 条 merge）。注册顺序与原 routes.js 保持一致，
// 路由表由 test/host-routes.test.js + test/fixtures/host-routes.json 锁住。

import { LEGACY_PLATFORM, normChat, parseChat } from '../channels/index.js'
import { MIND_OFF } from '../panel/route-kit.js'

export function registerMindMemoryRoutes({ route, readBody, query, getMind }) {

  route('/mind/state', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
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

  route('/mind/vectors', async () => {
    const mind = getMind()
    return mind ? { ok: true, ...mind.mind.memory.vectorProgress(), ...mind.embeddingStatus() } : MIND_OFF
  })

  route('/mind/memories', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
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

  route('/mind/memory/related', async (req) => {
    const mind = getMind()
    return mind ? { ok: true, items: mind.mind.memory.related(String(query(req).id || '').slice(0, 200)) } : MIND_OFF
  })

  route('/mind/memory/delete', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    const deleted = mind.mind.memory.deleteEpisode(String(b.id || ''))
    if (deleted) mind.invalidateMemory()
    return deleted ? { ok: true, message: '已删除。有关的记忆、人格证据和故事会随之删除或重算。' } : { ok: false, message: '没有这条' }
  })

  route('/mind/memory/boost', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    return mind.mind.memory.boost(String(b.id || '')) ? { ok: true, message: '加强了，她会记得更牢' } : { ok: false, message: '没有这条' }
  })

  route('/mind/memory/private', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    const ok = mind.mind.memory.setPrivateOnly(String(b.id || ''), b.enabled === true)
    if (ok) mind.invalidateMemory()
    return { ok, message: ok ? (b.enabled ? '仅在与你的私聊中使用' : '已取消手动限制') : '没有这条记忆' }
  })

  route('/mind/memory/share', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    if (req.method !== 'POST') return { ok: false, message: '请在记忆面板操作' }
    const b = await readBody(req)
    const target = parseChat(b.audience)
    if (!target || (target.platform === LEGACY_PLATFORM && !/^\d+$/.test(target.id))) return { ok: false, message: '群号或账号格式不正确' }
    const id = mind.mind.memory.shareEpisode(String(b.id || ''), { text: b.text, audience: normChat(b.audience) })
    mind.invalidateMemory()
    return { ok: true, id, message: '已保存。这段内容可以在指定会话里提起。' }
  })

  route('/mind/memory/share/revoke', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    if (req.method !== 'POST') return { ok: false, message: '请在记忆面板操作' }
    const b = await readBody(req)
    const ok = mind.mind.memory.revokeShare(String(b.id || ''))
    if (ok) mind.invalidateMemory()
    return { ok, message: ok ? '已撤回分享' : '没有这个分享' }
  })
}


// 心智设置：读取、保存、重置和立即整理；向量 Key 跟端点绑定。

export function registerMindSettingsRoutes({ route, readBody, getMind, getConfig, clearEmbedKey }) {
  const norm = (v) => String(v || '').replace(/\/+$/, '')

  route('/mind/settings', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const { GROUPS, PARAMS } = await import('../mind/params.js')
    return { ok: true, groups: GROUPS, params: PARAMS, values: mind.mind.settings(), saved: mind.mind.savedSettings() }
  })

  route('/mind/settings/save', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    try {
      const beforeUrl = norm(mind.mind.setting('memory.embedUrl'))
      const changed = mind.mind.updateSettings(b.patch || {}, 'owner')
      const afterUrl = norm(mind.mind.setting('memory.embedUrl'))
      if (beforeUrl !== afterUrl && getConfig().mind?.embedKey) clearEmbedKey()
      return { ok: true, changed, values: mind.mind.settings(), saved: mind.mind.savedSettings() }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })

  route('/mind/settings/reset', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    const beforeUrl = norm(mind.mind.setting('memory.embedUrl'))
    mind.mind.resetSetting(String(b.key || ''))
    const afterUrl = norm(mind.mind.setting('memory.embedUrl'))
    if (beforeUrl !== afterUrl && getConfig().mind?.embedKey) clearEmbedKey()
    return { ok: true, values: mind.mind.settings(), saved: mind.mind.savedSettings() }
  })

  route('/mind/sleep', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const report = await mind.mind.sleep()
    return { ok: true, report, message: '整理完了' }
  })
}


// 心智实时状态、投喂、睡眠和内心活动。

export function registerMindLiveRoutes({ route, readBody, getMind, getConfig, shortRef, localInstaller }) {

  route('/mind/now', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const f = mind.mind.feeling()
    const cfgNow = mind.mind.settings()
    return {
      ok: true,
      body: f.body,
      mood: f.mood,
      emotions: f.emotions.map((e) => ({
        name: e.name,
        intensity: e.intensity,
        target: e.target,
        targetName: e.target ? (mind.mind.isOwner(e.target) ? '管理员' : mind.mind.person(e.target)?.name || shortRef(e.target)) : '',
        why: e.why,
        source: e.source,
        hidden: e.hidden,
        at: e.at,
      })),
      history: mind.mind.emotion.history(30),
      hunger: cfgNow['body.hunger'],
      feedOnlyByOwner: cfgNow['body.feedOnlyByOwner'],
      now: mind.mind.nowText(),
      ownerQQ: String(getConfig().ownerQQ || ''),
    }
  })

  route('/mind/feed', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    if (!String(b.food || '').trim()) return { ok: false, message: '填一个吃的' }
    return mind.feed(String(b.food), String(getConfig().ownerQQ || ''), '')
  })

  route('/mind/wake', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const ev = mind.wakeUp(String(getConfig().ownerQQ || ''))
    return ev ? { ok: true, message: `叫醒了（睡了 ${ev.hours.toFixed(1)} 小时）` } : { ok: false, message: '她没在睡' }
  })

  route('/mind/sleepnow', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    return mind.mind.body.sleepNow() ? { ok: true, message: '让她睡了' } : { ok: false, message: '她已经在睡了' }
  })

  route('/mind/inner', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const m = mind.mind
    const f = m.feeling()
    return {
      ok: true,
      diary: m.inner.diary(80),
      timezone: m.identity().timezone,
      boredom: m.inner.boredom(),
      motivation: m.motivation.state(f.body),
      motives: m.motivation.motives({ body: f.body, mood: f.mood, boredom: m.inner.boredom() }),
      actThreshold: m.setting('motivation.actThreshold'),
      outreach: m._store.get('outreach', { pending: null, log: [] }),
      grants: m._store.get('grants', { requests: [], granted: {} }),
      local: { ...mind.local.status(), install: localInstaller.status() },
      usage: m.budget.spent(),
    }
  })
}


// 心智关系、遗忘/恢复、惦记事项、权限和本地小模型。

export function registerMindPeopleRoutes({
  route, readBody, getMind, getConfig: _getConfig, parsePerson, legacyPlatform, hub, log, localInstaller,
}) {

  route('/mind/want/close', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    return { ok: mind.mind.motivation.closeWant(String(b.id || ''), 'dropped') }
  })
  route('/mind/permission/decide', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    const r = mind.decide(Number(b.n), Boolean(b.yes), 'panel')
    return r ? { ok: true, message: r.granted ? '批准了' : '没批准' } : { ok: false, message: '这条已经处理过了' }
  })
  route('/mind/permission/revoke', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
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
    }).catch((error) => log.warn('本地小模型安装状态更新失败：', error.message))
    return { ok: true, message: '正在检查本地环境，只会下载安装缺少的部分。' }
  })
  route('/mind/local/install/status', async () => ({
    ...localInstaller.status(),
    ...(getMind() ? { local: getMind().local.status() } : {}),
  }))
  route('/mind/local/test', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const c = mind.local.check()
    if (!c.ok) return { ok: false, message: c.reason }
    const t0 = Date.now()
    const out = await mind.local.chat([{ role: 'user', content: '用一句话说说你现在在想什么。' }], { maxTokens: 60 })
    return out ? { ok: true, message: `能用（${((Date.now() - t0) / 1000).toFixed(1)} 秒）：${out.slice(0, 60)}` } : { ok: false, message: '没跑起来：' + (mind.local.status().lastError || '原因不明') }
  })
  route('/mind/act', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    const r = await mind.runAction(String(b.id || ''))
    return { ok: Boolean(r?.ok), message: r?.summary || (r?.ok ? '做完了' : '没做成') }
  })

  route('/mind/people', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const { exclusive, sexualDesire } = mind.mind.identity()
    return { ok: true, list: mind.mind.relations.list(), groups: mind.mind.relations.groups().map((g) => ({ ...g, name: hub?.groupNames?.get?.(String(g.id)) || '' })), exclusive, passionEnabled: sexualDesire }
  })
  route('/mind/people/forget', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    const person = parsePerson(b.id)
    if (!person || (person.platform === legacyPlatform && !/^\d+$/.test(person.id))) return { ok: false, message: '要忘掉谁？' }
    if (b.confirm !== true && b.mode === 'delete') return { ok: false, message: '要再确认一次' }
    const id = `${person.platform}:${person.id}`
    const r = mind.forgetPerson(id, String(b.mode || ''), { clear: b.clear === true })
    if (r.ok) log.info(`关系：${id} → ${b.mode}${b.clear ? '（清掉以前的）' : ''}`)
    return r
  })
  route('/mind/followups', async () => (getMind() ? { ok: true, list: getMind().mind.memory.followups() } : MIND_OFF))
  route('/mind/followups/close', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    return mind.mind.memory.closeFollowup(String((await readBody(req)).id || ''), 'owner') ? { ok: true, message: '好，不问了' } : { ok: false, message: '没有这件事' }
  })
  route('/mind/people/graph', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const graph = await (mind.mind.peopleGraphAsync ? mind.mind.peopleGraphAsync() : mind.mind.peopleGraph())
    return { ok: true, ...graph, self: mind.mind.identity().name || '她' }
  })
  route('/mind/people/forgotten', async () => (getMind() ? { ok: true, list: getMind().mind.forgottenList() } : MIND_OFF))
  route('/mind/people/restore', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    return mind.restorePerson((await readBody(req)).id)
  })
  route('/mind/people/edit', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    if (!b.id) return { ok: false, message: '要改谁？' }
    const g = mind.mind.relations.edit(String(b.id), b.patch || {})
    return { ok: true, person: g, message: '改好了' }
  })
}


// 心智自我、版本和性格路由。

export function registerMindSelfRoutes({ route, readBody, query, getMind, getConfig, readPersona, savePersona }) {

  route('/mind/self', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const m = mind.mind
    const ver = (kind, n) => m.listVersions(kind, n).map((v) => ({
      id: v.id, at: v.at, by: v.by, reason: v.reason, pinned: v.pinned,
      data: kind === 'persona' ? { name: v.data.name, nickname: v.data.nickname, chars: String(v.data.card || '').length, card: v.data.card } : v.data,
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

  route('/mind/self/change', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    return mind.changeSelf({ what: b.what, content: b.content, why: b.why || '管理员在面板里改的', trait: b.trait, dir: b.dir }, 'owner')
  })

  route('/mind/self/goal/drop', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    return { ok: mind.mind.self.dropGoal(String(b.text || '')) }
  })

  route('/mind/self/restore', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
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
      return { ok: false, message: error.message }
    }
  })

  route('/mind/version/pin', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    mind.mind.pinVersion(Number(b.id), b.pinned !== false)
    return { ok: true }
  })

  route('/mind/version/list', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const { kind, before } = query(req)
    if (!['persona', 'self', 'traits', 'habits'].includes(kind)) return { ok: false, message: '不认识的版本类别' }
    const cursor = Number(before)
    const versions = mind.mind.listVersions(kind, 51, Number.isSafeInteger(cursor) && cursor > 0 ? cursor : undefined)
    return { ok: true, items: versions.slice(0, 50).map(({ data: _data, ...meta }) => meta), hasMore: versions.length > 50 }
  })

  route('/mind/version/compare', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const { first, second } = query(req)
    const a = mind.mind.getVersion(first)
    const b = mind.mind.getVersion(second)
    return a && b && a.kind === b.kind ? { ok: true, versions: [a, b] } : { ok: false, message: '请选择同一类别的两个版本' }
  })

  route('/mind/version/delete', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    try {
      const n = b.id ? mind.mind.deleteVersion(b.id) : mind.mind.deleteVersions(String(b.kind), { from: Number(b.from), through: Number(b.through) })
      return { ok: true, message: `清理了 ${n} 个版本` }
    } catch (error) { return { ok: false, message: error.message } }
  })

  route('/mind/traits/confirm', async (req) => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    const b = await readBody(req)
    mind.mind.personality.confirm(b.base || {})
    return { ok: true, message: '确认好了：这就是她本来的样子' }
  })

  route('/mind/traits/infer', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    try {
      const r = await mind.inferTraits({ force: true })
      return r ? { ok: true, inferred: r, message: '推好了，看看像不像她，再确认' } : { ok: false, message: '没推出来（人格卡是空的，或者模型没接上）' }
    } catch (error) {
      return { ok: false, message: '没推出来：' + error.message }
    }
  })

  route('/mind/traits/alerts/read', async () => {
    const mind = getMind()
    if (!mind) return MIND_OFF
    mind.mind.personality.readAlerts()
    return { ok: true }
  })
}

/**
 * 心智组全部面板接口的统一入口（记忆 / 设置 / 她现在 / 关系 / 人格与自我）。
 * 顺序与拆分前 src/host/routes.js 的调用顺序一致：路由表顺序不变，fixture 才能逐条对上。
 */
export function registerMindRoutes(d) {
  registerMindMemoryRoutes({ route: d.route, readBody: d.readBody, query: d.query, getMind: d.getMind })
  registerMindSettingsRoutes({ route: d.route, readBody: d.readBody, getMind: d.getMind, getConfig: d.getConfig, clearEmbedKey: d.clearEmbedKey })
  registerMindLiveRoutes({ route: d.route, readBody: d.readBody, getMind: d.getMind, getConfig: d.getConfig, shortRef: d.shortRef, localInstaller: d.localInstaller })
  registerMindPeopleRoutes({
    route: d.route, readBody: d.readBody, getMind: d.getMind, getConfig: d.getConfig,
    parsePerson: d.parsePerson, legacyPlatform: d.legacyPlatform, hub: d.hub, log: d.log, localInstaller: d.localInstaller,
  })
  registerMindSelfRoutes({ route: d.route, readBody: d.readBody, query: d.query, getMind: d.getMind, getConfig: d.getConfig, readPersona: d.readPersona, savePersona: d.savePersona })
}
