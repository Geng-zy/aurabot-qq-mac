import type React from 'react'
import type { KithConfig, ModuleDescriptor, TabPageProps } from '../types'
import { getPath } from './format'
import { NAV_GROUPS, TABS, moduleSearchText, normalizeTabRoute, type NavPage } from './navData'
import { resolvePlatformMeta } from './platforms'
import { TAB_CONTENT, TAB_KEYS } from './tabContent'

export type TabComponent = React.ComponentType<TabPageProps>

export interface BuildPageModelInput {
  mods?: ModuleDescriptor[]
  tabs: NavPage[]
  tab: string
  draft: KithConfig
  cfg: KithConfig
  dirty: boolean
  tabContent?: Record<string, TabComponent>
  tabKeys?: Record<string, string[]>
  extPage?: TabComponent | null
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
  const tabOf = (m: ModuleDescriptor): string => {
    if (!m.tab) return ''
    return tabs.some((t) => t.id === m.tab) ? m.tab : normalizeTabRoute(m.tab).id
  }
  const hasBuiltinPage = (id: string) => TABS.some((t) => t.id === id || t.modules?.includes(id))
  const customUi = (mods || []).filter((m) => !hasBuiltinPage(m.id) && (m.running === 'user' && !m.builtin
    ? Boolean((m.settings || []).length || m.panel)
    : m.running === 'builtin' && Boolean(m.panel)))
  const embedded = (m: ModuleDescriptor) => tabs.some((t) => t.id === tabOf(m))
  const embeddedModules = Object.groupBy(customUi.filter(embedded), tabOf) as Record<string, ModuleDescriptor[]>
  const extTabs: NavPage[] = customUi.filter((m) => !embedded(m))
    .map((m) => ({ id: 'ext:' + m.id, label: m.name, ext: m.id, group: 'system', search: moduleSearchText(m) }))
  const groups = NAV_GROUPS.map((g) => ({ ...g, pages: [...tabs, ...extTabs].filter((t) => t.group === g.id) }))
  const firstTab = tabs[0]!
  const resolvedTab = normalizeTabRoute(tab).id
  const standalonePage = (): NavPage | null => {
    if (resolvedTab === 'about') return { id: 'about', label: '关于', group: 'system', search: '版本 许可 鸣谢 开源 更新' }
    if (!resolvedTab.startsWith('platform:')) return null
    const pid = resolvedTab.slice('platform:'.length)
    if (!pid) return null
    const meta = resolvePlatformMeta(pid)
    return { id: resolvedTab, label: meta.label, group: 'platforms', platformId: pid, search: meta.search }
  }
  const current = [...tabs, ...extTabs].find((t) => t.id === resolvedTab) || standalonePage() || firstTab
  const group = groups.find((g) => g.id === current.group) || groups[0]!
  const body = current.ext
    ? extPage
    : current.platformId
      ? (tabContent[current.id] || tabContent[current.platformId === 'qq' ? 'connect' : 'platforms'])
      : tabContent[current.id]
  const tabDirty = (id: string) => {
    if (!dirty) return false
    const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
    if (id.startsWith('ext:')) return differs(draft.ext?.[id.slice(4)], cfg.ext?.[id.slice(4)])
    return (tabKeys[id] || []).some((k) => differs(getPath(draft, k), getPath(cfg, k)))
      || customUi.some((m) => tabOf(m) === id && differs(draft.ext?.[m.id], cfg.ext?.[m.id]))
  }
  return { customUi, embeddedModules, extTabs, groups, current, group, body, tabDirty }
}
