// 全仓语法检查：并发 node --check 每个 .js / .mjs / .cjs 源文件。
// 用法：node scripts/check-syntax.mjs
import { execFile } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { cpus } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const TARGETS = ['src', 'scripts', 'client', 'test']
const SKIP = new Set(['node_modules', '.git', 'models', 'assets'])

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) yield* walk(full)
    else if (/\.(?:js|mjs|cjs)$/.test(name)) yield full
  }
}

const files = []
for (const folder of TARGETS) {
  if (!existsSync(join(ROOT, folder))) continue
  for (const file of walk(join(ROOT, folder))) files.push(file)
}

const workers = Math.max(2, Math.min(16, cpus().length || 4))
let idx = 0
let failed = 0
const errors = []

async function runWorker() {
  while (idx < files.length) {
    const file = files[idx++]
    try {
      await execFileAsync(process.execPath, ['--check', file], { encoding: 'utf8' })
    } catch (err) {
      failed += 1
      const e = /** @type {{ stderr?: string, stdout?: string, message?: string }} */ (err)
      errors.push(`✖ ${relative(ROOT, file)}\n${e.stderr || e.stdout || e.message || ''}`)
    }
  }
}

await Promise.all(Array.from({ length: Math.min(workers, Math.max(1, files.length)) }, () => runWorker()))
for (const msg of errors) console.error(msg)
if (failed) {
  console.error(`\n${failed} 个文件语法检查失败（共 ${files.length} 个）`)
  process.exit(1)
}
console.log(`✓ ${files.length} 个文件语法检查通过`)
