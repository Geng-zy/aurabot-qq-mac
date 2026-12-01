// 面板样式的死代码守卫：样式里定义的每个类名都要真的有人用。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = join(ROOT, 'client/src')
const STYLES_DIR = join(SRC, 'styles')

function walkFiles(dir, extRe, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, extRe, out)
    else if (extRe.test(entry.name)) out.push(full)
  }
  return out
}

function classesDefined() {
  const styles = walkFiles(STYLES_DIR, /\.css$/).map((f) => readFileSync(f, 'utf8')).join('\n')
  return new Set([...styles.matchAll(/\.(ab-[a-z0-9-]+)/g)].map((m) => m[1]))
}

function consumers() {
  return walkFiles(SRC, /\.(?:ts|tsx)$/).map((f) => readFileSync(f, 'utf8')).join('\n')
}

test('样式里的每个 .ab-* 类都有人用（防止删页面后样式堆积）', () => {
  const text = consumers()
  const used = new Set([...text.matchAll(/\b(ab-[a-z0-9-]+)\b/g)].map((m) => m[1]))
  // 动态拼接类名前缀也算用到
  const dynamic = [...text.matchAll(/(ab-[a-z0-9-]*)-?\$\{/g)].map((m) => m[1])
  const dead = [...classesDefined()].filter((c) => !used.has(c) && !dynamic.some((d) => d.startsWith(c) || c.startsWith(d)))
  assert.deepEqual(dead.sort(), [], `这些样式类没人用，删掉：\n${dead.sort().join(' ')}`)
})

test('变量定义不缺：用到的 --ab-* 变量都有声明', () => {
  const styles = walkFiles(STYLES_DIR, /\.css$/)
    .filter((f) => !f.endsWith('tokens.css'))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
  const tokens = readFileSync(join(STYLES_DIR, 'tokens.css'), 'utf8')
  const declared = new Set([...tokens.matchAll(/(--ab-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))
  const used = new Set([...styles.matchAll(/var\((--ab-[a-z0-9-]+)/g)].map((m) => m[1]))
  const missing = [...used].filter((v) => !declared.has(v))
  assert.deepEqual(missing, [], `这些 CSS 变量用了但没声明：\n${missing.join(' ')}`)
})
