import assert from 'node:assert/strict'
import test from 'node:test'

// 渠道契约测试（2026-11-29 验收 T1）：这三处此前「0 个测试」，但它们定义了
// 「平台适配器长什么样」「QQ 能力声明」「系统表情码表」三份对外契约，改错不会有任何红灯。
import { createPlatformAdapter, sessionChatId } from '../src/channels/adapter-facade.js'
import { PLATFORM, QQ_CAPS, qqChat, qqTarget } from '../src/channels/qq/contract.js'
import { FACE_TABLE } from '../src/channels/qq/face-table.js'
import { COMMON_FACES, buildFaceIndex, textToSegments } from '../src/channels/qq/faces.js'

function fakeTransport(overrides = {}) {
  const calls = []
  const transport = {
    caps: { text: true, faces: true },
    start: () => { calls.push('start'); return 'started' },
    stop: () => { calls.push('stop'); return 'stopped' },
    restart: () => { calls.push('restart') },
    ready: () => true,
    state: () => 'connected',
    status: () => ({ platform: 'qq', state: 'connected' }),
    on: (fn) => { calls.push(['on', fn]) },
    convert: (raw) => ({ converted: raw }),
    send: (chatId, segments, opts) => { calls.push(['send', chatId, segments, opts]); return { ok: true, chatId } },
    sendFace: (chatId, id) => ({ ok: true, chatId, id }),
    ...overrides,
  }
  return { transport, calls }
}

test('sessionChatId：字符串/对象/群/私聊/认不出', () => {
  assert.equal(sessionChatId('qq:group:1', 'qq'), 'qq:group:1')
  assert.equal(sessionChatId({ chatId: 'qq:private:2' }, 'qq'), 'qq:private:2')
  assert.equal(sessionChatId({ kind: 'group', groupId: '456' }, 'qq'), 'qq:group:456')
  assert.equal(sessionChatId({ kind: 'private', userId: '789' }, 'telegram'), 'telegram:private:789')
  assert.equal(sessionChatId({ kind: 'mystery' }, 'qq'), '')
  assert.equal(sessionChatId(undefined, 'qq'), '')
})

test('createPlatformAdapter：没有 transport 直接报错，不产出半成品', () => {
  assert.throws(() => createPlatformAdapter({ platform: 'qq', label: 'QQ' }), /缺少 transport/)
})

test('createPlatformAdapter：生命周期与收发都转给 transport', () => {
  const { transport, calls } = fakeTransport()
  const a = createPlatformAdapter({ platform: 'qq', label: 'QQ', transport })
  assert.equal(a.platform, 'qq')
  assert.equal(a.label, 'QQ')
  assert.deepEqual(a.caps, { text: true, faces: true })
  assert.equal(a.run(), 'started')
  assert.equal(a.start(), 'started')
  assert.equal(a.stop(), 'stopped')
  a.restart()
  assert.equal(a.ready(), true)
  assert.equal(a.state(), 'connected')
  assert.deepEqual(a.status(), { platform: 'qq', state: 'connected' })
  const fn = () => {}
  a.on(fn)
  a.commitEvent(fn)
  assert.deepEqual(a.convert({ x: 1 }), { converted: { x: 1 } })
  assert.deepEqual(a.send('qq:group:1', [{ type: 'text' }], { silent: true }), { ok: true, chatId: 'qq:group:1' })
  assert.deepEqual(calls.filter((c) => typeof c === 'string'), ['start', 'start', 'stop', 'restart'], 'run/start 都转给 transport.start')
  assert.equal(calls.filter((c) => Array.isArray(c) && c[0] === 'on').length, 2, 'on 与 commitEvent 都要接到 transport.on')
})

test('createPlatformAdapter：sendBySession 把会话映射成 chatId（默认与自定义）', () => {
  const { transport, calls } = fakeTransport()
  const a = createPlatformAdapter({ platform: 'qq', label: 'QQ', transport })
  a.sendBySession({ kind: 'group', groupId: '555' }, [{ type: 'text', data: { text: 'hi' } }])
  const sent = calls.find((c) => Array.isArray(c) && c[0] === 'send')
  assert.equal(sent[1], 'qq:group:555', '默认用 platform:kind:id')

  const custom = createPlatformAdapter({ platform: 'qq', label: 'QQ', transport, sessionToChatId: (s) => 'custom:' + s.id })
  custom.sendBySession({ id: 'abc' }, [])
  const sent2 = calls.filter((c) => Array.isArray(c) && c[0] === 'send').at(-1)
  assert.equal(sent2[1], 'custom:abc', '自定义映射要生效')
})

test('createPlatformAdapter：meta 缺省时给出 platform/label/caps；非契约键整表旁挂', () => {
  const { transport } = fakeTransport()
  const a = createPlatformAdapter({ platform: 'qq', label: 'QQ', transport })
  assert.deepEqual(a.meta(), { id: 'qq', label: 'QQ', caps: { text: true, faces: true } })
  assert.equal(typeof a.sendFace, 'function', '平台特有的扩展方法要能用')
  assert.deepEqual(a.sendFace('qq:group:1', '14'), { ok: true, chatId: 'qq:group:1', id: '14' })
  assert.equal(a.transport, transport)

  const withMeta = createPlatformAdapter({ platform: 'qq', label: 'QQ', transport: fakeTransport({ meta: () => ({ id: 'qq', label: 'QQ', caps: {}, extra: 1 }) }).transport })
  assert.deepEqual(withMeta.meta(), { id: 'qq', label: 'QQ', caps: {}, extra: 1 }, 'transport 自己的 meta 优先')
})

test('createPlatformAdapter：契约键不会被 transport 的同名成员覆盖', () => {
  const { transport } = fakeTransport({ start: () => 'from-transport' })
  const a = createPlatformAdapter({ platform: 'qq', label: 'QQ', transport })
  assert.equal(a.start(), 'from-transport', 'wrapper 仍然调到 transport.start')
  assert.equal(Object.hasOwn(a, 'state'), true)
})

test('QQ 契约：15 项能力冻结，chatId 双向可用', () => {
  const keys = Object.keys(QQ_CAPS)
  assert.equal(keys.length, 15)
  for (const k of ['faces', 'stickers', 'voice', 'files', 'recall', 'poke', 'history', 'groupAdmin']) {
    assert.equal(QQ_CAPS[k], true, `能力 ${k} 应为 true`)
  }
  assert.ok(Object.isFrozen(QQ_CAPS), '能力表要冻结，避免运行时被改')
  assert.equal(PLATFORM, 'qq')
  assert.deepEqual(qqTarget('qq:group:456'), { kind: 'group', id: '456' })
  assert.deepEqual(qqTarget('qq:private:789'), { kind: 'private', id: '789' })
  assert.equal(qqTarget('telegram:group:456'), null, '别的平台不认')
  assert.equal(qqTarget('乱写'), null)
  assert.equal(qqTarget(''), null)
  assert.equal(qqChat('group', 456), 'qq:group:456')
  assert.equal(qqChat('private', '789'), 'qq:private:789')
})

test('系统表情表：编号唯一、名字去掉前缀斜杠、hide 只有 0/1', () => {
  assert.ok(FACE_TABLE.length >= 300, `整表应 ≥300 条，实际 ${FACE_TABLE.length}`)
  const ids = new Set()
  for (const f of FACE_TABLE) {
    assert.match(String(f.id), /^\d+$/, `编号必须是纯数字：${JSON.stringify(f)}`)
    assert.ok(!ids.has(f.id), `编号重复：${f.id}`)
    ids.add(f.id)
    assert.ok(f.name && f.name.trim() === f.name, `名字不能为空、不能带空白：${JSON.stringify(f)}`)
    assert.ok(!f.name.startsWith('/'), `名字要去掉前缀斜杠：${f.name}`)
    assert.ok(f.hide === 0 || f.hide === 1, `hide 只能是 0/1：${JSON.stringify(f)}`)
  }
  assert.ok(FACE_TABLE.some((f) => f.hide === 1), '表里应保留客户端已不显示的老表情（仍能被贴）')
})

test('系统表情：常用索引优先非隐藏项，同名的取第一条', () => {
  assert.equal(COMMON_FACES['微笑'], 14, '微笑应有编号')
  const firstVisible = FACE_TABLE.find((f) => f.name === '微笑' && !f.hide)
  assert.equal(COMMON_FACES['微笑'], Number(firstVisible.id))
})

test('buildFaceIndex：别名可查、非数字编号跳过、同名普通表情优先于超级表情', () => {
  const catalog = {
    packs: [{
      pack_name: 'p',
      emojis: [
        { q_sid: '14', q_des: '/微笑', emoji_name_alias: ['笑'], is_super: false },
        { q_sid: '9999', q_des: '/超级笑', is_super: true },
        { q_sid: 'abc', q_des: '/不是编号' },
        { q_sid: '15', q_des: '/' },
      ],
    }],
  }
  const { byName, byId } = buildFaceIndex(catalog)
  assert.equal(byName.get('微笑'), 14)
  assert.equal(byName.get('笑'), 14, '别名要能查到同一个编号')
  assert.equal(byName.has('不是编号'), false, '非数字 q_sid 不采纳')
  assert.equal(byId.get('9999'), '超级笑')

  const twoKinds = buildFaceIndex({ packs: [{ emojis: [
    { q_sid: '1', q_des: '/同名', is_super: true },
    { q_sid: '2', q_des: '/同名', is_super: false },
  ] }] })
  assert.equal(twoKinds.byName.get('同名'), 2, '同名的普通表情优先')
})

test('textToSegments：标签转成表情段，认不出的去掉，文字段合并且不留空白段', () => {
  const idOf = (name) => (name === '微笑' ? 14 : undefined)
  assert.deepEqual(
    textToSegments('你好 <face:微笑> 再见', idOf),
    [{ type: 'text', data: { text: '你好 ' } }, { type: 'face', data: { id: '14' } }, { type: 'text', data: { text: ' 再见' } }],
  )
  assert.deepEqual(
    textToSegments('前面[表情:微笑]后面', idOf),
    [{ type: 'text', data: { text: '前面' } }, { type: 'face', data: { id: '14' } }, { type: 'text', data: { text: '后面' } }],
  )
  assert.deepEqual(textToSegments('只认不出的 <face:没有这个>', idOf), [{ type: 'text', data: { text: '只认不出的 ' } }], '认不出的表情去掉，周围文字原样保留')
  assert.deepEqual(textToSegments('  <face:微笑>  ', idOf), [{ type: 'face', data: { id: '14' } }], '纯空白的文字段不留')
  assert.deepEqual(textToSegments('', idOf), [])
  assert.deepEqual(textToSegments(undefined, idOf), [])
})
