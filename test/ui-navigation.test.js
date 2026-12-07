// UI 结构契约：人格卡与自我合并，设置按用途分组，旧 character 书签仍能落到新页。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
const params = readFileSync(new URL('../src/mind/params.js', import.meta.url), 'utf8')

test('人格卡与自我合并成一个入口，旧 character 页自动落到 selfmind', () => {
  assert.match(source, /id:\s*["']selfmind["'],\s*label:\s*["']人格与自我["']/)
  assert.doesNotMatch(source, /id:\s*["']character["'],\s*label:\s*["']人格卡["']/)
  assert.match(source, /function Identity\(/)
  assert.match(source, /id === ["']character["']\)\s*id = ["']selfmind["']/)
})

test('平台总览按需添加平台，统一 QQ 页兼容旧 connect/diary 入口，QQ 会话改名为会话', () => {
  assert.match(source, /id:\s*["']platforms["'],\s*label:\s*["']平台总览["']/)
  assert.match(source, /id:\s*["']qq["'],\s*label:\s*["']会话["']/)
  assert.match(source, /function Platforms\(/)
  assert.match(source, /function QqPlatform\(/)
  assert.match(source, /function PlatformPickerDialog\(/)
  assert.match(source, /normalizeTabRoute\(/)
  assert.match(source, /platform:qq/)
})

test('设置按模型、预算、本地模型和会话分开', () => {
  assert.match(params, /id: 'models', label: '模型与思考'/)
  assert.match(params, /id: 'budget', label: '后台与预算'/)
  assert.match(params, /id: 'local', label: '本地模型'/)
  assert.match(params, /id: 'session', label: '会话与上下文'/)
})
