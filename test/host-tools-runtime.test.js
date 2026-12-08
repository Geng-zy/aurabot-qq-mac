// 宿主全局工具发现的运行时可观测性：来源标注与只读全局视图探测。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeDiscovery, probeGlobalTools } from '../src/integration/host-tools.js'

const agent = (tools) => ({ ctx: { tools } })

test('describeDiscovery 给每条路径都标上来源', () => {
  assert.equal(describeDiscovery(agent({ view: () => ({ restrictableNames: new Set(['a']) }) })).source, 'restrictableNames')
  assert.equal(describeDiscovery(agent({ view: () => ({ knownNames: new Set(['a']) }) })).source, 'knownNames')
  const probe = describeDiscovery(agent({
    view: () => ({}),
    restrict: () => { throw new Error('tools.restrict() names unknown global tool "x"; known global tools: bash, read') },
  }))
  assert.equal(probe.source, 'probe')
  assert.deepEqual(probe.names, ['bash', 'read'])
  assert.equal(describeDiscovery(agent({ view: () => ({}), restrict: () => () => {} })).source, 'unknown')
})

test('probeGlobalTools：全局视图可直接问，不需要会话', () => {
  const ok = probeGlobalTools({ view: () => ({ restrictableNames: new Set(['bash']), knownNames: new Set(['bash', 'x']) }) })
  assert.equal(ok.view, 'ok')
  assert.deepEqual(ok.restrictableNames, ['bash'])
  assert.deepEqual(ok.knownNames, ['bash', 'x'])
  const broken = probeGlobalTools({ view: () => { throw new Error('boom') } })
  assert.equal(broken.view, 'none')
  assert.match(broken.error, /boom/)
  assert.deepEqual(probeGlobalTools(undefined), { view: 'none', restrictableNames: null, knownNames: null, error: '' })
})
