import { test } from 'node:test'
import assert from 'node:assert/strict'
import mod, { groupPage, memberPage, pickParams, refusal } from '../src/channels/qq/features/qq-api/index.js'

const cfg = { enabled: true, dryRun: false, allow: { private: ['1'], groups: ['9'] } }
const group = { kind: 'group', groupId: '9', chatId: 'qq:group:9' }
const ownerChat = { kind: 'private', userId: '1', chatId: 'qq:private:1' }

test('get_group_member_list 保持当前群与管理员权限边界，并截留 offset 不传给网关', () => {
  const check = (chat, owner, params = { group_id: 9 }) => refusal({ action: 'get_group_member_list', params, cfg, owner, chat })
  assert.equal(check(group, false), '')
  assert.match(check(group, false, { group_id: 10 }), /当前这个群/)
  assert.match(check({ kind: 'private', userId: '2', chatId: 'qq:private:2' }, false), /当前这个群/)
  assert.equal(check(ownerChat, true), '')
  assert.match(check(group, true, {}), /缺参数 group_id/)
  assert.deepEqual(
    pickParams('get_group_member_list', { group_id: 9, no_cache: true, offset: 2, evil: 1 }),
    { group_id: 9, no_cache: true },
  )
})

test('memberPage 完整分页且保留 nickname_status，不裁剪半条成员 JSON', () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({
    user_id: i + 10000,
    nickname: '昵称'.repeat(50),
    card: '群名片'.repeat(50),
    role: 'member',
    nickname_status: 'loading',
    helper_wxid: 'private-id',
    age: 30,
  }))
  let offset = 0
  const ids = []
  do {
    const text = memberPage(rows, offset)
    assert.ok(text.length <= 3000)
    const page = JSON.parse(text)
    assert.equal(page.total, 400)
    assert.ok(page.members.length > 0)
    assert.ok(page.members.every((m) => !('helper_wxid' in m) && !('age' in m)))
    assert.ok(page.members.every((m) => m.nickname_status === 'loading'))
    ids.push(...page.members.map((m) => m.user_id))
    offset = page.next_offset
  } while (offset !== null)
  assert.deepEqual(ids, rows.map((m) => String(m.user_id)))
  assert.deepEqual(JSON.parse(memberPage([], 0)), { total: 0, offset: 0, next_offset: null, members: [] })
  assert.equal(JSON.parse(memberPage(rows, 9999)).next_offset, null)
  assert.throws(() => memberPage({}), /未返回列表/)

  const statuses = ['ready', 'loading', 'missing', 'unavailable']
  const readiness = [
    ...statuses.map((nickname_status, i) => ({ user_id: 100 + i, nickname: 'account-id', card: '', nickname_status })),
    { user_id: 200, nickname: 'QQ昵称', card: 'QQ群名片' },
    { user_id: 201, nickname: '未知', nickname_status: 'unsupported' },
  ]
  const parsed = JSON.parse(memberPage(readiness)).members
  assert.deepEqual(parsed.slice(0, 4).map((m) => m.nickname_status), statuses)
  assert.ok(!('nickname_status' in parsed[4]))
  assert.ok(!('nickname_status' in parsed[5]))
})

test('groupPage 完整分页保留所有群号（含同名群）且只暴露 group_id / group_name', () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({
    group_id: i + 10000,
    group_name: '同名群'.repeat(40),
    helper_wxid: 'internal',
  }))
  const ids = []
  let offset = 0
  do {
    const text = groupPage(rows, offset)
    assert.ok(text.length <= 3000)
    const page = JSON.parse(text)
    assert.equal(page.total, rows.length)
    assert.ok(page.groups.length > 0)
    for (const item of page.groups) {
      assert.deepEqual(Object.keys(item), ['group_id', 'group_name'])
      ids.push(item.group_id)
    }
    offset = page.next_offset
  } while (offset !== null)
  assert.deepEqual(ids, rows.map((r) => String(r.group_id)))
  assert.deepEqual(JSON.parse(groupPage([])), { total: 0, offset: 0, next_offset: null, groups: [] })
  assert.equal(JSON.parse(groupPage(rows, 2000)).next_offset, null)
  assert.throws(() => groupPage({}), /未返回列表/)
})

test('get_group_list 仅限管理员可用，且拒绝非法 offset 传给网关', async () => {
  const ownerCheck = (owner, chat = ownerChat) => refusal({ action: 'get_group_list', params: {}, cfg, owner, chat })
  assert.equal(ownerCheck(true), '')
  assert.match(ownerCheck(false), /管理员/)
  assert.match(ownerCheck(false, group), /管理员/)
  assert.deepEqual(pickParams('get_group_list', { no_cache: true, offset: 1, extra: 2 }), { no_cache: true })

  let build
  const calls = []
  mod.setup({
    core: { hub: {}, onebot: { call: async (a, p) => { calls.push([a, p]); return [{ group_id: 10000000005, group_name: '测试群' }] } } },
    config: () => ({ ...cfg, ownerQQ: '1', platforms: { qq: { ownerQQ: '1' } }, qqApi: { enabled: true } }),
    tool: (fn) => { build = fn },
    rule() {},
    log: { info() {} },
  })
  const [ownerFind, ownerCall] = build({ chat: ownerChat, level: 'full', sessionId: 's' })
  assert.match((await ownerFind.execute({ keyword: '群列表' })).message, /get_group_list/)
  assert.match((await ownerFind.execute({ keyword: '群成员列表' })).message, /get_group_member_list/)
  const ok = await ownerCall.execute({ action: 'get_group_list', param: '{"no_cache":true}' })
  assert.equal(ok.ok, true)
  assert.deepEqual(JSON.parse(ok.message).groups, [{ group_id: '10000000005', group_name: '测试群' }])
  assert.deepEqual(calls, [['get_group_list', { no_cache: true }]])

  for (const bad of [-1, 0.5, '0', null]) {
    assert.equal((await ownerCall.execute({ action: 'get_group_list', param: JSON.stringify({ offset: bad }) })).ok, false)
    assert.equal((await ownerCall.execute({ action: 'get_group_member_list', param: JSON.stringify({ group_id: 9, offset: bad }) })).ok, false)
  }
  const [guestFind, guestCall] = build({ chat: group, level: 'social', sessionId: 'g' })
  assert.doesNotMatch((await guestFind.execute({ keyword: '群列表' })).message, /get_group_list/)
  assert.equal((await guestCall.execute({ action: 'get_group_list', param: '{}' })).ok, false)
  assert.equal(calls.length, 1)
})
