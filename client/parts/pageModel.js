    // 面板的「页面模型」：哪些页可见、扩展面板挂到哪一页、当前页与它的正文组件。
    // 从这里拆出来的原因是它全是纯派生（只看 st.modules / 可见页签 / 草稿与配置），
    // 放在组件里既难读也难测；现在由 test/client-page-model.test.js 直接断言。
    function buildPageModel({ mods, tabs, tab, draft, cfg, dirty }) {
      const tabOf = (m) => m.tab === 'persona' || m.tab === 'character' ? 'selfmind' : m.tab
      const hasBuiltinPage = (id) => TABS.some((t) => t.id === id || t.modules?.includes(id))
      const customUi = (mods || []).filter((m) => !hasBuiltinPage(m.id) && (m.running === 'user' && !m.builtin
        ? Boolean((m.settings || []).length || m.panel)
        : m.running === 'builtin' && Boolean(m.panel)))
      const embedded = (m) => tabs.some((t) => t.id === tabOf(m))
      const embeddedModules = Object.groupBy(customUi.filter(embedded), tabOf)
      const extTabs = customUi.filter((m) => !embedded(m))
        .map((m) => ({ id: 'ext:' + m.id, label: m.name, ext: m.id, group: 'extensions', search: moduleSearchText(m) }))
      const groups = NAV_GROUPS.map((g) => ({ ...g, pages: [...tabs, ...extTabs].filter((t) => t.group === g.id) }))
      const current = [...tabs, ...extTabs].find((t) => t.id === tab) || tabs[0]
      const group = groups.find((g) => g.id === current.group)
      const body = current.ext ? ExtPage : TAB_CONTENT[current.id]
      const tabDirty = (id) => {
        if (!dirty) return false
        const differs = (a, b) => JSON.stringify(a) !== JSON.stringify(b)
        if (id.startsWith('ext:')) return differs(draft.ext?.[id.slice(4)], cfg.ext?.[id.slice(4)])
        return (TAB_KEYS[id] || []).some((k) => differs(getPath(draft, k), getPath(cfg, k)))
          || customUi.some((m) => tabOf(m) === id && differs(draft.ext?.[m.id], cfg.ext?.[m.id]))
      }
      return { customUi, embeddedModules, extTabs, groups, current, group, body, tabDirty }
    }

