import type React from 'react'
import { getPath } from './format'
import { NAV_GROUPS, TABS, moduleSearchText, type NavPage } from './navData'
import { TAB_CONTENT, TAB_KEYS } from './tabContent'

export interface BuildPageModelInput {
  mods?: any[]
  tabs: NavPage[]
  tab: string
  draft: any
  cfg: any
  dirty: boolean
  tabContent?: Record<string, React.ComponentType<any>>
  tabKeys?: Record<string, string[]>
  extPage?: React.ComponentType<any> | null
}

// 面板的「页面模型」：哪些页可见、扩展面板挂到哪一页、当前页与它的正文组件。
// 纯派生模块，由 test/client-page-model.test.js 直接断言。
export function buildPageModel({
  mods,
  tabs,
  tab,
  draft,
  cfg,
  dirty,
  tabContent = TAB_CONTENT,
  tabKeys = TAB_KEYS,
  extPage = null,
}: BuildPageModelInput) {
  const tabOf = (m: any) => (m.tab === 'persona' || m.tab === 'character' ? 'selfmind' : m.tab)
  const hasBuiltinPage = (id: string) => TABS.some((t) => t.id === id || t.modules?.includes(id))
  const customUi = (mods || []).filter((m) => !hasBuiltinPage(m.id) && (m.running === 'user' && !m.builtin
    ? Boolean((m.settings || []).length || m.panel)
    : m.running === 'builtin' && Boolean(m.panel)))
  const embedded = (m: any) => tabs.some((t) => t.id === tabOf(m))
  const embeddedModules = Object.groupBy(customUi.filter(embedded), tabOf) as Record<string, any[]>
  const extTabs: NavPage[] = customUi.filter((m) => !embedded(m))
    .map((m) => ({ id: 'ext:' + m.id, label: m.name, ext: m.id, group: 'extensions', search: moduleSearchText(m) }))
  const groups = NAV_GROUPS.map((g) => ({ ...g, pages: [...tabs, ...extTabs].filter((t) => t.group === g.id) }))
  const current = [...tabs, ...extTabs].find((t) => t.id === tab) || tabs[0]
  const group = groups.find((g) => g.id === current.group) || groups[0]
  const body = current.ext ? extPage : tabContent[current.id]
  const tabDirty = (id: string) => {
    if (!dirty) return false
    const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
    if (id.startsWith('ext:')) return differs(draft.ext?.[id.slice(4)], cfg.ext?.[id.slice(4)])
    return (tabKeys[id] || []).some((k) => differs(getPath(draft, k), getPath(cfg, k)))
      || customUi.some((m) => tabOf(m) === id && differs(draft.ext?.[m.id], cfg.ext?.[m.id]))
  }
  return { customUi, embeddedModules, extTabs, groups, current, group, body, tabDirty }
}
