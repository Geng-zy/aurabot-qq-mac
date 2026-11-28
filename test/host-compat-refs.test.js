import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 回归：2026-11-29 全仓验收 —— `docs/HOST-COMPAT.md` 把宿主包写成 `@deepseek-ai/dsh-desktop-runtime`，
// rc.3 里根本没有这个包（实际是 `dsh-desktop-host`），而没有任何机械检查盯着这类笔误。
// 这个测试把「文档 / cordis.patch.yml 里出现的每个 @deepseek-ai/dsh-* 都必须真实存在」固定下来。
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// 注意是 scoped 目录：包名目录直接躺在这里（dsh-persona 而不是 @deepseek-ai/dsh-persona）
const APP_MODULES = process.env.DSH_APP_MODULES
  || '/Applications/DeepSeek Harness.app/Contents/Resources/app/dsh/node_modules/@deepseek-ai'
const installed = existsSync(APP_MODULES)

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
// 通配写法（@deepseek-ai/dsh-*）会被正则截成 `@deepseek-ai/dsh-`，那是说明文字不是包名，剔掉
const namesIn = (text) => [...new Set([...text.matchAll(/@deepseek-ai\/[a-z0-9-]+/g)].map((m) => m[0]))]
  .filter((n) => !n.endsWith('-') && n.length > '@deepseek-ai/'.length + 2)
  .sort()

const compat = read('docs/HOST-COMPAT.md')
const patch = read('cordis.patch.yml')

test('文档与 cordis.patch.yml 里提到的宿主包在安装版里都真实存在', { skip: !installed && `没装 DSH（${APP_MODULES}）` }, () => {
  const referenced = [...new Set([...namesIn(compat), ...namesIn(patch)])]
  assert.ok(referenced.length >= 13, `只解析到 ${referenced.length} 个包名，解析逻辑可能失效`)
  const present = new Set(readdirSync(APP_MODULES))
  const missing = referenced.filter((name) => !present.has(name.replace('@deepseek-ai/', '')))
  assert.deepEqual(missing, [], `这些包在装好的宿主里不存在（文档写错了或版本不匹配）：\n${missing.join('\n')}`)
})

test('cordis.patch.yml 引用的 13 个 preset 包与 HOST-COMPAT 的清单一致', () => {
  const patchNames = namesIn(patch)
  const listedInDoc = namesIn(compat)
  const missingInDoc = patchNames.filter((n) => !listedInDoc.includes(n))
  assert.deepEqual(missingInDoc, [], `patch 用了但 HOST-COMPAT 没列：${missingInDoc.join('、')}`)
  assert.equal(patchNames.length, 13, `patch 里应有 13 个 preset 包，实际 ${patchNames.length}`)
})

test('HOST-COMPAT 写的宿主版本与安装版一致', { skip: !installed && `没装 DSH（${APP_MODULES}）` }, () => {
  const pkgPath = join(APP_MODULES, 'dsh', 'package.json')
  if (!existsSync(pkgPath)) return
  const version = JSON.parse(readFileSync(pkgPath, 'utf8')).version
  assert.ok(compat.includes(`\`${version}\``), `HOST-COMPAT 里没写当前安装的宿主版本 ${version}`)
})

test('HOST-COMPAT 不再把不存在的包写成完整包名', () => {
  // 勘误段落里保留「旧名字」是为了留痕，所以只禁完整包名，不禁止出现裸名称。
  assert.doesNotMatch(compat, /@deepseek-ai\/dsh-desktop-runtime/, 'rc.3 里没有这个包，实际是 dsh-desktop-host')
})
