import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, utimesSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// core/logger 与 core/module-code 在审计里都记「0 测试」。
// logger：所有出站文案与调试信息都从这里过，脱敏、按天落盘、环形缓冲、保留天数清理都不能错。
// module-code：模块源码改写 + 作用域隔离是「模块拿不到内核控制面」的唯一保证（三审 #177）。

const dataDir = mkdtempSync(join(tmpdir(), 'aurabot-core-'))
process.env.AURABOT_DATA_DIR = dataDir

const { createLogger } = await import('../src/core/logger.js')
const { rewriteImports, scopeCoreForModule, lazyProxy, deepMerge } = await import('../src/core/module-code.js')

// ---------------- logger ----------------

test('logger：按天落盘、环形缓冲只留最近 500 条、监听器能收到每一条', () => {
  const seen = []
  const log = createLogger({ dsh: null })
  const off = log.onEntry((e) => seen.push(e))
  const child = log.child('测试区')
  child.info('第一句', { a: 1 })
  child.warn('第二句')
  child.debug('第三句')

  const recent = log.recent()
  assert.equal(recent.length, 3)
  assert.deepEqual(recent.map((e) => e.level), ['info', 'warn', 'debug'])
  assert.equal(recent[0].area, '测试区')
  assert.equal(recent[0].text, '第一句 {"a":1}', '非字符串参数按 JSON 拼进来')
  assert.equal(seen.length, 3, '监听器每条都收到')

  const files = readdirSync(join(dataDir, 'logs')).filter((n) => n.startsWith('aurabot-'))
  assert.equal(files.length, 1, '同一天只写一个文件')
  const line = readFileSync(join(dataDir, 'logs', files[0]), 'utf8').trim().split('\n').at(-1)
  assert.match(line, /\[debug\] \[测试区\] 第三句$/, '落盘格式：日期 时间 [级别] [区域] 正文')

  for (let i = 0; i < 620; i += 1) child.info('填充 ' + i)
  // 用大于环容量的 limit 取，才能看出环本身有没有裁剪（默认 limit=500 会把「没裁剪」也盖住）
  assert.equal(log.recent(9999).length, 500, '环形缓冲上限 500（多出来的真的被丢掉了）')
  assert.equal(log.recent(9999)[0].text, '填充 120', '留的是最近 500 条：3 条开头 + 620 条填充，最早应剩「填充 120」')
  assert.equal(log.recent(10).length, 10)
  assert.ok(log.recent()[499].text.includes('填充 619'), '留下的是最新的')

  off()
  child.info('关掉监听之后')
  assert.equal(seen.length, 623, '退订后不再收到')
})

test('logger：按级别与区域筛选', () => {
  const log = createLogger({ dsh: null })
  log.child('A').debug('a-debug')
  log.child('A').error('a-error')
  log.child('B').info('b-info')

  assert.deepEqual(log.recent(50, { area: 'A' }).map((e) => e.text), ['a-debug', 'a-error'])
  assert.deepEqual(log.recent(50, { level: 'warn' }).map((e) => e.text), ['a-error'], 'warn 及以上才留下')
  assert.deepEqual(log.recent(50, { level: 'error' }).map((e) => e.text), ['a-error'])
  assert.deepEqual(log.recent(50, { area: 'B', level: 'error' }), [])
})

test('logger：文本先脱敏，密钥不会落盘', () => {
  const log = createLogger({ dsh: null })
  log.child('脱敏').info('token=sk-abcdefghijklmnopqrstuvwxyz012345')
  const text = log.recent().at(-1).text
  assert.ok(!text.includes('sk-abcdefghijklmnopqrstuvwxyz012345'), `不该出现原始密钥：${text}`)
  assert.ok(text.includes('token='), '保留字段名，方便排查')
})

test('logger：超过保留天数的日志文件会被清掉', () => {
  const dir = join(dataDir, 'logs')
  mkdirSync(dir, { recursive: true })
  const old = join(dir, 'aurabot-2000-01-01.log')
  writeFileSync(old, 'old', 'utf8')
  const past = new Date('2000-01-02T00:00:00Z')
  utimesSync(old, past, past)

  const log = createLogger({ dsh: null, retainDays: 14 })
  log.child('清理').info('触发一次写入，顺带清理')
  assert.ok(!readdirSync(dir).includes('aurabot-2000-01-01.log'), '过期文件应被删除')
})

test('logger：同时转发给 DSH 的 logger，但 debug 不转', () => {
  const sent = []
  const dsh = { logger: { info: (...a) => sent.push(['info', ...a]), warn: (...a) => sent.push(['warn', ...a]), error: (...a) => sent.push(['error', ...a]) } }
  const log = createLogger({ dsh })
  log.child('转发').info('i')
  log.child('转发').warn('w')
  log.child('转发').error('e')
  log.child('转发').debug('d')
  assert.deepEqual(sent.map((x) => x[0]), ['info', 'warn', 'error'])
  assert.equal(sent[0][1], 'aurabot[转发]: i')
})

// ---------------- module-code：rewriteImports ----------------

test('rewriteImports：插件内部的相对 import 改成走 __lib，外部包不动', () => {
  const code = [
    "import { a, b } from './helper.js'",
    "import def, { c } from '../core/x.js'",
    "import * as ns from './ns.js'",
    "import onlyDef from './only.js'",
    "import { keepMe } from 'node:fs'",
  ].join('\n')
  const out = rewriteImports(code, 'modules/m1/index.js')
  assert.match(out, /^const __lib = globalThis\.aurabot\.lib/)
  assert.match(out, /const \{ a, b \} = __lib\('modules\/m1\/helper\.js'\)/)
  assert.match(out, /const def = __lib\('modules\/core\/x\.js'\)\.default/)
  assert.match(out, /const \{ c \} = __lib\('modules\/core\/x\.js'\)/)
  assert.match(out, /const ns = __lib\('modules\/m1\/ns\.js'\)/)
  assert.match(out, /const onlyDef = __lib\('modules\/m1\/only\.js'\)\.default/)
  assert.match(out, /import \{ keepMe \} from 'node:fs'/, '外部包保持原样')
})

test('rewriteImports：保留名单里的键不改写（模块之间互相引用自己的文件）', () => {
  const out = rewriteImports("import { a } from './keep.js'", 'modules/m1/index.js', new Set(['modules/m1/keep.js']))
  assert.ok(!out.includes('__lib'), 'keep 命中就不该插入 __lib 前缀')
  assert.match(out, /import \{ a \} from '\.\/keep\.js'/)
})

test('rewriteImports：动态 import 与 new URL 指回插件目录', () => {
  const out = rewriteImports("const m = await import('./dyn.js')\nconst u = new URL('./data/x.py', import.meta.url)", 'modules/m1/index.js')
  assert.match(out, /Promise\.resolve\(__lib\('modules\/m1\/dyn\.js'\)\)/)
  assert.match(out, /new URL\('modules\/m1\/data\/x\.py', globalThis\.aurabot\.src\)/)
})

test('rewriteImports：没有需要改的地方时不插入 __lib 前缀', () => {
  const code = "import { readFileSync } from 'node:fs'"
  assert.equal(rewriteImports(code, 'modules/m1/index.js'), code)
})

test('rewriteImports：as 别名改成解构重命名', () => {
  const out = rewriteImports("import { a as b } from './h.js'", 'modules/m1/index.js')
  assert.match(out, /const \{ a: b \} = __lib\('modules\/m1\/h\.js'\)/)
})

// ---------------- module-code：scopeCoreForModule ----------------

function mkCore() {
  const calls = []
  const hub = {
    chatOfSession: (id) => 'chat-' + id,
    sendText: (...a) => { calls.push(a); return 'ok' },
    get level() { return 3 },
    set level(v) { calls.push(['set', v]) },
    someValue: 42,
    runSubagentTurn: () => { throw new Error('模块不该直接拿到这个') },
    subagentFor: (id) => (name) => `ran:${id}:${name}`,
  }
  const core = {
    hub,
    bridge: { ping: () => 'pong' },
    modules: { secret: true },
    mindFor: () => ({}),
    setConfig: () => 'no',
    getConfig: () => ({ nested: { deep: 1 } }),
  }
  return { core, calls }
}

test('scopeCoreForModule：hub 转发可用，但原始委派入口不下发', () => {
  const { core, calls } = mkCore()
  const scoped = scopeCoreForModule(core, 'm1')
  assert.equal(scoped.hub.chatOfSession('9'), 'chat-9')
  assert.equal(scoped.hub.sendText('a', 'b'), 'ok')
  assert.deepEqual(calls[0], ['a', 'b'], 'this 绑在原始 hub 上')
  assert.equal(scoped.hub.level, 3, '取值器透传')
  assert.equal(scoped.hub.someValue, 42)
  // 原始入口不下发：subagentFor 被跳过，runSubagentTurn 换成固定模块 id 的安全包装（见下一条用例）
  assert.equal(scoped.hub.subagentFor, undefined, '原始委派入口必须拿不到')
  assert.equal(typeof scoped.hub.runSubagentTurn, 'function')
  assert.notEqual(scoped.hub.runSubagentTurn, core.hub.runSubagentTurn, '拿到的不是原始函数')
})

test('scopeCoreForModule：补一个固定模块 id 的 runSubagentTurn', () => {
  const { core } = mkCore()
  const scoped = scopeCoreForModule(core, 'm1')
  const fn = Object.getOwnPropertyDescriptor(scoped.hub, 'runSubagentTurn').value
  assert.equal(fn('name', 'title', 'prompt'), 'ran:m1:name')
})

test('scopeCoreForModule：控制面属性被藏掉，原型链也摸不回去', () => {
  const { core } = mkCore()
  const scoped = scopeCoreForModule(core, 'm1')
  assert.equal(scoped.modules, undefined)
  assert.equal(scoped.mindFor, undefined)
  assert.equal(scoped.setConfig, undefined)
  assert.ok(!Object.keys(scoped).includes('modules'), 'ownKeys 里也不该出现')
  assert.equal('modules' in scoped, false)
  assert.equal(Object.getPrototypeOf(scoped), null, 'getPrototypeOf 掐成 null')
  assert.equal(scoped.bridge.ping(), 'pong', '其余属性照常转发')
})

test('scopeCoreForModule：getConfig 给只读快照，改副本不影响内核', () => {
  const { core } = mkCore()
  const scoped = scopeCoreForModule(core, 'm1')
  const snap = scoped.getConfig()
  assert.deepEqual(snap, { nested: { deep: 1 } })
  snap.nested.deep = 999
  assert.equal(core.getConfig().nested.deep, 1, '快照被改也不影响原对象')
})

test('scopeCoreForModule：没有 hub 时返回空对象（模块不会拿到半成品）', () => {
  assert.deepEqual(scopeCoreForModule({}, 'm1'), {})
  assert.deepEqual(scopeCoreForModule(null, 'm1'), {})
})

// ---------------- module-code：lazyProxy / deepMerge ----------------

test('lazyProxy：模块没在跑时属性都是 undefined，函数调用也不会炸', () => {
  let target = null
  const p = lazyProxy(() => target)
  assert.equal(p.add, undefined)
  assert.equal(p.add?.('x'), undefined, '可选调用链下不该抛')
  assert.equal('add' in p, false)

  target = { add: (x) => 'added:' + x, value: 7 }
  assert.equal(p.add('y'), 'added:y')
  assert.equal(p.value, 7)
  assert.equal('add' in p, true)
})

test('deepMerge：对象递归合并、数组整体替换、危险键被忽略', () => {
  const merged = deepMerge({ a: 1, nested: { x: 1, y: 2 }, arr: [1, 2] }, { nested: { y: 3 }, arr: [9], b: 2 })
  assert.deepEqual(merged, { a: 1, nested: { x: 1, y: 3 }, arr: [9], b: 2 })

  const proto = deepMerge({ safe: 1 }, JSON.parse('{"__proto__":{"polluted":true},"constructor":{"x":1},"prototype":{"y":1}}'))
  assert.deepEqual(proto, { safe: 1 }, '__proto__ / constructor / prototype 都不能被写进来')
  assert.equal({}.polluted, undefined, '全局原型没被污染')

  assert.deepEqual(deepMerge({ a: 1 }, undefined), { a: 1 }, 'over 为 undefined 时返回 base')
  assert.equal(deepMerge({ a: 1 }, 5), 5, 'over 不是对象时直接覆盖')
})
