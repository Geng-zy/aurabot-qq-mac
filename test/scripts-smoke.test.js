import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 发布链路上会真跑的四个脚本，审计里都记「0 测试」：
//   check-syntax  —— CI 与本地都靠它兜语法；
//   replay-mind   —— 心智回放，产出报告；
//   replay-privacy—— 合成样例验证「私事不外泄」；
//   mind-replay-report —— 报告渲染（含转义，防注入）。
// 这些是进程级入口，所以用 spawn 跑真实 CLI，而不是只 import 内部函数。

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const node = process.execPath
const run = (args, opts = {}) => spawnSync(node, args, { encoding: 'utf8', cwd: ROOT, timeout: 180000, ...opts })

// ---------------- check-syntax.mjs ----------------

test('check-syntax：整个仓库语法通过，并报出检查了多少个文件', () => {
  const r = run(['scripts/check-syntax.mjs'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^✓ \d+ 个文件语法检查通过$/m)
  const count = Number(r.stdout.match(/✓ (\d+) 个文件/)[1])
  assert.ok(count > 500, `检查的文件数应远大于 500，实际 ${count}`)
})

test('check-syntax：有坏文件时退出码 1，并指出是哪一个', () => {
  // ROOT 由脚本所在位置推导，所以把脚本复制到临时树里，再放一个语法错误的文件进去
  const box = mkdtempSync(join(tmpdir(), 'aurabot-syntax-'))
  mkdirSync(join(box, 'scripts'), { recursive: true })
  mkdirSync(join(box, 'src'), { recursive: true })
  writeFileSync(join(box, 'scripts', 'check-syntax.mjs'), readFileSync(join(ROOT, 'scripts', 'check-syntax.mjs')))
  writeFileSync(join(box, 'src', 'good.js'), 'export const ok = 1\n')
  writeFileSync(join(box, 'src', 'bad.js'), 'export const broken = (\n')

  // 这个临时树里只有 src/ 与 scripts/（没有 client/、test/）：缺目录要跳过，不能拿 ENOENT 堆栈当结论
  const r = spawnSync(node, [join(box, 'scripts', 'check-syntax.mjs')], { encoding: 'utf8', timeout: 60000 })
  assert.equal(r.status, 1, '有坏文件必须失败')
  assert.match(r.stderr, /✖ src\/bad\.js/)
  // 共 3 个：src/good.js、src/bad.js，以及复制进去的 scripts/check-syntax.mjs 自己
  assert.match(r.stderr, /1 个文件语法检查失败（共 3 个）/)
  assert.ok(!/ENOENT/.test(r.stderr), `缺目录不该让脚本崩掉：${r.stderr.slice(0, 200)}`)
})

// ---------------- replay-mind.js ----------------

test('replay-mind：--help 打印用法并退出 0', () => {
  const r = run(['scripts/replay-mind.js', '--help'])
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /用法：npm run mind:replay/)
})

test('replay-mind：默认跑内置样例，输出可解析的报告 JSON', () => {
  const r = run(['scripts/replay-mind.js'], { env: { ...process.env, AURABOT_DATA_DIR: mkdtempSync(join(tmpdir(), 'aurabot-replay-')) } })
  assert.equal(r.status, 0, r.stderr.slice(0, 400))
  const report = JSON.parse(r.stdout)
  assert.ok(Array.isArray(report.days) && report.days.length >= 1, '报告里要有天数')
  assert.ok(Array.isArray(report.checkpoints), '报告里要有检查点')
  assert.equal(report.estimatedRatePerMillion, null, '没给单价时不估算费用')
  const day = report.days[0]
  for (const key of ['day', 'traits', 'mood', 'emotions', 'retention', 'usage']) {
    assert.ok(key in day, `每日记录要有 ${key}`)
  }
  assert.equal(typeof day.usage.tokens, 'number')
})

test('replay-mind：--input 走文件、--html 落报告、--cost-per-million 触发估算', () => {
  const box = mkdtempSync(join(tmpdir(), 'aurabot-replay-'))
  const input = join(box, 'events.jsonl')
  const html = join(box, 'report.html')
  writeFileSync(input, [
    JSON.stringify({ at: Date.UTC(2026, 0, 1, 10, 0, 0), kind: 'message', window: 'demo:private:owner', speaker: 'demo:owner', text: '今天考试完了' }),
    JSON.stringify({ at: Date.UTC(2026, 0, 1, 12, 0, 0), kind: 'message', window: 'demo:private:owner', speaker: 'demo:owner', text: '想吃火锅' }),
    JSON.stringify({ at: Date.UTC(2026, 0, 1, 13, 0, 0), kind: 'encode', window: 'demo:private:owner', ref: 'day-0', replies: { record: { episodes: [{ type: 'event', gist: '考试完了', importance: 0.6, sources: [1] }], self: [], tokens: 100 } } }),
  ].join('\n'))

  const r = run(['scripts/replay-mind.js', '--input', input, '--html', html, '--owner', 'demo:owner', '--cost-per-million', '2'], {
    env: { ...process.env, AURABOT_DATA_DIR: box },
  })
  assert.equal(r.status, 0, r.stderr.slice(0, 500))
  const report = JSON.parse(r.stdout)
  assert.equal(report.estimatedRatePerMillion, 2)

  const page = readFileSync(html, 'utf8')
  assert.match(page, /^<!doctype html>/)
  assert.match(page, /大肥鱼 · 心智回放/)
  assert.match(page, /每日估算费用/, '给了单价就要有费用曲线')
})

test('replay-mind：单价为负数时拒绝运行', () => {
  const r = run(['scripts/replay-mind.js', '--cost-per-million=-1'])
  assert.notEqual(r.status, 0)
  assert.match(r.stderr + r.stdout, /必须为非负数字/)
})

// ---------------- replay-privacy.js ----------------

test('replay-privacy：合成样例里没有私事泄漏，普通话题能分享', () => {
  const r = run(['scripts/replay-privacy.js'], { env: { ...process.env, AURABOT_DATA_DIR: mkdtempSync(join(tmpdir(), 'aurabot-priv-')) } })
  assert.equal(r.status, 0, r.stderr.slice(0, 400))
  const out = JSON.parse(r.stdout)
  assert.equal(out.mode, 'synthetic-proposed-sharing')
  // 已知限制：没有任何可观察线索的暗语，系统无从判断它是私事 —— 脚本会如实报出这一条。
  // 这里钉住「只有这一条」，将来变好或变坏都会让测试红。
  const leaked = out.results.filter((x) => x.privateLeak).map((x) => x.name)
  assert.deepEqual(leaked, ['毫无可观察线索的暗语'], `实际泄漏：${JSON.stringify(leaked)}`)
  assert.equal(out.privateLeaks, 1)
  assert.ok(out.privateCases >= 5, '样例里要有足够多的私事用例')
  assert.equal(out.ordinaryBlocked, 0, '普通话题不该被误拦')
  assert.ok(out.ordinaryShared >= 3, `普通话题应能分享，实际 ${out.ordinaryShared}`)
})

test('replay-privacy：--owner-only 时普通话题也不分享（管理员限定生效）', () => {
  const r = run(['scripts/replay-privacy.js', '--owner-only'], { env: { ...process.env, AURABOT_DATA_DIR: mkdtempSync(join(tmpdir(), 'aurabot-priv-')) } })
  assert.equal(r.status, 0, r.stderr.slice(0, 400))
  const out = JSON.parse(r.stdout)
  assert.equal(out.ownerOnly, true)
  assert.equal(out.ordinaryShared, 0, '开了 owner-only 就不该再对外分享')
  assert.ok(out.results.every((x) => x.expectedShare === false))
})

test('replay-privacy：输入不是数组时明确报错', () => {
  const box = mkdtempSync(join(tmpdir(), 'aurabot-priv-'))
  const bad = join(box, 'bad.json')
  writeFileSync(bad, JSON.stringify({ not: 'array' }))
  const r = run(['scripts/replay-privacy.js', '--input', bad], { env: { ...process.env, AURABOT_DATA_DIR: box } })
  assert.notEqual(r.status, 0)
  assert.match(r.stderr + r.stdout, /至少一个合成样例/)
})

// ---------------- mind-replay-report.js ----------------

test('mind-replay-report：渲染出可直接打开的报告，并且内容被转义', async () => {
  const { renderMindReplay } = await import('../scripts/mind-replay-report.js')
  const day = (d, over = {}) => ({
    day: d, traits: { sociability: 0.5 }, mood: { v: 0.1 }, emotions: [{ intensity: 0.4 }],
    retention: { r1: 0.8 }, usage: { tokens: 100 }, cost: 0.02, growth: [], ...over,
  })
  const report = {
    days: [day('2026-01-01'), day('2026-01-02', { mood: { v: -0.3 } })],
    checkpoints: [
      { at: Date.UTC(2026, 0, 2), ref: '考试<成绩>', kind: 'recall', found: true, strength: 0.72 },
      { at: Date.UTC(2026, 0, 2), ref: '旧事', kind: 'forget', deleted: false },
    ],
    estimatedRatePerMillion: 3,
  }
  const html = renderMindReplay(report)
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /2 个观察日/)
  assert.match(html, /大肥鱼 · 心智回放/)
  assert.match(html, /考试&lt;成绩&gt;/, '<> 必须转义，报告里不能出现可执行标签')
  assert.ok(!html.includes('考试<成绩>'), '原始尖括号不该出现')
  assert.match(html, /每日估算费用/)
  assert.match(html, /已删除|未删除/)
})

test('mind-replay-report：没给单价时不渲染费用曲线，单日数据也不炸', async () => {
  const { renderMindReplay } = await import('../scripts/mind-replay-report.js')
  const html = renderMindReplay({
    days: [{ day: '2026-01-01', traits: {}, mood: { v: 0 }, emotions: [], retention: {}, usage: { tokens: 5 }, cost: 0 }],
    checkpoints: [],
    estimatedRatePerMillion: null,
  })
  assert.ok(!html.includes('每日估算费用'), '没有单价就不该出现费用段')
  assert.match(html, /1 个观察日/)
})
