import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalize, mergeFromPanel } from '../src/core/config.js'
import { askModel, canUnderstandImages, clearVisionCache, clearReasoningCache, visionModelOf } from '../src/core/llm.js'
import { createHub } from '../src/chat/hub.js'
import { createQqProfile } from '../src/channels/qq/features/profile/qq-profile.js'
import { createFakeDsh } from './helpers/fake-dsh.js'
import { qqIn } from './helpers/qq-in.js'

const BOT = '20000002'
const OWNER = '10000001'
const G = '70000007'
const PROXY = 'm-see'
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate) }

const PNG = (() => {
  const b = Buffer.alloc(64)
  b[0] = 0x89; b[1] = 0x50; b[2] = 0x4e; b[3] = 0x47; b[7] = 0x0a
  b.writeUInt32BE(64, 16); b.writeUInt32BE(64, 20)
  return b
})()

test('config normalize：visionModel 半截配置视为未选，visionReasoningEffort 严格校验且默认 low', () => {
  const d = normalize({})
  assert.deepEqual(d.model.visionModel, { provider: '', model: '' })
  assert.equal(d.model.visionReasoningEffort, 'low')

  const partial = normalize({ model: { visionModel: { provider: 'fake', model: '' }, visionReasoningEffort: 'extreme' } })
  assert.deepEqual(partial.model.visionModel, { provider: '', model: '' })
  assert.equal(partial.model.visionReasoningEffort, 'low')

  const ok = normalize({ model: { visionModel: { provider: ' fake ', model: ' m-see ' }, visionReasoningEffort: 'high' } })
  assert.deepEqual(ok.model.visionModel, { provider: 'fake', model: 'm-see' })
  assert.equal(ok.model.visionReasoningEffort, 'high')

  const merged = mergeFromPanel(ok, { model: { visionReasoningEffort: 'max' } })
  assert.equal(merged.model.visionReasoningEffort, 'max')
  assert.deepEqual(merged.model.visionModel, { provider: 'fake', model: 'm-see' })
})

test('askModel：带图后台调用走 visionModel 且用独立的 visionReasoningEffort', async () => {
  clearVisionCache(); clearReasoningCache()
  const cfg = normalize({
    model: { provider: 'p', model: 'blind', reasoningEffort: 'high', visionModel: { provider: 'fake', model: PROXY }, visionReasoningEffort: 'max' },
  })
  assert.deepEqual(visionModelOf(cfg), { provider: 'fake', model: PROXY })

  const calls = []
  const dsh = {
    llm: {
      resolveModelInfo: async (_p, m) => ({
        inputModalities: m === PROXY ? ['text', 'image'] : ['text'],
        reasoning: { efforts: ['low', 'high', 'max'], defaultEffort: 'low' },
      }),
      async *stream(params) {
        calls.push(params)
        yield { type: 'text-delta', text: '小鲸鱼在海里' }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
    attachments: { admitPromptContent: async (c) => c },
    get(name) { return this[name] },
  }
  assert.equal(await canUnderstandImages(dsh, cfg), true)
  const out = await askModel(dsh, {
    cfg,
    system: '看图',
    text: '描述',
    images: [{ data: PNG.toString('base64'), mediaType: 'image/png' }],
  })
  assert.equal(out, '小鲸鱼在海里')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].provider, 'fake')
  assert.equal(calls[0].model, PROXY)
  assert.equal(calls[0].reasoningEffort, 'max')
})

function setupVisionHub(t, modelPatch = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p0-vision-'))
  const prevData = process.env.AURABOT_DATA_DIR
  const prevWs = process.env.AURABOT_WORKSPACE
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'ws')
  let cfg = normalize({
    enabled: true, dryRun: false, ownerQQ: OWNER, botQQ: BOT,
    allow: { private: [], groups: [G] },
    model: { provider: 'p', model: 'blind', reasoningEffort: '', vision: 'auto', visionModel: { provider: 'fake', model: PROXY }, ...modelPatch },
    voice: { enabled: false }, merge: { enabled: false }, titleFilter: { enabled: false }, stickers: { collect: false, autoChance: 0 },
  })
  const fake = createFakeDsh({ brain: async () => '我看见啦' })
  const llmCalls = []
  fake.ctx.llm = {
    resolveModelInfo: async (_p, m) => ({ inputModalities: m === PROXY ? ['text', 'image'] : ['text'] }),
    async *stream(params) {
      llmCalls.push(params)
      yield { type: 'text-delta', text: '图里有一只蓝色小鲸鱼' }
      yield { type: 'finish', reason: { kind: 'completed' } }
    },
  }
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
  return { hub, fake, llmCalls, setModel: (m) => { cfg = normalize({ ...cfg, model: m }) } }
}

test('hub：私聊/群聊走识图模型转描述，同模型直接给图，识图失败给文字提示', async (t) => {
  clearVisionCache()
  const s = setupVisionHub(t)
  const imgSeg = { type: 'image', data: { sub_type: 0, file: 'base64://' + PNG.toString('base64') } }

  await qqIn(s.hub, {
    post_type: 'message', message_type: 'private', sub_type: 'friend',
    self_id: Number(BOT), user_id: Number(OWNER), message_id: 101,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [imgSeg],
  })
  await settle()
  assert.equal(s.fake.turns.length, 1)
  assert.equal(s.fake.turns[0].images, 0)
  assert.match(s.fake.turns[0].userText, /识图模型看到的画面/)
  assert.match(s.fake.turns[0].userText, /蓝色小鲸鱼/)
  assert.equal(s.llmCalls.length, 1)

  await qqIn(s.hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(G), user_id: Number(OWNER), message_id: 102,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [{ type: 'at', data: { qq: BOT } }, imgSeg],
  })
  await settle()
  assert.equal(s.fake.turns.length, 2)
  assert.equal(s.fake.turns[1].images, 0)
  assert.match(s.fake.turns[1].userText, /识图模型看到的画面/)

  // 同模型直接看图，不重复调用 askModel
  s.setModel({ provider: 'fake', model: PROXY, reasoningEffort: '', vision: 'auto', visionModel: { provider: 'fake', model: PROXY } })
  clearVisionCache()
  const before = s.llmCalls.length
  await qqIn(s.hub, {
    post_type: 'message', message_type: 'private', sub_type: 'friend',
    self_id: Number(BOT), user_id: Number(OWNER), message_id: 103,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [imgSeg],
  })
  await settle()
  assert.equal(s.fake.turns[2].images, 1)
  assert.equal(s.llmCalls.length, before)

  // 识图模型失败：退回文字提示
  s.setModel({ provider: 'p', model: 'blind', reasoningEffort: '', vision: 'auto', visionModel: { provider: 'fake', model: 'm-broken' } })
  s.fake.ctx.llm.stream = async function * () { throw new Error('boom') }
  clearVisionCache()
  await qqIn(s.hub, {
    post_type: 'message', message_type: 'private', sub_type: 'friend',
    self_id: Number(BOT), user_id: Number(OWNER), message_id: 104,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [imgSeg],
  })
  await settle()
  assert.equal(s.fake.turns[3].images, 0)
  assert.match(s.fake.turns[3].userText, /没看成/)
})

test('qq-profile：主模型不支持看图但配了 visionModel 时仍可看头像且只给描述', async () => {
  clearVisionCache()
  const cfg = normalize({
    botQQ: BOT,
    model: { provider: 'p', model: 'blind', reasoningEffort: 'high', visionModel: { provider: 'fake', model: PROXY }, visionReasoningEffort: 'low' },
  })
  let askedReasoning
  const profile = createQqProfile({
    getConfig: () => cfg,
    onebot: { call: async () => ({ user_id: Number(BOT), nickname: '大肥鱼' }) },
    dsh: { llm: { resolveModelInfo: async (_p, m) => ({ inputModalities: m === PROXY ? ['text', 'image'] : ['text'] }) } },
    fetchAvatar: async () => PNG,
    ask: async (_dsh, opts) => { askedReasoning = opts.reasoningEffort; return '一只蓝色小鱼头像' },
  })
  const res = await profile.read({ viewAvatar: true })
  assert.equal(res.profile.avatar.viewed, true)
  assert.equal(res.profile.avatar.attached, false)
  assert.equal(res.profile.avatar.description, '一只蓝色小鱼头像')
  assert.equal(askedReasoning, undefined)
})
