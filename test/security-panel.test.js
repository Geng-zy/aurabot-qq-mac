// 安全防护页源码契约：页签、组件、搜索索引、SSRF 模式配置与 host 注入都不能丢。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../client/client.js', import.meta.url), 'utf8')
const securityTsx = readFileSync(new URL('../client/src/pages/Security.tsx', import.meta.url), 'utf8')
const groupTsx = readFileSync(new URL('../client/src/pages/Group.tsx', import.meta.url), 'utf8')
const host = readFileSync(new URL('../src/host.js', import.meta.url), 'utf8')
// config.js 在 1.6.39 拆成三份：默认值 → config-defaults.js，归一化 → config-normalize.js
const defaults = readFileSync(new URL('../src/core/config-defaults.js', import.meta.url), 'utf8')
const normalize = readFileSync(new URL('../src/core/config-normalize.js', import.meta.url), 'utf8')

test('安全与本地运行页接上了页签、组件、搜索和 SSRF 模式配置', () => {
  assert.match(client, /id:\s*["']system["'][\s\S]*?id:\s*["']runtime["'],\s*label:\s*["']安全与本地运行["']/, '安全与本地运行要注册在系统组')
  assert.match(client, /runtime:\s*RuntimeHub/, '组件表缺 runtime → RuntimeHub')
  assert.match(client, /function Security\(/, '缺 Security 组件')
  assert.match(client, /id:\s*["']runtime["'][^\n]*search:\s*["'][^"']*SSRF/, '搜索索引缺安全防护关键词')
  assert.match(client, /runtime:\s*\[\s*["']security["'],\s*["']browser["'],\s*["']local["']\s*\]/, '安全与本地运行页的未保存改动没接上')
  // 默认值行本身会随新增字段变化，这里只锁「security 里有 ssrfMode: 'strict'」这个事实
  assert.match(defaults, /security:\s*\{[^}]*ssrfMode:\s*'strict'/, '缺 ssrfMode 默认值')
  assert.ok(normalize.includes("c.security.ssrfMode = c.security.ssrfMode === 'loose' ? 'loose' : 'strict'"), '缺 ssrfMode 归一化')
  assert.ok(host.includes('setSsrpMode('), 'host 没把 ssrfMode 注入 net.js')
})

test('危险命令确认放在安全防护页，不能藏在聊天页', () => {
  assert.ok(securityTsx.includes('security.dangerConfirm'), '安全防护页缺危险命令确认')
  assert.ok(!groupTsx.includes('security.dangerConfirm'), '聊天页不该再出现危险命令确认')
})

test('安全防护页：远端管理与可信反代有 UI，且配置走 security 段（首审 P1-3）', () => {
  // 首审指出 ext.panelRemoteAccess 不可用：config.js 会把 ext 下非对象值删掉，写进去就被删。
  // 所以这两个开关必须落在 security 段，并且面板要真的能改。
  assert.ok(client.includes('security.panelRemoteAccess'), '面板缺「允许远端访问」开关')
  assert.ok(client.includes('security.trustedProxy'), '面板缺「可信反向代理地址」输入框')
  assert.match(defaults, /security:\s*\{[^}]*panelRemoteAccess:\s*false/, 'security 段缺 panelRemoteAccess 默认值')
  assert.match(defaults, /security:\s*\{[^}]*trustedProxy:/, 'security 段缺 trustedProxy 默认值')
  assert.ok(normalize.includes('c.security.panelRemoteAccess = bool(c.security.panelRemoteAccess, false)'), 'panelRemoteAccess 没做归一化（会导致设置写不进去）')
  assert.ok(normalize.includes("c.security.trustedProxy = String(c.security.trustedProxy || '').trim()"), 'trustedProxy 没做归一化')
})
