    const modOn = (st, id) => (st.modules || []).some((m) => m.id === id && m.running)
    const visibleTabs = (st) => TABS.filter((tab) => !tab.modules || tab.modules.some((id) => modOn(st, id)))
    const navIcon = (name) => {
      const p = primitives()
      const component = ICON_COMPONENTS[name] && p?.[ICON_COMPONENTS[name]]
      if (typeof component === 'function') return h(component, { className: 'ab-icon' })
      return h('svg', { className: 'ab-icon', viewBox: '0 0 24 24', 'aria-hidden': true }, h('path', { d: ICONS[name] || name }))
    }

    const unsavedDot = () => h('i', { className: 'ab-unsaved-dot', title: '有未保存的设置' })
    const pageNavId = (group, rail) => (rail ? 'ab-rail-pages-' : 'ab-stage-pages-') + group.id

