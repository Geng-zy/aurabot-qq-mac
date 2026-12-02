import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createMindAdapter } from '../src/mind-adapter/index.js'

const T0 = Date.UTC(2026, 11, 2, 12, 0, 0)

function makeAdapter(extra = {}) {
  let now = T0
  const cfg = {
    enabled: true,
    dryRun: false,
    ownerQQ: '1',
    allow: { private: ['2', 'tg:100'], groups: [] },
    platforms: {
      qq: { enabled: true, ownerQQ: '1', allow: { private: ['2'], groups: [] } },
      telegram: { enabled: true, ownerQQ: 'tg_owner', allow: { private: ['100'], groups: [] } },
    },
  }
  const a = createMindAdapter({
    memoryDb: true,
    getConfig: () => cfg,
    now: () => now,
    ...extra,
  })
  return { a, setNow: (t) => { now = t } }
}

test('unlinkPerson 支持事务安全解绑非管理员关联，同时拒绝拆离核心管理员主 ID', async (t) => {
  const { a } = makeAdapter()
  t.after(() => a.close())

  a.mind.notePerson('qq:2', { name: '小北' })
  a.mind.notePerson('telegram:100', { name: 'North' })
  const merged = a.mind.linkPerson('telegram:100', 'qq:2')
  assert.equal(merged.ok, true)
  assert.deepEqual(a.mind.idsOf('qq:2').sort(), ['qq:2', 'telegram:100'])

  const unlinked = a.mind.unlinkPerson('telegram:100')
  assert.equal(unlinked.ok, true)
  assert.equal(unlinked.main, 'qq:2')
  assert.deepEqual(a.mind.idsOf('qq:2'), ['qq:2'])
  assert.equal(a.mind.canon('telegram:100'), 'telegram:100')

  // 不允许解绑主管理员自身，也不允许解绑未关联账号
  assert.equal(a.mind.unlinkPerson('qq:1').ok, false)
  assert.equal(a.mind.unlinkPerson('qq:999').ok, false)
})

test('高熵绑定码：短时效、一次性消费、防暴力破解限流、防普通用户越权接管管理员身份', async (t) => {
  const { a, setNow } = makeAdapter()
  t.after(() => a.close())

  a.mind.notePerson('qq:1', { name: '管理员' })
  a.mind.notePerson('qq:2', { name: '小北' })
  a.mind.notePerson('telegram:200', { name: 'NorthTG' })
  a.mind.notePerson('telegram:attacker', { name: 'Attacker' })

  // 管理员签发高熵绑定码（仅管理员批准才可连到管理员身上）
  const issuedOwner = a.crossIdentity.issueBindCode({ personId: 'qq:1', ownerApproved: true })
  assert.equal(issuedOwner.ok, true)
  assert.ok(issuedOwner.code.length >= 12)

  // 普通用户签发给自己的绑定码（不能设为 ownerApproved）
  const issuedMember = a.crossIdentity.issueBindCode({ personId: 'qq:2', ownerApproved: false })
  assert.equal(issuedMember.ok, true)

  // 正常兑换绑定：telegram:200 绑入 qq:2
  const redeemed = a.crossIdentity.redeemBindCode({ code: issuedMember.code, redeemerPersonId: 'telegram:200' })
  assert.equal(redeemed.ok, true)
  assert.equal(redeemed.main, 'qq:2')
  assert.equal(a.mind.canon('telegram:200'), 'qq:2')

  // 一次性消费：重复使用同一绑定码失败
  const reuse = a.crossIdentity.redeemBindCode({ code: issuedMember.code, redeemerPersonId: 'telegram:200' })
  assert.equal(reuse.ok, false)

  // 未经管理员批准的绑定码即使 target 为 qq:1 也必须拒绝
  const fakeOwnerCode = a.crossIdentity.issueBindCode({ personId: 'qq:1', ownerApproved: false })
  const hijack = a.crossIdentity.redeemBindCode({ code: fakeOwnerCode.code, redeemerPersonId: 'telegram:attacker' })
  assert.equal(hijack.ok, false)
  assert.equal(a.mind.canon('telegram:attacker'), 'telegram:attacker')

  // 防暴力破解限流：同一来源连续输错 5 次锁定
  for (let i = 0; i < 5; i++) {
    const miss = a.crossIdentity.redeemBindCode({ code: `WRONG-CODE-${i}`, redeemerPersonId: 'telegram:attacker' })
    assert.equal(miss.ok, false)
  }
  const locked = a.crossIdentity.redeemBindCode({ code: issuedOwner.code, redeemerPersonId: 'telegram:attacker' })
  assert.equal(locked.ok, false)
  assert.match(locked.message, /频繁|锁定|稍后/)

  // 超时过期
  const expiring = a.crossIdentity.issueBindCode({ personId: 'qq:2', ttlMs: 10_000 })
  setNow(T0 + 15_000)
  const expired = a.crossIdentity.redeemBindCode({ code: expiring.code, redeemerPersonId: 'telegram:300' })
  assert.equal(expired.ok, false)
})

test('首次跨平台私聊交接摘要（handover）与人格记忆继承（memory-inherit）', async (t) => {
  const { a } = makeAdapter()
  t.after(() => a.close())

  a.mind.notePerson('qq:2', { name: '小北' })
  a.mind.relations.edit('qq:2', { trust: 0.78, closeness: 0.72, call: '北北' })
  await a.mind.memory.remember({ text: '小北平时最喜欢喝冰美式咖啡', window: 'qq:private:2' })
  a.mind.linkPerson('telegram:100', 'qq:2')

  const inherited = a.crossIdentity.memoryInherit('telegram:100', { targetWindow: 'telegram:private:100' })
  assert.equal(inherited.canonId, 'qq:2')
  assert.equal(inherited.name, '小北')
  assert.ok(inherited.linkedIds.includes('telegram:100'))
  assert.ok(inherited.memories.some((m) => m.gist.includes('冰美式')))

  // 首次在 telegram:private:100 对话，beforeTurn + contextFor 注入跨平台交接摘要，且同一平台第二次不再重复输出交接横幅
  await a.beforeTurn({ chatId: 'telegram:private:100', kind: 'private', userId: '100' }, '我换到 Telegram 找你聊啦', ['100'])
  const ctxFirst = a.contextFor({ chat: { chatId: 'telegram:private:100', kind: 'private', userId: '100' } })
  assert.match(ctxFirst, /跨平台初次交接/)
  assert.match(ctxFirst, /小北/)

  await a.beforeTurn({ chatId: 'telegram:private:100', kind: 'private', userId: '100' }, '今天忙什么呢', ['100'])
  const ctxSecond = a.contextFor({ chat: { chatId: 'telegram:private:100', kind: 'private', userId: '100' } })
  assert.doesNotMatch(ctxSecond, /跨平台初次交接/)
})

test('unlinkPerson 清理未归一旧前缀别名，且 memoryInherit 严格遵守 secret / audienceOnly 隔离', async (t) => {
  const { a } = makeAdapter()
  t.after(() => a.close())

  a.mind.notePerson('qq:2', { name: '小北' })
  a.mind.linkPerson('3', 'qq:2')
  const linked = a.mind.person('qq:2')
  assert.ok(linked?.ids?.includes('3'))
  const unlinked = a.mind.unlinkPerson('qq:3')
  assert.equal(unlinked.ok, true)
  const after = a.mind.person('qq:2')
  assert.equal((after?.ids || []).some((id) => id === '3' || id === 'qq:3'), false)

  // secret / audienceOnly 经历不能通过跨平台同主体私聊交接泄漏
  a.mind.linkPerson('telegram:100', 'qq:2')
  a.mind.memory.insert({
    at: T0,
    window: 'qq:private:2',
    gist: '高度私密的保密约定',
    kind: 'fact',
    about: 'qq:2',
    extra: { secret: true },
  })
  a.mind.memory.insert({
    at: T0 + 1,
    window: 'qq:private:2',
    gist: '仅当前会话可见的观众约束',
    kind: 'fact',
    about: 'qq:2',
    extra: { audienceOnly: true },
  })
  const view = a.crossIdentity.memoryInherit('telegram:100', { targetWindow: 'telegram:private:100' })
  assert.equal(view.memories.some((m) => m.gist.includes('保密约定') || m.gist.includes('观众约束')), false)
})
