import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChatLog } from '../src/chat/chat-log.js'
import { createTasks } from '../src/core/tasks.js'
import { flushUsage, initUsage, recordUsage } from '../src/core/usage.js'
import { loadLibrary, saveLibrary } from '../src/features/sticker-library.js'
import { createKnowledge } from '../src/features/knowledge.js'
import { listPaintings, prunePaintings, savePainting } from '../src/features/paintings.js'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex')

test('2.1 chatLogOf 逐行容错解析 JSONL：单行损坏仅跳过并 warn，不丢整天记录', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p2c3-chatlog-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    rmSync(dir, { recursive: true, force: true })
  })

  const warns = []
  const chatLog = createChatLog({
    getConfig: () => ({ ownerQQ: '1', memory: { keepChatlogDays: 7 } }),
    log: { info() {}, debug() {}, warn: (...a) => warns.push(a.join(' ')) },
    cleaningFor: () => ({}),
  })
  const day = '2026-12-07'
  const logFile = join(dir, 'chatlog', `${day}.jsonl`)
  mkdirSync(join(dir, 'chatlog'), { recursive: true })
  writeFileSync(logFile, [
    JSON.stringify({ t: 1000, chatId: 'qq:private:1', who: 'owner', text: '第一句' }),
    '{"t":1500,"chatId":"qq:private:1","text":"truncated',
    'not json at all',
    JSON.stringify({ t: 2000, chatId: 'qq:private:1', who: 'bot', text: '第二句' }),
  ].join('\n') + '\n', 'utf8')

  const entries = chatLog.chatLogOf(day)
  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map((x) => x.text), ['第一句', '第二句'])
  assert.equal(warns.length, 1)
  assert.match(warns[0], /2 行损坏/)
})

test('2.2 关键状态文件（creative-tasks / usage / stickers/index / sessions）原子 durable 落盘且不吞写盘错误', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p2c3-durable-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    rmSync(dir, { recursive: true, force: true })
  })

  // creative-tasks.json
  const tasksFile = join(dir, 'creative-tasks.json')
  const tasks = createTasks({ file: tasksFile })
  const job = tasks.start({ kind: 'draw', chatId: 'qq:private:1', requesters: ['1'], run: async () => ({ ok: true }) })
  assert.equal(job.ok, true)
  assert.ok(job.taskId)
  assert.equal(existsSync(tasksFile), true)
  assert.equal(readdirSync(dir).some((f) => f.includes('.tmp-')), false)
  tasks.dispose()

  // stickers/index.json
  saveLibrary({ items: [{ md5: 'abc', file: 'abc.png', name: '笑' }] })
  assert.equal(loadLibrary().items.length, 1)

  // usage.json flushUsage() 真实写盘且出错抛异常不静默吞掉
  initUsage()
  recordUsage({ module: '聊天', usage: { inputTokens: 100, outputTokens: 20 } })
  flushUsage()
  assert.equal(existsSync(join(dir, 'usage.json')), true)

  if (process.getuid?.() !== 0) {
    // 阻塞 stickers/index.json 写盘（目录只读）时必须抛出而非吞错
    const stDir = join(dir, 'stickers')
    chmodSync(stDir, 0o555)
    try {
      assert.throws(() => saveLibrary({ items: [] }))
    } finally {
      chmodSync(stDir, 0o755)
    }

    // tasks.createTasks 目标文件为目录时写盘报错且向外抛出
    const dirAsFile = join(dir, 'dir-as-file')
    mkdirSync(dirAsFile)
    const badTasks = createTasks({ file: dirAsFile })
    assert.throws(() => badTasks.start({ kind: 'draw', chatId: 'qq:private:1', requesters: ['1'], run: async () => ({ ok: true }) }))
    badTasks.dispose()
  }
})

test('2.3 knowledge 原子写入 + mtime/size 缓存命中与失效；paintings 原子写 + 可选保留上限', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p2c3-kp-'))
  const prev = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (prev === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prev
    rmSync(dir, { recursive: true, force: true })
  })

  const kb = createKnowledge()
  const noteRes = kb.createNote('guide', '这里写了一段关于蓝鲸的笔记', { scope: 'all' })
  assert.equal(noteRes.ok, true)
  assert.equal(kb.search('蓝鲸', { admin: true }).length, 1)
  assert.equal(kb.search('蓝鲸', { admin: true }).length, 1) // 第二次走缓存命中

  // 变更文件内容和尺寸/mtime 后，缓存自动失效并搜到新关键词
  const fullNote = join(dir, 'knowledge', noteRes.path)
  appendFileSync(fullNote, '\n补充一句：极光咖啡馆', 'utf8')
  const nowSec = Date.now() / 1000 + 2
  utimesSync(fullNote, nowSec, nowSec)
  assert.equal(kb.search('极光咖啡馆', { admin: true }).length, 1)

  assert.equal(kb.setScope(noteRes.path, 'private').ok, true)
  assert.equal(kb.search('极光咖啡馆', { chatId: 'qq:group:1', admin: false }).length, 0)
  assert.equal(kb.search('极光咖啡馆', { chatId: 'qq:private:1', admin: false }).length, 1)

  // 安全回归：knowledge 拒绝符号链接越界读取；chatLogOf 拒绝 ../ 路径穿越
  const outsideFile = join(dir, 'secret.md')
  writeFileSync(outsideFile, 'TOP_SECRET', 'utf8')
  const escapeLink = join(dir, 'knowledge', 'raw', 'escape.md')
  symlinkSync(outsideFile, escapeLink)
  assert.equal(kb.read('raw/escape.md', { admin: true }), null)
  const log = createChatLog({ getConfig: () => ({}) })
  assert.deepEqual(log.chatLogOf('../secret'), [])

  // paintings：默认 maxKeep=0 与 小数 0<maxKeep<1 不误删；传入 maxKeep=2 时裁剪最旧画作
  const f1 = savePainting(PNG, '第一张', { now: new Date(2026, 10, 1, 10, 0, 0) })
  const f2 = savePainting(PNG, '第二张', { now: new Date(2026, 10, 2, 10, 0, 0) })
  const f3 = savePainting(PNG, '第三张', { now: new Date(2026, 10, 3, 10, 0, 0) })
  assert.ok(f1 && f2 && f3)
  assert.equal(prunePaintings(0), 0)
  assert.equal(prunePaintings(0.5), 0)
  assert.equal(listPaintings().total, 3)

  const f4 = savePainting(PNG, '第四张', { now: new Date(2026, 10, 4, 10, 0, 0), maxKeep: 2 })
  assert.ok(f4)
  const rest = listPaintings().items.map((x) => x.prompt)
  assert.deepEqual(rest, ['第四张', '第三张'])
  assert.equal(existsSync(f1), false)
  assert.equal(existsSync(f2), false)
})
