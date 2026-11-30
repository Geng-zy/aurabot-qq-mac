import assert from 'node:assert/strict'
import test from 'node:test'
import { OneBotError, isDefiniteFailure } from '../src/channels/qq/transport.js'
import { createDispatcher } from '../src/channels/qq/features/dispatch.js'
import { createOutboundApi } from '../src/channels/qq/features/outbound.js'
import { createQuoteApi } from '../src/channels/qq/features/quote.js'

// 这三个模块在审计里都记「0 测试」，但它们是 QQ 侧最要命的一段：
//   dispatch  决定进来的事件算消息 / 戳一戳 / 通知 / 群文件，也是「未核对登录前不收消息」的开关；
//   outbound  决定发什么动作、失败能不能补发（重发错一条比漏发更糟）；
//   quote     决定引用能不能取回、拿到的到底是不是同一个聊天里的那条。

// ---------------- dispatch ----------------

function mkDispatcher({ accept = true, disposed = false, groupFile = null } = {}) {
  const emitted = []
  const warned = []
  const dispatcher = createDispatcher({
    emit: (e) => emitted.push(e),
    inbox: { accept: () => accept },
    getChannel: () => ({
      parse: (ev) => ({ kind: ev.message_type, text: '解析过的' }),
      pokeOf: (ev) => ({ userId: ev.user_id, target: ev.target_id }),
      noticeOf: (ev) => ({ noticeType: ev.notice_type, sub: ev.sub_type }),
      groupFileMessage: async () => groupFile,
    }),
    isDisposed: () => disposed,
    log: { warn: (...a) => warned.push(a.join(' ')) },
  })
  return { dispatcher, emitted, warned }
}

test('dispatch：未通过收件箱核对的消息直接丢弃，连 raw 都不发', () => {
  const { dispatcher, emitted } = mkDispatcher({ accept: false })
  dispatcher({ post_type: 'message', message_type: 'private' })
  assert.deepEqual(emitted, [])
})

test('dispatch：收下的消息先发 raw 再发解析后的 message', () => {
  const { dispatcher, emitted } = mkDispatcher()
  const ev = { post_type: 'message', message_type: 'group' }
  dispatcher(ev)
  assert.deepEqual(emitted.map((e) => e.type), ['raw', 'message'])
  assert.equal(emitted[1].msg.kind, 'group')
})

test('dispatch：戳一戳通知只在 notify+poke 时转成 poke', () => {
  const { dispatcher, emitted } = mkDispatcher()
  dispatcher({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', user_id: 7, target_id: 9 })
  assert.deepEqual(emitted.map((e) => e.type), ['raw', 'poke'])
  assert.deepEqual(emitted[1].poke, { userId: 7, target: 9 })
})

test('dispatch：账号离线记一条 warn，不发给上层', () => {
  const { dispatcher, emitted, warned } = mkDispatcher()
  dispatcher({ post_type: 'notice', notice_type: 'bot_offline', tag: 't'.repeat(200), message: 'm'.repeat(400) })
  assert.deepEqual(emitted.map((e) => e.type), ['raw'])
  assert.equal(warned.length, 1)
  assert.ok(warned[0].includes('QQ 账号离线'))
  assert.ok(warned[0].length < 600, 'tag 截 100、message 截 300，别把整段塞日志')
})

test('dispatch：群文件异步转成一条文件消息；已卸载则不再发', async () => {
  const ok = mkDispatcher({ groupFile: { chatId: 'group:1', text: '报告.pdf' } })
  ok.dispatcher({ post_type: 'notice', notice_type: 'group_upload' })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(ok.emitted.map((e) => e.type), ['raw', 'message'])
  assert.equal(ok.emitted[1].msg.text, '报告.pdf')

  const disposed = mkDispatcher({ groupFile: { text: '不该出现' }, disposed: true })
  disposed.dispatcher({ post_type: 'notice', notice_type: 'group_upload' })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(disposed.emitted.map((e) => e.type), ['raw'], '卸载后晚到的群文件不再上报')
})

test('dispatch：其它通知统一走 notice 通道', () => {
  const { dispatcher, emitted } = mkDispatcher()
  dispatcher({ post_type: 'notice', notice_type: 'group_recall', sub_type: 'recall' })
  assert.deepEqual(emitted.map((e) => e.type), ['raw', 'notice'])
  assert.deepEqual(emitted[1].notice, { noticeType: 'group_recall', sub: 'recall' })
})

// ---------------- outbound ----------------

function mkOutbound({ ready = true, callImpl = null } = {}) {
  const calls = []
  const queued = []
  const api = createOutboundApi({
    call: async (action, params, opts) => {
      calls.push({ action, params, opts })
      return callImpl ? callImpl(action, params, opts) : { message_id: 12345 }
    },
    targetOf: (chatId) => {
      if (chatId === 'group:900') return { kind: 'group', id: '900' }
      if (chatId === 'private:7') return { kind: 'private', id: '7' }
      return null
    },
    box: {
      add: (item) => {
        queued.push(item)
        return { ok: true, id: 'q' + queued.length }
      },
    },
    isDefiniteFailure,
    isReady: () => ready,
  })
  return { api, calls, queued }
}

test('outbound.send：群聊用 group_id、私聊用 user_id，私聊来自临时会话时带上来源群', async () => {
  const g = mkOutbound()
  assert.deepEqual(await g.api.send('group:900', [{ type: 'text', text: 'hi' }]), { message_id: 12345, messageId: '12345' })
  assert.equal(g.calls[0].action, 'send_group_msg')
  assert.deepEqual(g.calls[0].params.group_id, 900)

  const p = mkOutbound()
  await p.api.send('private:7', 'hello', { route: { groupId: '900' } })
  assert.equal(p.calls[0].action, 'send_private_msg')
  assert.equal(p.calls[0].params.user_id, 7)
  assert.equal(p.calls[0].params.group_id, 900, '临时会话要把来源群带回去')
})

test('outbound.send：不是 QQ 的聊天直接报错，不发动作', async () => {
  const { api, calls } = mkOutbound()
  await assert.rejects(() => api.send('telegram:1', 'hi'), /不是 QQ 的聊天/)
  assert.equal(calls.length, 0)
})

test('outbound.send：网关未就绪 + 允许入队 → 返回 queued 并带上原因', async () => {
  const { api, calls, queued } = mkOutbound({ ready: false })
  const r = await api.send('group:900', 'hi', { queue: true, note: '补发', system: true, privacyRevision: 'r1' })
  assert.equal(r.queued, true)
  assert.equal(calls.length, 0, '没就绪就不该真的发')
  assert.equal(queued.length, 1)
  assert.equal(queued[0].kind, 'system')
  assert.equal(queued[0].note, '补发')
  assert.equal(queued[0].privacyRevision, 'r1')
})

test('outbound.send：网关未就绪且不允许入队 → 抛错', async () => {
  const { api, queued } = mkOutbound({ ready: false })
  await assert.rejects(() => api.send('group:900', 'hi'), (e) => e instanceof OneBotError && e.transport === true)
  assert.equal(queued.length, 0)
})

test('outbound.send：入队失败时把原因挂在 error.queueProblem 上再抛', async () => {
  const { api } = mkOutbound({ ready: false })
  const failing = createOutboundApi({
    call: async () => ({}),
    targetOf: () => ({ kind: 'group', id: '900' }),
    box: { add: () => ({ ok: false, message: '队列满了' }) },
    isDefiniteFailure,
    isReady: () => false,
  })
  assert.equal(typeof api.send, 'function')
  await assert.rejects(() => failing.send('group:900', 'hi', { queue: true }), (e) => e.queueProblem === '队列满了')
})

test('outbound.send：确定发不出去才补发；业务失败不重发', async () => {
  const transportErr = mkOutbound({ callImpl: () => { throw new OneBotError('send_group_msg', { message: '连不上' }, { transport: true }) } })
  const r = await transportErr.api.send('group:900', 'hi', { queue: true })
  assert.equal(r.queued, true, 'transport 错误可以入队补发')
  assert.equal(transportErr.queued.length, 1)

  const businessErr = mkOutbound({ callImpl: () => { throw new OneBotError('send_group_msg', { retcode: 1200, message: '内容被拒' }) } })
  await assert.rejects(() => businessErr.api.send('group:900', 'hi', { queue: true }), (e) => e instanceof OneBotError)
  assert.equal(businessErr.queued.length, 0, '网关明确拒绝就别重发')
})

test('outbound.sendFile：群/私聊动作不同；未就绪直接抛', async () => {
  const g = mkOutbound()
  await g.api.sendFile('group:900', { file: '/tmp/a.pdf', name: 'a.pdf' })
  assert.equal(g.calls[0].action, 'upload_group_file')
  assert.deepEqual(g.calls[0].params, { group_id: 900, file: '/tmp/a.pdf', name: 'a.pdf' })

  const p = mkOutbound()
  await p.api.sendFile('private:7', { file: 'base64://xxx', name: 'b.png' })
  assert.equal(p.calls[0].action, 'upload_private_file')
  assert.equal(p.calls[0].params.user_id, 7)

  const notReady = mkOutbound({ ready: false })
  await assert.rejects(() => notReady.api.sendFile('group:900', { file: 'f', name: 'n' }), (e) => e.transport === true)
})

// ---------------- quote ----------------

function mkQuote({ msg = {}, history = [], legacy = false } = {}) {
  const historyCalls = []
  const api = createQuoteApi({
    call: async () => msg,
    targetOf: (chatId) => (chatId === 'group:900' ? { kind: 'group', id: '900' } : chatId === 'private:7' ? { kind: 'private', id: '7' } : null),
    parse: (ev) => {
      const raw = String(ev.message ?? '')
      // 'NOADDR' = 只有 id 没有地址（需要回查）；'https://' = 已可直接用
      const images = raw.includes('NOADDR') ? [{ data: {} }] : raw.includes('https://') ? [{ data: { url: 'https://x/y.png' } }] : []
      return { kind: ev.message_type, text: raw, images, stickers: [] }
    },
    fetchHistory: async (chatId, count, opts) => {
      historyCalls.push({ chatId, count, anchor: opts.anchor })
      return history
    },
    log: { debug: () => {} },
    isLegacyDirectRecord: () => legacy,
  })
  return { api, historyCalls }
}

test('quote：引用的图片段是不是可直接用的地址（http/base64/file/Windows 盘符）', () => {
  const { api } = mkQuote()
  const ok = (x) => api.quoteSegUsable({ data: { url: x } })
  assert.equal(ok('https://a/b.png'), true)
  assert.equal(ok('HTTP://a/b.png'), true)
  assert.equal(ok('base64://AAA'), true)
  assert.equal(ok('file:///tmp/a.png'), true)
  assert.equal(ok('C:\\tmp\\a.png'), true)
  assert.equal(ok('只有 id 没有地址'), false)
  assert.equal(api.quoteSegUsable({ data: { file: 'https://x/y' } }), true, 'file 字段同样认')
  assert.equal(api.quoteSegUsable(null), false)
})

test('quote：只要有一段图片/表情拿不到地址，就需要回查历史', () => {
  const { api } = mkQuote()
  assert.equal(api.quoteNeedsHistory({ images: [{ data: { url: 'https://a' } }], stickers: [] }), false)
  assert.equal(api.quoteNeedsHistory({ images: [{ data: {} }] }), true)
  assert.equal(api.quoteNeedsHistory({ images: [], stickers: [{ data: {} }] }), true)
})

test('quote：同群引用直接返回作者与解析结果', async () => {
  const { api, historyCalls } = mkQuote({
    msg: { message_id: 5, group_id: 900, message_type: 'group', time: 1700000000, sender: { user_id: 7, card: '老张' }, message: '原文' },
  })
  const out = await api.quote('group:900', '5')
  assert.equal(out.userId, '7')
  assert.equal(out.nickname, '老张')
  assert.equal(out.time, 1700000000)
  assert.equal(out.msg.text, '原文')
  assert.equal(historyCalls.length, 0, '本来就在这个群里，不用回查')
})

test('quote：明确来自别的群的引用直接报错，不回查历史（免得把别人的话搬进来）', async () => {
  const wrongGroup = mkQuote({
    msg: { message_id: 5, group_id: 111, message_type: 'group', sender: { user_id: 7 }, message: 'x' },
  })
  await assert.rejects(() => wrongGroup.api.quote('group:900', '5'), /引用来自其他聊天/)
})

test('quote：归属确认不了时回查历史，用历史里的那条补齐', async () => {
  const recovered = mkQuote({
    msg: { message_id: 5, sender: { user_id: 7 }, message: 'x' }, // 没带 message_type / group_id：归属不明
    history: [{ message_id: 5, group_id: 900, time: 1700000001, sender: { user_id: 8, nickname: '小李' }, message: '历史原文' }],
  })
  const out = await recovered.api.quote('group:900', '5')
  assert.equal(out.nickname, '小李')
  assert.equal(out.msg.text, '历史原文')
})

test('quote：旧版直发记录不对聊天模型开放', async () => {
  const { api } = mkQuote({ msg: { message_id: 5, group_id: 900, message_type: 'group' }, legacy: true })
  await assert.rejects(() => api.quote('group:900', '5'), /不对聊天模型开放/)
})

test('quote：私聊引用时作者或对端任一是这个人都算同一聊天', async () => {
  const asPeer = mkQuote({ msg: { message_id: 5, message_type: 'private', target_id: 7, user_id: 999, sender: { user_id: 999 }, message: 'hi' } })
  assert.equal((await asPeer.api.quote('private:7', '5')).msg.text, 'hi')

  const stranger = mkQuote({ msg: { message_id: 5, message_type: 'private', target_id: 111, user_id: 222, sender: { user_id: 222 }, message: 'x' } })
  await assert.rejects(() => stranger.api.quote('private:7', '5'), /无法确认引用属于这个聊天/)
})

test('quote：历史回查先用 id 当锚点，取不到再退回最近 30 条', async () => {
  const { api, historyCalls } = mkQuote({
    msg: { message_id: 5, sender: { user_id: 7 }, message: 'x' }, // 归属不明 → 走历史回查
    history: [],
  })
  await assert.rejects(() => api.quote('group:900', '5'))
  assert.deepEqual(historyCalls.map((c) => c.count), [5, 30], '先锚点取 5 条，再退回 30 条')
  assert.equal(historyCalls[0].anchor, 5)
})

test('quote：图片段拿不到地址时，用历史里的那条重解析一次', async () => {
  const { api } = mkQuote({
    msg: { message_id: 5, group_id: 900, message_type: 'group', sender: { user_id: 7 }, message: 'NOADDR 原' },
    history: [{ message_id: 5, group_id: 900, time: 1700000002, sender: { user_id: 7 }, message: 'https://x/y.png 历史版本' }],
  })
  const out = await api.quote('group:900', '5')
  assert.ok(out.msg.text.includes('历史版本'), '历史版本里的内容优先（补到了可用地址）')
  assert.deepEqual(out.msg.images, [{ data: { url: 'https://x/y.png' } }], '补齐后可用的图片段留下')
})

test('quote：不是 QQ 的聊天直接报错', async () => {
  const { api } = mkQuote()
  await assert.rejects(() => api.quote('telegram:1', '5'), /引用没有对应的聊天/)
})
