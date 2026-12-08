import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, name.name)
    if (name.isDirectory()) walkFiles(full, out)
    else if (/\.(?:ts|tsx)$/.test(name.name)) out.push(full)
  }
  return out
}

test('client：TSX/CSS 模块能通过 esbuild 打回单文件入口，且每个导出组件都在里面', () => {
  execFileSync(process.execPath, [join(process.cwd(), 'scripts/build-client.mjs')], { stdio: 'pipe' })
  const out = readFileSync(join(process.cwd(), 'client/client.js'), 'utf8')
  assert.doesNotMatch(out, /@include /)
  assert.match(out, /window\.__ModuleLoader__\.load/)
  assert.match(out, /function Backup\(\{ toast \}\)/)
  assert.match(out, /立即备份/)
  const pagesDir = join(process.cwd(), 'client/src/pages')
  const pages = readdirSync(pagesDir).filter((name) => name.endsWith('.tsx'))
  assert.ok(pages.length >= 25, `页面源码太少：${pages.length}`)
  for (const file of walkFiles(join(process.cwd(), 'client/src'))) {
    const src = readFileSync(file, 'utf8')
    const fns = [...src.matchAll(/^export (?:async )?function (\w+)\(/gm)].map((m) => m[1])
    for (const fn of fns) assert.match(out, new RegExp(`function ${fn}\\(`), `${file} 里的 ${fn} 没编进 client.js`)
  }
  assert.ok(existsSync(join(process.cwd(), 'client/src/styles/index.css')))
  assert.match(out, /\.ab-root\s*\{/)
  assert.match(out, /var NAV_GROUPS = \[/)
})
