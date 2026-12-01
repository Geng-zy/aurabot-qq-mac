import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalize } from '../src/core/config.js'
import { convertMessageEvent } from '../src/channels/qq/convert.js'
import { createHub } from '../src/chat/hub.js'
import { createFakeDsh } from './helpers/fake-dsh.js'
import { qqIn } from './helpers/qq-in.js'
import { createImageGen, resolveDrawImages } from '../src/features/imagegen.js'
import { drawFormat, gifSizeFor, GIF_FIELDS } from '../src/features/image-format.js'
import { savePainting } from '../src/features/paintings.js'
import { imageToolBlock } from '../src/core/img.js'

const BOT = '20000002'
const OWNER = '10000001'
const OTHER = '50000005'
const G = '30000003'
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate) }

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jB1sAAAAASUVORK5CYII=', 'base64')
const PNG_SEG = () => ({ type: 'image', data: { file: 'base64://' + TINY_PNG.toString('base64'), sub_type: 0 } })
// 最小两帧 GIF
const TWO_FRAME_GIF = Buffer.from(
  '47494638396101000100800000000000ffffff21f90401000000002c0000000001000100000202440100' +
  '21f90401000000002c00000000010001000002024401003b',
  'hex',
)

test('groupPrompt 引用图片优先取 @ / 直接叫机器人的消息并去重 replyId', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p0-quote-prio-'))
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'ws')
  const cfg = normalize({
    enabled: true, dryRun: false, ownerQQ: OWNER, botQQ: BOT,
    allow: { groups: [G], private: [] },
    merge: { enabled: true, groupWaitSec: 0.05, groupMaxSec: 0.2 },
    model: { vision: 'on' }, voice: { enabled: false }, titleFilter: { enabled: false }, stickers: { collect: false, autoChance: 0 },
  })
  const fake = createFakeDsh({ brain: async () => '[沉默]' })
  const hub = createHub({
    getConfig: () => cfg,
    dsh: fake.ctx,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: {
      connected: true,
      call: async (action, params) => {
        if (action === 'get_msg') {
          if (String(params.message_id) === '91') {
            return { message_id: 91, message_type: 'group', group_id: Number(G), sender: { user_id: Number(OTHER), nickname: '背景图友' }, message: [PNG_SEG(), PNG_SEG()] }
          }
          if (String(params.message_id) === '92') {
            return { message_id: 92, message_type: 'group', group_id: Number(G), sender: { user_id: Number(OWNER), nickname: '提问原图' }, message: [PNG_SEG(), PNG_SEG()] }
          }
          if (String(params.message_id) === '93') {
            return { message_id: 93, message_type: 'group', group_id: Number(G), sender: { user_id: Number(OTHER), nickname: '次近图友' }, message: [PNG_SEG(), PNG_SEG()] }
          }
        }
        return { message_id: 1 }
      },
    },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => { hub.dispose(); fake.dispose(); rmSync(dir, { recursive: true, force: true }) })

  // 先由普通群友引用 91 与 93（各带 2 张图），不 @ 机器人；另外再重复引用一次 92 测试去重
  await qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(G), user_id: Number(OTHER), message_id: 201,
    sender: { user_id: Number(OTHER), nickname: '路人' },
    message: [{ type: 'reply', data: { id: '91' } }, { type: 'text', data: { text: '更早的无关图' } }],
  })
  await qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(G), user_id: Number(OTHER), message_id: 202,
    sender: { user_id: Number(OTHER), nickname: '路人乙' },
    message: [{ type: 'reply', data: { id: '93' } }, { type: 'text', data: { text: '第二条无关图' } }],
  })
  await qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(G), user_id: Number(OTHER), message_id: 203,
    sender: { user_id: Number(OTHER), nickname: '路人丙' },
    message: [{ type: 'reply', data: { id: '92' } }, { type: 'text', data: { text: '提前提了一嘴92' } }],
  })
  // 再由管理员 @ 机器人并引用 92（带 2 张图），同一合并窗口内触发
  await qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(G), user_id: Number(OWNER), message_id: 204,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [{ type: 'reply', data: { id: '92' } }, { type: 'at', data: { qq: BOT } }, { type: 'text', data: { text: '看看我引用的图' } }],
  })
  await new Promise((r) => setTimeout(r, 150))
  await settle()

  assert.equal(fake.turns.length, 1)
  const sources = fake.turns[0].imageSources.map((s) => s.label)
  assert.ok(sources.slice(0, 2).every((s) => s.includes('群消息 [4] 引用的原图')), `应优先带上 [4] 的引用图，实际: ${JSON.stringify(sources)}`)
  assert.ok(!sources.some((s) => s.includes('群消息 [3] 引用的原图')), `同一 replyId 不应重复附带: ${JSON.stringify(sources)}`)
  assert.ok(!sources.some((s) => s.includes('群消息 [1] 引用的原图')), `更早的背景引用不应挤掉当前请求: ${JSON.stringify(sources)}`)
})

test('合并转发异步展开结果写回原消息条目，不被同群友后续消息串台', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p0-fwd-'))
  process.env.AURABOT_DATA_DIR = dir
  process.env.AURABOT_WORKSPACE = join(dir, 'ws')
  const cfg = normalize({
    enabled: true, dryRun: false, ownerQQ: OWNER, botQQ: BOT,
    allow: { groups: [G], private: [] },
    merge: { enabled: true, groupWaitSec: 0.1, groupMaxSec: 0.3 },
    voice: { enabled: false }, titleFilter: { enabled: false }, stickers: { collect: false, autoChance: 0 },
  })
  const fake = createFakeDsh({ brain: async () => '[沉默]' })
  let releaseForward
  const forwardGate = new Promise((r) => { releaseForward = r })
  const hub = createHub({
    getConfig: () => cfg,
    dsh: fake.ctx,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: {
      connected: true,
      call: async (action) => {
        if (action === 'get_forward_msg') {
          await forwardGate
          return { messages: [{ sender: { user_id: 1001, nickname: '张三' }, message: [{ type: 'text', data: { text: '转发里的关键内容' } }] }] }
        }
        return { message_id: 1 }
      },
    },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => { hub.dispose(); fake.dispose(); rmSync(dir, { recursive: true, force: true }) })

  // 同一人先发一条带合并转发的消息，异步展开期间又发一条普通消息
  const first = qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(G), user_id: Number(OWNER), message_id: 301,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [{ type: 'at', data: { qq: BOT } }, { type: 'forward', data: { id: 'fwd-1' } }],
  })
  await new Promise((r) => setTimeout(r, 20))
  const second = qqIn(hub, {
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(G), user_id: Number(OWNER), message_id: 302,
    sender: { user_id: Number(OWNER), nickname: '管理员' },
    message: [{ type: 'text', data: { text: '第二条独立的话' } }],
  })
  releaseForward()
  await Promise.all([first, second])
  await new Promise((r) => setTimeout(r, 150))
  await settle()

  assert.equal(fake.turns.length, 1)
  const txt = fake.turns[0].userText
  assert.match(txt, /\[1\][\s\S]*转发里的关键内容[\s\S]*\[2\][\s\S]*第二条独立的话/)
})

test('resolveDrawImages 与多图显式参考：不支持多图的服务拒绝而非静默减图', async () => {
  await assert.rejects(() => resolveDrawImages({ images: ['last', ''] }, {}), /不能为空|不能留空/)

  const gen = createImageGen({
    getConfig: () => normalize({ imageGen: { enabled: true, provider: 'openai', baseUrl: 'https://img.example/v1', apiKey: 'k', model: 'dall-e-3' } }).imageGen ? normalize({ enabled: true, imageGen: { enabled: true, provider: 'openai', baseUrl: 'https://img.example/v1', apiKey: 'k', model: 'dall-e-3' } }) : {},
    log: { info() {}, warn() {}, debug() {} },
    fetchImpl: async () => new Response('{}'),
  })
  await assert.rejects(() => gen.generate('双人合照', { image: TINY_PNG, extra: [TINY_PNG], strictRefs: true }), /多张参考图|只支持 1 张/)
})

test('火山方舟 seedream 参考图走 /images/generations + JSON image 字段并关闭 watermark', async () => {
  let req
  const cfg = normalize({
    imageGen: { enabled: true, provider: 'seedream', apiKey: 'k', model: 'doubao-seedream-4-0-250828' },
  })
  const gen = createImageGen({
    getConfig: () => cfg,
    log: { info() {}, warn() {}, debug() {} },
    fetchImpl: async (url, init) => {
      req = { url, init, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG.toString('base64') }] }), { status: 200 })
    },
  })
  const out = await gen.generate('穿蓝色连衣裙', { image: TINY_PNG, extra: [TINY_PNG] })
  assert.deepEqual(out, TINY_PNG)
  assert.equal(req.url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  assert.equal(req.body.watermark, false)
  assert.equal(Array.isArray(req.body.image), true)
  assert.equal(req.body.image.length, 2)
  assert.match(req.body.image[0], /^data:image\/png;base64,/)
})

test('GIF 按需生图：allowGif 默认关闭；format=gif 请求专用参数并校验多帧返回与 .gif 落盘', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p0-gif-'))
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(normalize({}).imageGen.allowGif, false)
  assert.equal(drawFormat(), 'static')
  assert.equal(drawFormat('gif'), 'gif')
  assert.throws(() => drawFormat('webp'), /static|gif/)
  assert.equal(gifSizeFor('portrait', { shape: 'her' }), '384x576')
  assert.equal(GIF_FIELDS.output_format, 'gif')

  let seenBody
  const cfg = normalize({
    imageGen: { enabled: true, allowGif: true, provider: 'openai', baseUrl: 'https://img.example/v1', apiKey: 'k', model: 'gpt-image-1.5' },
  })
  const gen = createImageGen({
    getConfig: () => cfg,
    log: { info() {}, warn() {}, debug() {} },
    fetchImpl: async (_url, init) => {
      seenBody = JSON.parse(init.body)
      return new Response(JSON.stringify({ data: [{ b64_json: TWO_FRAME_GIF.toString('base64') }] }), { status: 200 })
    },
  })
  const gif = await gen.generate('挥手打招呼', { format: 'gif', shape: 'square' })
  assert.equal(seenBody.output_format, 'gif')
  assert.equal(seenBody.frame_count, 8)
  assert.equal(seenBody.size, '512x512')
  assert.equal(seenBody.response_format, undefined)

  const path = savePainting(gif, '挥手')
  assert.match(path, /\.gif$/)

  // 非多帧 GIF 返回（例如 PNG 静态图）明确报错说明
  const genStatic = createImageGen({
    getConfig: () => cfg,
    log: { info() {}, warn() {}, debug() {} },
    fetchImpl: async () => new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG.toString('base64') }] }), { status: 200 }),
  })
  await assert.rejects(() => genStatic.generate('挥手', { format: 'gif' }), /PNG 静态图/)

  // imageToolBlock 对小体积动图也应转静态首帧或拒绝传生 GIF（不能直接把 image/gif 塞给模型）
  let admitted
  const block = await imageToolBlock({
    attachments: {
      admitPromptContent: async (c) => {
        admitted = c
        return [{ ...c[0], attachment: { id: 'att-1' } }]
      },
    },
  }, TWO_FRAME_GIF)
  // 本机无 ffmpeg/sharp 时安全返回 null；有工具时转成 image/jpeg 静态预览
  assert.ok(block === null || admitted[0].mediaType === 'image/jpeg')
})
