#!/usr/bin/env node
// 分组测试运行器：默认将独立单测按 4 并发提速执行，test/e2e.test.js 单独严格串行执行，兼顾速度与隔离稳定性。
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const E2E_FILE = 'test/e2e.test.js'

function collectTests(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectTests(full, out)
    else if (entry.name.endsWith('.test.js')) out.push(relative(ROOT, full).replace(/\\/g, '/'))
  }
  return out.sort()
}

const args = new Set(process.argv.slice(2))
const runFastOnly = args.has('--fast')
const runE2eOnly = args.has('--e2e')
const allTests = collectTests(join(ROOT, 'test'))
const unitTests = allTests.filter((f) => f !== E2E_FILE)

/** @param {string[]} files @param {number} concurrency @param {string} label */
function runGroup(files, concurrency, label) {
  if (!files.length) return 0
  const started = Date.now()
  const res = spawnSync(
    process.execPath,
    ['--test', `--test-concurrency=${concurrency}`, '--test-timeout=120000', ...files],
    { cwd: ROOT, stdio: 'inherit' },
  )
  const sec = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`[test] ${label}：${files.length} 个文件完成（${sec}s，exit=${res.status ?? 1}）`)
  return res.status ?? 1
}

let code = 0
if (!runE2eOnly) {
  code = runGroup(unitTests, 4, '并行单测')
}
if (!runFastOnly && code === 0) {
  code = runGroup([E2E_FILE].filter((f) => allTests.includes(f)), 1, '串行 E2E')
}
process.exit(code)
