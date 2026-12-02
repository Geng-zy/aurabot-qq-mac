import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createMindAdapter } from '../src/mind-adapter/index.js'

const T0 = Date.UTC(2026, 11, 2, 10, 0, 0)

function makeAdapter(extra = {}) {
  let now = T0
  const delivered = []
  const cfg = {
    enabled: true,
    dryRun: false,
    ownerQQ: '1',
    allow: { private: ['2', '3'], groups: ['9'] },
    platforms: { qq: { enabled: true, ownerQQ: '1', allow: { private: ['2', '3'], groups: ['9'] } } },
  }
  const a = createMindAdapter({
    memoryDb: true,
    getConfig: () => cfg,
    now: () => now,
    deliverReminder: async (r) => {
      delivered.push(r)
      return true
    },
    ...extra,
  })
  return { a, delivered, setNow: (t) => { now = t }, getNow: () => now }
}

test('set_reminder 设定相对/绝对提醒时间并在到点时触发投递，同时拒绝过去或超上限时间', async (t) => {
  const { a, delivered, setNow } = makeAdapter()
  t.after(() => a.close())

  const ownerChat = { chatId: 'private:1', kind: 'private', userId: '1' }
  const rTools = Object.fromEntries(a.reminderTools({ chat: ownerChat, ownerTurn: true }).map((x) => [x.name, x]))
  assert.ok(rTools.set_reminder)
  assert.ok(rTools.close_reminder)

  // 非法过去时间与超长跨度（> 365 天）拦截
  const past = await rTools.set_reminder.execute({ text: '吃药', at: '2020-01-01 09:00' })
  assert.equal(past.ok, false)
  const tooFar = await rTools.set_reminder.execute({ text: '明年今天', delayMinutes: 400 * 24 * 60 })
  assert.equal(tooFar.ok, false)

  // 正常设定 10 分钟后提醒
  const ok = await rTools.set_reminder.execute({ text: '记得喝水', at: '+10m' })
  assert.equal(ok.ok, true)
  assert.ok(ok.id)

  // 未到点不投递
  assert.equal(await a.checkPromises(), 0)
  assert.equal(delivered.length, 0)

  // 推进 11 分钟后经 reminders.js 到点投递到管理员私聊
  setNow(T0 + 11 * 60_000)
  assert.equal(await a.checkPromises(), 1)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].chatId, 'private:1')
  assert.match(delivered[0].text, /喝水/)
})

test('close_reminder 按 ID / 关键词取消并查询待触发列表', async (t) => {
  const { a, delivered, setNow } = makeAdapter()
  t.after(() => a.close())
  const ownerChat = { chatId: 'private:1', kind: 'private', userId: '1' }
  const rTools = Object.fromEntries(a.reminderTools({ chat: ownerChat, ownerTurn: true }).map((x) => [x.name, x]))

  const r1 = await rTools.set_reminder.execute({ text: '下午开项目周会', at: '+30m' })
  const r2 = await rTools.set_reminder.execute({ text: '晚上取快递', at: '+60m' })
  assert.equal(r1.ok, true)
  assert.equal(r2.ok, true)

  // 查询待触发列表
  const listed = await rTools.close_reminder.execute({ list: true })
  assert.equal(listed.ok, true)
  assert.match(listed.message, /项目周会/)
  assert.match(listed.message, /取快递/)

  // 关键词关闭
  const closed = await rTools.close_reminder.execute({ what: '项目周会' })
  assert.equal(closed.ok, true)
  assert.match(closed.message, /已取消|放下/)

  // 到点后仅未取消的那条触发
  setNow(T0 + 65 * 60_000)
  assert.equal(await a.checkPromises(), 1)
  assert.equal(delivered.length, 1)
  assert.match(delivered[0].text, /快递/)
})

test('越权隔离：禁止跨人/跨群设置提醒、禁止未授权目标且不能越权查看/取消他人提醒', async (t) => {
  const { a } = makeAdapter()
  t.after(() => a.close())

  const ownerChat = { chatId: 'private:1', kind: 'private', userId: '1' }
  const otherChat = { chatId: 'private:2', kind: 'private', userId: '2' }
  const unallowedChat = { chatId: 'private:999', kind: 'private', userId: '999' }
  const groupChat = { chatId: 'group:9', kind: 'group', groupId: '9', userId: '2' }

  const ownerTools = Object.fromEntries(a.reminderTools({ chat: ownerChat, ownerTurn: true }).map((x) => [x.name, x]))
  const otherTools = Object.fromEntries(a.reminderTools({ chat: otherChat, ownerTurn: false }).map((x) => [x.name, x]))
  const unallowedTools = Object.fromEntries(a.reminderTools({ chat: unallowedChat, ownerTurn: false }).map((x) => [x.name, x]))
  const groupTools = Object.fromEntries(a.reminderTools({ chat: groupChat, ownerTurn: false }).map((x) => [x.name, x]))

  // 管理员先设一条私有提醒
  const ownerRem = await ownerTools.set_reminder.execute({ text: '核对财务密钥', at: '+20m' })
  assert.equal(ownerRem.ok, true)

  // 管理员也不能对群或未白名单陌生人投递提醒
  const toGroup = await ownerTools.set_reminder.execute({ text: '群公告', at: '+15m', targetChat: 'qq:group:9' })
  assert.equal(toGroup.ok, false)
  const toStranger = await ownerTools.set_reminder.execute({ text: '嗨', at: '+15m', targetChat: 'qq:private:999' })
  assert.equal(toStranger.ok, false)

  // 白名单成员不能跨人指定发给管理员或别人，也不能关闭管理员的提醒
  const spoof = await otherTools.set_reminder.execute({ text: '假通知', at: '+15m', targetChat: 'qq:private:1' })
  assert.equal(spoof.ok, false)
  const steal = await otherTools.close_reminder.execute({ what: ownerRem.id })
  assert.equal(steal.ok, false)
  const spy = await otherTools.close_reminder.execute({ list: true })
  assert.doesNotMatch(spy.message, /财务密钥/)

  // 未授权私聊与普通群友完全不可设提醒
  assert.equal((await unallowedTools.set_reminder.execute({ text: 'test', at: '+15m' })).ok, false)
  assert.equal((await groupTools.set_reminder.execute({ text: 'test', at: '+15m' })).ok, false)

  // 每个会话待触发上限保护（最多 10 条）
  for (let i = 0; i < 10; i++) {
    const r = await otherTools.set_reminder.execute({ text: `事项${i}`, at: `+${i + 5}m` })
    assert.equal(r.ok, true)
  }
  const over = await otherTools.set_reminder.execute({ text: '第11条', at: '+40m' })
  assert.equal(over.ok, false)
})

test('pendingReminderRows 通过 SQL 全量查询未到期提醒，不被 200 条普通 intention 截断', async (t) => {
  const { a } = makeAdapter()
  t.after(() => a.close())

  const ownerChat = { chatId: 'private:1', kind: 'private', userId: '1' }
  const ownerTools = Object.fromEntries(a.reminderTools({ chat: ownerChat, ownerTurn: true }).map((x) => [x.name, x]))
  const rem = await ownerTools.set_reminder.execute({ text: '别忘了跨季体检', at: '+60m' })
  assert.equal(rem.ok, true)

  // 写入 210 条晚于该提醒的已完成/无 due 普通 intention，验证列表仍可稳定查出旧的待触发提醒
  for (let i = 0; i < 210; i++) {
    a.mind.memory.insert({
      at: T0 + 1000 + i,
      window: 'qq:private:1',
      gist: `已完成打算 ${i}`,
      kind: 'intention',
      about: 'qq:1',
      extra: { done: 1 },
    })
  }
  const listed = await ownerTools.close_reminder.execute({ list: true })
  assert.equal(listed.ok, true)
  assert.ok(listed.items.some((it) => it.id === rem.id))
})
