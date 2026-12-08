import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMind } from '../src/mind/index.js'

const OWNER = 'qq:10000001'
const FRIEND = 'qq:50000005'
const OTHER = 'qq:60000006'
const WIN = 'qq:private:50000005'

function makeMind(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p0-ownerfields-'))
  let nowAt = 1_700_000_000_000
  const m = createMind({
    dir,
    now: () => nowAt,
    isOwner: (id) => id === OWNER,
  })
  t.after(() => {
    m.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { m, advance: (ms) => { nowAt += ms } }
}

test('ownerFields：手填人物字段受保护，自动 observe 与夜间衰减不再覆盖；清空后交还自动整理', (t) => {
  const { m, advance } = makeMind(t)

  const edited = m.relations.edit(FRIEND, {
    call: '阿五',
    callMe: '小鱼',
    note: '帮大忙的好友',
    closeness: 0.9,
    liking: 0.88,
    topics: ['摄影'],
  })
  assert.deepEqual(new Set(edited.ownerFields), new Set(['call', 'callMe', 'note', 'closeness', 'liking', 'topics']))
  assert.equal(edited.rel.call, '阿五')
  assert.equal(edited.rel.callMe, '小鱼')
  assert.equal(edited.tom.note, '帮大忙的好友')
  assert.equal(edited.rel.closeness, 0.9)
  assert.equal(edited.rel.liking, 0.88)

  // 自动 observe 试图改称呼、分数、话题：受 ownerFields 保护的字段保持原值
  m.relations.observe({
    rel: [{
      who: FRIEND,
      d: { close: -0.9, like: -0.9, respect: 0.5 },
      call: '路人甲',
      callMe: '机器人',
      joke: '另一个梗',
    }],
  }, {
    window: WIN,
    rows: [{ id: 'r1', dir: 'in', who: FRIEND, text: '你好呀', at: Date.now() }],
  })

  const afterObserve = m.relations.get(FRIEND)
  assert.equal(afterObserve.rel.call, '阿五')
  assert.equal(afterObserve.rel.callMe, '小鱼')
  assert.equal(afterObserve.rel.closeness, 0.9)
  assert.equal(afterObserve.rel.liking, 0.88)
  assert.deepEqual(afterObserve.rel.topics.map((x) => x.text), ['摄影'])
  assert.ok(afterObserve.rel.respect > 0.5, '未手填的字段仍正常自动更新')

  // 夜间久未联系衰减：手填的 closeness 不被降掉
  advance(60 * 86400_000)
  m.relations.nightly()
  assert.equal(m.relations.get(FRIEND).rel.closeness, 0.9)

  // 清空 call / note / closeness / topics：移出 ownerFields，交还自动整理
  const cleared = m.relations.edit(FRIEND, { call: '', note: '', closeness: null, topics: [] })
  assert.deepEqual(new Set(cleared.ownerFields), new Set(['callMe', 'liking']))
  assert.equal(cleared.rel.call, '')
  assert.equal(cleared.tom.note, '')

  m.relations.observe({
    rel: [{
      who: FRIEND,
      d: { close: -0.8 },
      call: '老五',
      callMe: '喂',
      joke: '新梗',
    }],
  }, {
    window: WIN,
    rows: [{ id: 'r2', dir: 'in', who: FRIEND, text: '在吗', at: Date.now() }],
  })
  const afterClear = m.relations.get(FRIEND)
  assert.equal(afterClear.rel.call, '老五', '清空的字段已交还自动更新')
  assert.equal(afterClear.rel.callMe, '小鱼', '仍锁定的字段继续受保护')
  assert.ok(afterClear.rel.closeness < 0.9, '解除锁定的 closeness 恢复自动变化')
  assert.deepEqual(afterClear.rel.topics.map((x) => x.text), ['新梗'])

  // 列表接口也保留 note 与 ownerFields，不会显示成空或丢掉锁定状态
  const listed = m.relations.list().find((x) => x.id === FRIEND)
  assert.ok(listed.ownerFields.includes('callMe'))
})

test('linkPerson：合并账号时保留源账号的 ownerFields', (t) => {
  const { m } = makeMind(t)
  m.relations.edit(OTHER, { note: '工作微信同一个人', call: '小六' })
  const res = m.linkPerson(OTHER, FRIEND)
  assert.equal(res.ok, true)
  const merged = m.relations.get(FRIEND)
  assert.ok(merged.ownerFields.includes('note'))
  assert.ok(merged.ownerFields.includes('call'))
  assert.equal(merged.rel.call, '小六')
  assert.equal(merged.tom.note, '工作微信同一个人')
})
