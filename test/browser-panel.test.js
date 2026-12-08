// 浏览器开关已合入安全防护页：页签、组件、搜索索引与全局配置 browser.useDshSidebar 的默认值与归一化都不能丢。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
const securityTsx = readFileSync(new URL('../client/src/pages/Security.tsx', import.meta.url), 'utf8')
// 1.6.39 起 config.js 拆成三份：默认值 → config-defaults.js，归一化 → config-normalize.js，
// 读写门面留在 config.js。契约测试按「这段代码现在住哪」读取。
const defaults = readFileSync(new URL('../src/core/config-defaults.js', import.meta.url), 'utf8')
const normalize = readFileSync(new URL('../src/core/config-normalize.js', import.meta.url), 'utf8')

test('DSH 侧边浏览器开关已合入安全与本地运行页并接入搜索索引与脏检查', () => {
  assert.match(client, /id:\s*["']system["'][\s\S]*?id:\s*["']runtime["'],\s*label:\s*["']安全与本地运行["']/, '安全与本地运行页要注册在系统组')
  assert.match(client, /runtime:\s*RuntimeHub/, '组件表缺 runtime → RuntimeHub')
  assert.match(client, /function Security\(/, '缺 Security 组件')
  assert.match(client, /id:\s*["']runtime["'][^\n]*search:\s*["'][^"']*侧边栏/, '搜索索引缺浏览器关键词')
  assert.match(client, /runtime:\s*\[\s*["']security["'],\s*["']browser["'],\s*["']local["']\s*\]/, '安全与本地运行页未接入 browser 段脏检查')
  assert.doesNotMatch(client, /id:\s*["']browser["'],\s*label:\s*["']浏览器["']/, '独立浏览器菜单项应已合并移除')
})

test('全局开关落在 browser 段：默认关 + 归一化补默认值', () => {
  assert.match(defaults, /browser:\s*\{\s*useDshSidebar:\s*false\s*\}/, 'DEFAULTS 缺 browser.useDshSidebar: false')
  assert.ok(normalize.includes("c.browser.useDshSidebar = bool(c.browser.useDshSidebar, false)"), '缺 browser.useDshSidebar 归一化')
  assert.ok(normalize.includes('if (!isObj(c.browser)) c.browser = {}'), '老配置缺 browser 段兜底')
})

test('面板开关改的就是 browser.useDshSidebar，且开关卡片文案齐全', () => {
  assert.ok(securityTsx.includes('draft.browser.useDshSidebar'), '面板没读 browser.useDshSidebar')
  assert.ok(securityTsx.includes("'browser.useDshSidebar'"), '面板没写 browser.useDshSidebar')
  assert.ok(client.includes('DSH 侧边浏览器'), '缺「DSH 侧边浏览器」说明文案')
  assert.ok(client.includes('Agent 浏览器'), '缺画面入口（DSH 右侧 Agent 浏览器）提示')
})
