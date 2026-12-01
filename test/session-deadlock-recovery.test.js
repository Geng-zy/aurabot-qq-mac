import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalize } from '../src/core/config.js'
import { createHub } from '../src/chat/hub.js'
import { createFakeDsh } from './helpers/fake-dsh.js'
import { qqIn } from './helpers/qq-in.js'
import imageRecovery, {
  imageTargets,
  isImageRejection,
  isInputRejection,
  rejectedInputPlan,
  withdrawRejectedInput,
} from '../src/modules/image-recovery/index.js'
import inputRejectionNotice from '../src/modules/input-rejection-notice/index.js'

const BOT = '20000002'
const OWNER = '10000001'
const G = '30000003'
const atBot = { type: 'at', data: { qq: BOT } }
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate) }

const imageError = (msg = 'The content of image_url.url field is unsafe') => ({
  type: 'turn/end',
  seq: 10,
  data: { turn: 1, reason: { kind: 'error', error: { code: 'PI_AI_ERROR', message: msg } } },
})

const inputError = (seq, turn = 1, message = 'gateway (HTTP 400, SensitiveContentDetected)') => ({
  type: 'turn/end',
  seq,
  data: { turn, reason: { kind: 'error', error: { code: 'INVALID_REQUEST', message } } },
})

test('isImageRejection 与 imageTargets：精确识别图片审核拒收并生成 image/offload 目标', async () => {
  assert.equal(isImageRejection(imageError()), true)
  assert.equal(isImageRejection(imageError('input new_sensitive: image is sensitive (1026)')), true)
  assert.equal(isImageRejection(inputError(10)), false)

  const appended = []
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    {
      seq: 2,
      type: 'user/message',
      data: {
        source: { kind: 'aurabot' },
        content: [{ type: 'text', text: '看图' }, { type: 'image', data: 'a' }, { type: 'image', data: 'b', offloaded: true }],
      },
    },
    imageError(),
  ]
  const session = {
    id: 's-img',
    surface: {
      nodes: [1, 2],
      deriveEventMessage: (e) => e.data,
    },
    append: (type, data) => appended.push({ type, data }),
  }
  assert.deepEqual(imageTargets(session, events, 10), [{ seq: 2, imageIndexes: [0] }])

  let handler
  const mod = imageRecovery.setup({
    dsh: {
      get: (name) => name === 'sessionQuery' ? { observeSession: async () => ({ events, [Symbol.dispose]() {} }) } : null,
      on: (name, fn) => { if (name === 'session/event') handler = fn; return () => {} },
      sessions: { get: () => session, flush: async () => {} },
    },
    core: { hub: { chatOfSession: () => `qq:group:${G}`, sessions: () => ({}) } },
    log: { info() {}, warn() {} },
    onDispose() {},
  })
  handler(session, events[2])
  await settle()
  assert.equal(appended.length, 1)
  assert.equal(appended[0].type, 'image/offload')
  assert.deepEqual(appended[0].data.targets, [{ seq: 2, imageIndexes: [0] }])
  assert.equal(mod.status().omitted, 1)
})

test('rejectedInputPlan 与 withdrawRejectedInput：只撤回未回答的整轮输入，保留已有回复的轮次', async () => {
  assert.equal(isInputRejection(inputError(5)), true)
  assert.equal(isInputRejection(imageError()), false)

  const eventsWithAnswer = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'aurabot' } } },
    { seq: 3, type: 'assistant/message', data: { turn: 1 } },
    inputError(4, 1),
  ]
  assert.equal(rejectedInputPlan({ surface: { nodes: [1, 2, 3] } }, eventsWithAnswer, eventsWithAnswer[3]), null)

  const eventsUnanswered = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { id: 'm1', source: { kind: 'aurabot', contextEntryIds: ['c1'] } } },
    { seq: 3, type: 'user/message', data: { id: 'm2', source: { kind: 'user', contextEntryIds: [] } } },
    inputError(4, 1),
  ]
  const appends = []
  const discarded = []
  const session = {
    id: 's-1',
    surface: { nodes: [1, 2, 3] },
    append: (batch) => appends.push(batch),
  }
  const count = await withdrawRejectedInput({
    core: { hub: { discardRejectedInputs: (sid, inputs) => discarded.push({ sid, inputs }) } },
    dsh: { sessions: { flush: async () => {} } },
    log: { info() {} },
  }, session, eventsUnanswered, eventsUnanswered[3])
  assert.equal(count, 2)
  assert.equal(appends.length, 1)
  assert.equal(appends[0][0][2].surfaceOp.op, 'replace')
  assert.equal(appends[0][0][2].surfaceOp.startSeq, 2)
  assert.equal(appends[0][0][2].surfaceOp.endSeq, 3)
  assert.equal(discarded[0].inputs.length, 2)
})

test('hub.discardRejectedInputs：被拒批消息不再进入后续 groupPrompt，后续新消息正常保留', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p0-deadlock-'))
  const prevData = process.env.AURABOT_DATA_DIR
  const prevWs = process.env.AURABOT_WORKSPACE
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'ws')
  const cfg = normalize({
    enabled: true, dryRun: false, ownerQQ: OWNER, botQQ: BOT,
    allow: { groups: [G], private: [] },
    merge: { enabled: false }, titleFilter: { enabled: false },
    voice: { enabled: false }, stickers: { collect: false, autoChance: 0 },
  })
  const fake = createFakeDsh({ brain: async () => '[沉默]' })
  const hub = createHub({
    getConfig: () => cfg,
    dsh: fake.ctx,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: { connected: true, call: async () => ({ message_id: 1 }) },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose(); fake.dispose()
    if (prevData === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prevData
    if (prevWs === undefined) delete process.env.AURABOT_WORKSPACE
    else process.env.AURABOT_WORKSPACE = prevWs
    rmSync(dir, { recursive: true, force: true })
  })

  await qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), user_id: Number(OWNER), group_id: Number(G), message_id: 501,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [atBot, { type: 'text', data: { text: '违禁测试句' } }],
  })
  await settle()
  assert.equal(fake.turns.length, 1)
  const sid = fake.turns[0].sessionId
  const src = fake.turns[0].source
  assert.ok(Array.isArray(src.contextEntryIds) && src.contextEntryIds.length > 0)

  hub.discardRejectedInputs(sid, [{ data: { id: 'any', source: src } }])
  await qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), user_id: Number(OWNER), group_id: Number(G), message_id: 502,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [atBot, { type: 'text', data: { text: '正常新消息' } }],
  })
  await settle()
  assert.equal(fake.turns.length, 2)
  assert.doesNotMatch(fake.turns[1].userText, /违禁测试句/)
  assert.match(fake.turns[1].userText, /正常新消息/)
})

test('input-rejection-notice：连续两轮拒绝才提醒管理员，非拒绝轮重置计数', async () => {
  const sends = []
  let onEvent
  const session = { id: 's-notice' }
  const mod = inputRejectionNotice.setup({
    config: () => ({ enabled: true, ownerQQ: OWNER }),
    dsh: { on: (name, fn) => { if (name === 'session/event') onEvent = fn; return () => {} } },
    core: { hub: { chatOfSession: () => `qq:group:${G}` } },
    sendText: async (target, text) => sends.push({ target, text }),
    log: { warn() {} },
    onDispose() {},
  })

  onEvent(session, inputError(1))
  await settle()
  assert.equal(sends.length, 0)

  onEvent(session, { type: 'turn/end', seq: 2, data: { reason: { kind: 'completed' } } })
  onEvent(session, inputError(3))
  await settle()
  assert.equal(sends.length, 0)

  onEvent(session, inputError(4))
  await settle()
  assert.equal(sends.length, 1)
  assert.equal(sends[0].target, `private:${OWNER}`)
  assert.match(sends[0].text, /SensitiveContentDetected/)
  assert.equal(mod.status().notified, 1)

  onEvent(session, inputError(5))
  await settle()
  assert.equal(sends.length, 1)
})
