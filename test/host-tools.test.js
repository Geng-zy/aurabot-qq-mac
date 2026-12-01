// 宿主全局工具的发现：RC.3 上四条路径都要能走通，且失败时要留痕（不能静默放宽权限）。
//
// 最脆的一条是「匹配宿主英文报错」——宿主改一个字就失效。所以把解析单独抽成
// parseKnownToolNames 并直接测；探测整体也测四种宿主形态。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { knownGlobalToolNames, parseKnownToolNames } from '../src/integration/host-tools.js'

const rc3Message = 'tools.restrict() names unknown global tool "aurabot__probe__"; known global tools: bash, read, web_search, (none)'

const agent = (tools) => ({ ctx: { tools } })

test('优先用 view(agent).restrictableNames', () => {
  const names = knownGlobalToolNames(agent({ view: () => ({ restrictableNames: new Set(['bash', 'other']) }) }))
  assert.deepEqual(names, ['bash', 'other'])
})

test('restrictableNames 没了，退到 view(agent).knownNames', () => {
  const names = knownGlobalToolNames(agent({ view: () => ({ knownNames: new Set(['web_search']) }) }))
  assert.deepEqual(names, ['web_search'])
})

test('两个字段都没有：用探针触发报错，从文案里读名单', () => {
  const names = knownGlobalToolNames(agent({
    view: () => ({}),
    restrict: () => { throw new Error(rc3Message) },
  }))
  assert.deepEqual(names, ['bash', 'read', 'web_search'], '(none) 要过滤掉')
})

test('宿主接受了探针、又没给名单：返回 null（未知），不假装是空', () => {
  const names = knownGlobalToolNames(agent({ view: () => ({}), restrict: () => () => {} }))
  assert.equal(names, null)
})

test('报错文案认不出：返回 null，并留一条 debug（不刷 warn）', () => {
  const debugs = []
  const names = knownGlobalToolNames(agent({
    view: () => ({}),
    restrict: () => { throw new Error('some totally different failure') },
  }), { log: { warn() {}, debug: (...a) => debugs.push(a.join(' ')) } })
  assert.equal(names, null)
  assert.equal(debugs.length, 1)
  assert.match(debugs[0], /认不出宿主报错/)
})

test('parseKnownToolNames 容忍引号、中文冒号与多种分隔符', () => {
  assert.deepEqual(parseKnownToolNames('known global tools: "tool_a", "tool_b"'), ['tool_a', 'tool_b'])
  assert.deepEqual(parseKnownToolNames('已知工具 known global tool：tool_x，tool_y'), ['tool_x', 'tool_y'])
  assert.deepEqual(parseKnownToolNames('known global tools: (none)'), [], '(none) 解析成空名单，不是 null')
})
