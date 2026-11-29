import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

// 回归：2026-11-29 R1 第四刀 —— 面板「页面模型」从 araubotPage 抽成纯函数。
// 它是纯派生（只看模块列表 / 可见页签 / 草稿与配置），抽出来就能直接断言，
// 不用起 React、不用渲染。等价性靠 ui-shot 与面板测试兜，这里锁语义。
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
// 只拼真正需要的两份：navData（NAV_GROUPS/TABS 真身）+ pageModel（被测算的纯函数）。
// zzTabMeta 里的 TAB_CONTENT/TAB_KEYS 引用所有页面组件，在沙箱里没有真身，改为下面桩掉。
const parts = ['navData.js', 'pageModel.js']
const read = (f) => readFileSync(join(ROOT, 'client', 'parts', f), 'utf8')

// 这些片段共享同一个 factory 作用域；用 vm 把它们按构建顺序拼起来，补上运行期依赖即可。
const stub = `
  const h = (type, props, ...kids) => ({ type, props, kids })
  const cx = (...a) => a.filter(Boolean).join(' ')
  const getPath = (o, p) => String(p).split('.').reduce((x, k) => (x == null ? undefined : x[k]), o)
  const ExtPage = 'ExtPage'
  const TAB_KEYS = { overview: ['enabled'], mindsettings: ['mind'] }
  const moduleSearchText = (m) => [m.description, ...(m.settings || []).map((s) => s.label)].filter(Boolean).join(' ')
  const TAB_CONTENT = { overview: 'Overview', now: 'MindNow', mindsettings: 'MindSettings', market: 'Market', knowledge: 'Knowledge', connect: 'Connect', modules: 'Modules' }
`
const source = stub + parts.map(read).join('\n') + '\nthis.buildPageModel = buildPageModel'
const sandbox = {}
runInNewContext(source, sandbox)
const buildPageModel = sandbox.buildPageModel

const tabs = [
  { id: 'overview', group: 'home' },
  { id: 'now', group: 'mind' },
  { id: 'mindsettings', group: 'identity' },
]

test('自定义面板挂到它声明的页面，未声明的进「扩展」组', () => {
  const mods = [
    { id: 'panel-on-now', name: '挂在她现在', tab: 'now', running: 'user', panel: true, settings: [] },
    { id: 'panel-alone', name: '独立面板', description: '独立面板的描述', running: 'user', panel: true, settings: [{ label: '开关' }] },
    { id: 'off-one', name: '关着的', tab: 'now', running: 'off', panel: true, settings: [] },
  ]
  const m = buildPageModel({ mods, tabs, tab: 'overview', draft: {}, cfg: {}, dirty: false })
  assert.deepEqual([...m.embeddedModules.now].map((x) => x.id), ['panel-on-now'], '声明了 now 且开着的面板挂到 now')
  assert.deepEqual([...m.extTabs].map((t) => t.id), ['ext:panel-alone'], '没声明页面的进扩展组')
  assert.equal(m.extTabs[0].label, '独立面板')
  assert.equal(m.extTabs[0].group, 'extensions')
  assert.match(m.extTabs[0].search, /独立面板的描述/, '搜索文本拼 description')
  assert.match(m.extTabs[0].search, /开关/, '也拼 settings 的 label')
  assert.ok(![...m.groups].some((g) => [...g.pages].some((p) => p.id === 'off-one')), '关着的模块不出现在导航里')
})

test('内置扩展面板：running=builtin 且有 panel 才算；user 模块要有 settings 或 panel', () => {
  const mods = [
    { id: 'b1', name: 'builtin 有面板', running: 'builtin', panel: true },
    { id: 'b2', name: 'builtin 没面板', running: 'builtin' },
    { id: 'u1', name: 'user 有设置', running: 'user', settings: [{ label: 'x' }] },
    { id: 'u2', name: 'user 什么都没有', running: 'user', builtin: true },
  ]
  const m = buildPageModel({ mods, tabs, tab: 'overview', draft: {}, cfg: {}, dirty: false })
  const ids = [...m.extTabs].map((t) => t.id)
  assert.deepEqual(ids.sort(), ['ext:b1', 'ext:u1'], 'b2 与 u2 不该出现')
})

test('当前页与正文组件：内置页用 TAB_CONTENT，扩展页用 ExtPage', () => {
  const mods = [{ id: 'solo', name: '独立', running: 'user', panel: true, settings: [] }]
  const builtin = buildPageModel({ mods, tabs, tab: 'mindsettings', draft: {}, cfg: {}, dirty: false })
  assert.equal(builtin.current.id, 'mindsettings')
  assert.equal(builtin.group.id, 'identity')
  assert.equal(builtin.body, 'MindSettings', '内置页正文来自 TAB_CONTENT')

  const ext = buildPageModel({ mods, tabs, tab: 'ext:solo', draft: {}, cfg: {}, dirty: false })
  assert.equal(ext.current.id, 'ext:solo')
  assert.equal(ext.current.ext, 'solo')
  assert.equal(ext.body, 'ExtPage', '扩展页正文是 ExtPage')

  const fallback = buildPageModel({ mods, tabs, tab: '没有这一页', draft: {}, cfg: {}, dirty: false })
  assert.equal(fallback.current.id, 'overview', '认不出的页签回落到第一页')
})

test('脏标记：只认本页关心的键；扩展页比整块 ext；没有改动时一律 false', () => {
  const mods = [{ id: 'solo', name: '独立', tab: 'now', running: 'user', panel: true, settings: [] }]
  const cfg = { enabled: true, mind: { a: 1 }, ext: { solo: { x: 1 }, other: { y: 2 } } }
  const clean = buildPageModel({ mods, tabs, tab: 'overview', draft: cfg, cfg, dirty: false })
  assert.equal(clean.tabDirty('overview'), false, '没有 dirty 时永远是 false')
  assert.equal(clean.tabDirty('ext:solo'), false)

  const dirtyDraft = { enabled: false, mind: { a: 1 }, ext: { solo: { x: 9 }, other: { y: 2 } } }
  const dirty = buildPageModel({ mods, tabs, tab: 'overview', draft: dirtyDraft, cfg, dirty: true })
  assert.equal(dirty.tabDirty('overview'), true, 'enabled 变了 → overview 脏')
  assert.equal(dirty.tabDirty('mindsettings'), false, 'mind 没变 → mindsettings 不脏')
  assert.equal(dirty.tabDirty('ext:solo'), true, '扩展自己的 ext 变了 → 那个扩展页脏')
  assert.equal(dirty.tabDirty('ext:other'), false)
})
