    function StarMap({ onPick, q }) {
      const [g, setG] = useState(() => PANEL_CACHE.readSecondary('peopleGraph', 15_000))
      const [hover, setHover] = useState('')
      useEffect(() => {
        const controller = typeof AbortController === 'function' ? new AbortController() : null
        get('/mind/people/graph', { signal: controller?.signal }).then((r) => {
          if (r?.aborted) return
          if (r && r.ok !== false) PANEL_CACHE.writeSecondary('peopleGraph', r)
          setG(r)
        }).catch(() => setG({ ok: false }))
        return () => controller?.abort()
      }, [])
      const computed = useMemo(() => {
        if (!g || !g.ok || !(g.people || []).length) return null
        const people = g.people.slice(0, 120)
        const byId = new Map(people.map((p) => [p.id, p]))
        const w = new Map()
        for (const e of g.edges || []) { w.set(e.a + '|' + e.b, e.n); w.set(e.b + '|' + e.a, e.n) }
        const S = g.layout?.size || 600
        const C = S / 2
        const R = S / 2 - 40
        let order
        let pos
        if (Array.isArray(g.layout?.order) && g.layout?.positions) {
          order = g.layout.order.map((id) => byId.get(id)).filter(Boolean)
          pos = new Map(order.map((p) => {
            const pt = g.layout.positions[p.id] || { x: C, y: C }
            return [p.id, { x: pt.x, y: pt.y, p }]
          }))
        } else {
          // 兼容无预计算布局的响应：在 useMemo 内算一次，悬停高亮时不重复计算。
          const left = [...people].sort((a, b) => Number(b.owner) - Number(a.owner) || b.closeness - a.closeness)
          order = [left.shift()]
          while (left.length) {
            const last = order[order.length - 1].id
            let bi = 0
            let best = 0
            left.forEach((p, i) => { const n = w.get(last + '|' + p.id) || 0; if (n > best) { best = n; bi = i } })
            if (!best) left.forEach((p, i) => { const n = order.reduce((t, o) => t + (w.get(o.id + '|' + p.id) || 0), 0); if (n > best) { best = n; bi = i } })
            order.push(left.splice(bi, 1)[0])
          }
          const near = (p) => Math.max(0, Math.min(1, p.owner ? 0.95 : p.closeness))
          const span = order.map((p) => 1 + 4 * near(p))
          const total = span.reduce((a, b) => a + b, 0)
          let acc = 0
          pos = new Map(order.map((p, i) => {
            const a = ((acc + span[i] / 2) / total) * Math.PI * 2 - Math.PI / 2
            acc += span[i]
            const r = 60 + (1 - near(p)) * (R - 60)
            return [p.id, { x: C + r * Math.cos(a), y: C + r * Math.sin(a), p }]
          }))
        }
        const maxN = Math.max(1, ...(g.edges || []).map((e) => e.n))
        const visibleEdges = (g.edges || []).filter((e) => pos.has(e.a) && pos.has(e.b))
        return { S, C, R, order, pos, w, maxN, visibleEdges }
      }, [g])
      if (!g) return h('p', { className: 'ab-muted' }, '读取中…')
      if (!computed) return h(Empty, { text: '还没认识谁' })
      const { S, C, R, order, pos, w, maxN, visibleEdges } = computed
      const match = (p) => q && [p.name, p.id, p.typeLabel].join(' ').toLowerCase().includes(q.toLowerCase())
      const focus = hover || ''
      return h('figure', { className: 'ab-starmap' },
        h('svg', { viewBox: `0 0 ${S} ${S}`, role: 'group', 'aria-label': '关系星图' },
          [0.33, 0.66, 1].map((k) => h('circle', { key: k, className: 'orbit', cx: C, cy: C, r: 60 + k * (R - 60) })),
          visibleEdges.map((e) => {
            const a = pos.get(e.a), b = pos.get(e.b)
            const on = focus && (e.a === focus || e.b === focus)
            return h('line', { key: e.a + e.b, x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: on ? 'var(--ab-sea)' : 'var(--ab-sub)', strokeOpacity: on ? 0.9 : focus ? 0.08 : 0.25, strokeWidth: 0.8 + 2.5 * (e.n / maxN) })
          }),
          h('circle', { cx: C, cy: C, r: 24, fill: 'var(--ab-foam-2)' }),
          h('circle', { cx: C, cy: C, r: 15, fill: 'var(--ab-sea)' }),
          h('text', { x: C, y: C + 34, textAnchor: 'middle', fontSize: 13, fill: 'var(--ab-text)', fontWeight: 700 }, g.self || '她'),
          order.map((p) => {
            const { x, y } = pos.get(p.id)
            const size = 4 + 12 * Math.max(0, Math.min(1, p.owner ? 1 : p.closeness))
            const dim = (q && !match(p)) || (focus && focus !== p.id && !w.get(focus + '|' + p.id))
            const personLabel = [p.name || p.id, p.typeLabel, '亲近 ' + Math.round(p.closeness * 100)].filter(Boolean).join(' · ')
            return h('g', { key: p.id, className: 'person-node', tabIndex: 0, role: 'button', 'aria-label': personLabel,
              style: { cursor: 'pointer' }, opacity: dim ? 0.25 : 1, onClick: () => onPick(p.id),
              onKeyDown: (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPick(p.id) } },
              onFocus: () => setHover(p.id), onBlur: () => setHover(''), onMouseEnter: () => setHover(p.id), onMouseLeave: () => setHover('') },
              h('circle', { cx: x, cy: y, r: size, fill: p.owner ? 'var(--ab-warn)' : p.noMemory ? 'var(--ab-dim)' : 'var(--ab-sky)', stroke: match(p) ? 'var(--ab-err)' : 'var(--ab-card)', strokeWidth: match(p) ? 3 : 1.5 }),
              (size >= 8 || match(p) || focus === p.id) ? h('text', { x, y: y - size - 4, textAnchor: 'middle', fontSize: 11, fill: 'var(--ab-text)' }, (p.name || p.id.replace(/^qq:/, '')).slice(0, 8)) : null,
              h('title', null, personLabel))
          })),
        h('figcaption', { className: 'ab-starmap-caption' }, '距离表示亲近程度，连线表示同一段记忆。选择人物查看详情。'))
    }
