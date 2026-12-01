// /aurabot/api/host/tools 与 /aurabot/api/host/mount-plan：只读取证接口，不改任何宿主状态。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHostRoutes } from '../src/features/host-routes.js'

function mount(ctx) {
  const routes = new Map()
  registerHostRoutes({ route: (path, fn) => routes.set(path, fn), ctx })
  return routes
}

test('/host/tools：返回全局探测结果', async () => {
  const routes = mount({ tools: { view: () => ({ restrictableNames: new Set(['bash', 'read', 'other']) }) } })
  const r = await routes.get('/host/tools')()
  assert.equal(r.ok, true)
  assert.equal(r.probe.view, 'ok')
  assert.deepEqual(r.probe.restrictableNames, ['bash', 'other', 'read'])
})

test('/host/tools：宿主没有 tools 服务时降级为 view=none，不抛错', async () => {
  const routes = mount({})
  const r = await routes.get('/host/tools')()
  assert.equal(r.ok, true)
  assert.equal(r.probe.view, 'none')
})

test('/host/tools：宿主没注入 tools 时捕获异常并如实报 none', async () => {
  const boom = { get tools() { throw new Error('cannot get property "tools" without inject') } }
  const r = await mount(boom).get('/host/tools')()
  assert.equal(r.ok, true)
  assert.equal(r.probe.view, 'none')
  assert.match(r.probe.error, /without inject/)
})

test('/host/mount-plan：群聊不豁免、管理员私聊 full 豁免（只读，不改任何状态）', async () => {
  const routes = new Map()
  registerHostRoutes({
    route: (path, fn) => routes.set(path, fn),
    ctx: {},
    getConfig: () => ({ ownerQQ: '10000001', allow: { private: ['10000001'], groups: ['555'] }, group: { level: 'chat' } }),
  })
  const plan = routes.get('/host/mount-plan')
  const group = await plan({ url: '/host/mount-plan?chat=qq:group:555&level=chat' })
  assert.equal(group.ok, true)
  assert.equal(group.chat.kind, 'group')
  assert.equal(group.plan.ownerMaintenance, false)

  // 管理员私聊 full：字段要从 chatId 还原出来，否则 levelFor 会把管理员本人也判成没权限
  const owner = await plan({ url: '/host/mount-plan?chat=qq:private:10000001&level=full' })
  assert.equal(owner.chat.kind, 'private')
  assert.equal(owner.plan.ownerMaintenance, true, '私聊 owner + full + 配置 full 应当豁免')

  const bad = await plan({ url: '/host/mount-plan' })
  assert.equal(bad.ok, false)
})
