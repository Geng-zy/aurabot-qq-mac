import React, { useEffect, useMemo, useState } from 'react'
import { clipboard, errMsg, get, post } from '../lib/api'
import { PANEL_CACHE } from '../lib/cache'
import { useConfirm } from '../lib/confirmBus'
import { cx, mindDay, timeAgo, type ToastFn } from '../lib/format'
import { navIcon } from '../lib/navData'
import type {
  ApiResponse, GoFn, MindBindCodeResponse, MindFollowupsResponse, MindForgottenPerson,
  MindGraphNode, MindPeopleGraphResponse, MindPeopleResponse, MindPerson, MindPersonFollowup,
  MindTextTag,
} from '../types'
import { Btn, Card, Row, Seg, Select, Switch } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify } from '../components/FormKit'

export function StarMap({ onPick, q }: { onPick: (id: string) => void; q?: string }) {
  const [g, setG] = useState<(MindPeopleGraphResponse & { ok?: boolean }) | null>(
    () => PANEL_CACHE.readSecondary<(MindPeopleGraphResponse & { ok?: boolean }) | null>('peopleGraph', 15_000),
  )
  const [hover, setHover] = useState('')
  useEffect(() => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    void get<MindPeopleGraphResponse>('/mind/people/graph', { signal: controller?.signal }).then((r) => {
      if (r?.aborted) return
      if (r && r.ok !== false) PANEL_CACHE.writeSecondary('peopleGraph', r)
      setG(r)
    }).catch(() => setG({ ok: false }))
    return () => controller?.abort()
  }, [])

  const computed = useMemo(() => {
    if (!g || !g.ok || !(g.people || []).length) return null
    const people = (g.people || []).slice(0, 120)
    const byId = new Map<string, MindGraphNode>(people.map((p) => [p.id, p]))
    const w = new Map<string, number>()
    for (const e of g.edges || []) { w.set(e.a + '|' + e.b, e.n); w.set(e.b + '|' + e.a, e.n) }
    const S = g.layout?.size || 600
    const C = S / 2
    const R = S / 2 - 40
    let order: MindGraphNode[]
    let pos: Map<string, { x: number; y: number; p: MindGraphNode }>
    if (Array.isArray(g.layout?.order) && g.layout?.positions) {
      order = g.layout.order.map((id) => byId.get(id)).filter((p): p is MindGraphNode => Boolean(p))
      const positions = g.layout.positions
      pos = new Map(order.map((p) => {
        const pt = positions[p.id] || { x: C, y: C }
        return [p.id, { x: pt.x, y: pt.y, p }]
      }))
    } else {
      const left = people.toSorted((a, b) => Number(Boolean(b.owner)) - Number(Boolean(a.owner)) || b.closeness - a.closeness)
      const first = left.shift()
      order = first ? [first] : []
      while (left.length) {
        const lastNode = order[order.length - 1]
        if (!lastNode) break
        const last = lastNode.id
        let bi = 0
        let best = 0
        left.forEach((p, i) => { const n = w.get(last + '|' + p.id) || 0; if (n > best) { best = n; bi = i } })
        if (!best) left.forEach((p, i) => { const n = order.reduce((t, o) => t + (w.get(o.id + '|' + p.id) || 0), 0); if (n > best) { best = n; bi = i } })
        const picked = left.splice(bi, 1)[0]
        if (picked) order.push(picked)
      }
      const near = (p: MindGraphNode) => Math.max(0, Math.min(1, p.owner ? 0.95 : p.closeness))
      const span = order.map((p) => 1 + 4 * near(p))
      const total = span.reduce((a, b) => a + b, 0)
      let acc = 0
      pos = new Map(order.map((p, i) => {
        const s = span[i] ?? 1
        const a = ((acc + s / 2) / total) * Math.PI * 2 - Math.PI / 2
        acc += s
        const r = 60 + (1 - near(p)) * (R - 60)
        return [p.id, { x: C + r * Math.cos(a), y: C + r * Math.sin(a), p }]
      }))
    }
    const maxN = Math.max(1, ...(g.edges || []).map((e) => e.n))
    const visibleEdges = (g.edges || []).filter((e) => pos.has(e.a) && pos.has(e.b))
    return { S, C, R, order, pos, w, maxN, visibleEdges }
  }, [g])

  if (!g) return <p className="ab-muted">读取中…</p>
  if (!computed) return <Empty text="还没认识谁" />
  const { S, C, R, order, pos, w, maxN, visibleEdges } = computed
  const match = (p: MindGraphNode) => Boolean(q && [p.name, p.id, p.typeLabel].join(' ').toLowerCase().includes(q.toLowerCase()))
  const focus = hover || ''
  return (
    <figure className="ab-starmap">
      <svg viewBox={`0 0 ${S} ${S}`} role="group" aria-label="关系星图">
        {[0.33, 0.66, 1].map((k) => <circle key={k} className="orbit" cx={C} cy={C} r={60 + k * (R - 60)} />)}
        {visibleEdges.map((e) => {
          const a = pos.get(e.a)!
          const b = pos.get(e.b)!
          const on = focus && (e.a === focus || e.b === focus)
          return (
            <line
              key={e.a + e.b}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={on ? 'var(--ab-sea)' : 'var(--ab-sub)'}
              strokeOpacity={on ? 0.9 : focus ? 0.08 : 0.25}
              strokeWidth={0.8 + 2.5 * (e.n / maxN)}
            />
          )
        })}
        <circle cx={C} cy={C} r={24} fill="var(--ab-foam-2)" />
        <circle cx={C} cy={C} r={15} fill="var(--ab-sea)" />
        <text x={C} y={C + 34} textAnchor="middle" fontSize={13} fill="var(--ab-text)" fontWeight={700}>{g.self || '她'}</text>
        {order.map((p) => {
          const { x, y } = pos.get(p.id)!
          const size = 4 + 12 * Math.max(0, Math.min(1, p.owner ? 1 : p.closeness))
          const dim = (q && !match(p)) || (focus && focus !== p.id && !w.get(focus + '|' + p.id))
          const personLabel = [p.name || p.id, p.typeLabel, '亲近 ' + Math.round(p.closeness * 100)].filter(Boolean).join(' · ')
          return (
            <g
              key={p.id}
              className="person-node ab-clickable"
              tabIndex={0}
              role="button"
              aria-label={personLabel}
              opacity={dim ? 0.25 : 1}
              onClick={() => onPick(p.id)}
              onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPick(p.id) } }}
              onFocus={() => setHover(p.id)}
              onBlur={() => setHover('')}
              onMouseEnter={() => setHover(p.id)}
              onMouseLeave={() => setHover('')}
            >
              <circle
                cx={x}
                cy={y}
                r={size}
                fill={p.owner ? 'var(--ab-warn)' : p.noMemory ? 'var(--ab-dim)' : 'var(--ab-sky)'}
                stroke={match(p) ? 'var(--ab-err)' : 'var(--ab-card)'}
                strokeWidth={match(p) ? 3 : 1.5}
              />
              {(size >= 8 || match(p) || focus === p.id) ? (
                <text x={x} y={y - size - 4} textAnchor="middle" fontSize={11} fill="var(--ab-text)">
                  {(p.name || p.id.replace(/^qq:/, '')).slice(0, 8)}
                </text>
              ) : null}
              <title>{personLabel}</title>
            </g>
          )
        })}
      </svg>
      <figcaption className="ab-starmap-caption">距离表示亲近程度，连线表示同一段记忆。选择人物查看详情。</figcaption>
    </figure>
  )
}

export function MindPeople({ toast, go }: { toast: ToastFn; go?: GoFn }) {
  const [d, setD] = useState<ApiResponse<MindPeopleResponse> | null>(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState('')
  const [gone, setGone] = useState<MindForgottenPerson[]>([])
  const [view, setView] = useState(() => { try { return localStorage.getItem('aurabot.peopleView') || 'list' } catch { return 'list' } })
  const switchView = (v: string) => { setView(v); try { localStorage.setItem('aurabot.peopleView', v) } catch {} }
  const pick = (id: string) => {
    switchView('list')
    setOpen(id)
    setQ('')
    setTimeout(() => {
      const el = document.getElementById('person-' + id.replace(/\W/g, ''))
      if (!el) return
      el.focus({ preventScroll: true })
      el.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    }, 50)
  }
  const [follows, setFollows] = useState<MindPersonFollowup[]>([])
  const [impression, setImpression] = useState<{ id: string; text: string } | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [linkMain, setLinkMain] = useState('')
  const [linkOther, setLinkOther] = useState('')
  const [bindCode, setBindCode] = useState<MindBindCodeResponse | null>(null)
  const [redeemCode, setRedeemCode] = useState('')
  const [redeemOther, setRedeemOther] = useState('')
  const [crossBusy, setCrossBusy] = useState(false)
  const [followupEnabled, setFollowupEnabled] = useState<boolean | null>(null)
  const confirm = useConfirm()

  const load = () => {
    void get<MindPeopleResponse>('/mind/people').then((r) => {
      if (r && r.ok !== false) { setD(r); setLoadErr('') } else { setD(r || null); setLoadErr(r?.message || '读不到关系') }
    }).catch((e: unknown) => setLoadErr('连不上插件：' + errMsg(e)))
    setLoadErr('')
    void get<{ list?: MindForgottenPerson[] }>('/mind/people/forgotten').then((r) => setGone((r && r.list) || [])).catch(() => {})
    void get<MindFollowupsResponse>('/mind/followups').then((r) => setFollows((r && r.list) || [])).catch(() => {})
    void get<{ values?: Record<string, unknown> }>('/mind/settings').then((r) => {
      if (r && r.values && typeof r.values['memory.followup'] === 'boolean') setFollowupEnabled(Boolean(r.values['memory.followup']))
    }).catch(() => {})
  }
  const toggleFollowup = async (next: boolean) => {
    setFollowupEnabled(next)
    const r = await post('/mind/settings/save', { patch: { 'memory.followup': next } })
    notify(toast, r)
  }
  const stopAsking = async (f: MindPersonFollowup) => { const r = await post('/mind/followups/close', { id: f.id }); notify(toast, r); load() }
  useEffect(() => { load() }, [])

  if (loadErr) return <div className="ab-grid"><ErrorBlock title="读不到关系" message={loadErr} hint="人表跟着心智核心走。" onRetry={load} /></div>
  if (d && !d.ok) {
    return (
      <div className="ab-grid">
        <Empty
          icon="🧠"
          title="心智核心没起来"
          text={d.message || '关系读不到；去「模块管理」看看心智核心在不在跑。'}
          action="重新读取"
          onAction={load}
        />
      </div>
    )
  }

  const forget = async (p: MindPerson, mode: 'delete' | 'stop') => {
    const who = (p.name || '这个人') + '（' + p.id.replace(/^qq:/, 'QQ ') + '）'
    const body: { id: string; mode: 'delete' | 'stop'; confirm?: boolean; clear?: unknown } = { id: p.id, mode }
    if (mode === 'delete') {
      if (!(await confirm.ask('忘掉 ' + who + '？', { hint: '她对他的关系、关于他的事、和他的私聊、他说过的原话都会移进恢复区（30 天内能放回来）。和别人一起经历、他只是在场的事留着。', confirmLabel: '继续' }))) return
      if (!(await confirm.ask('再确认一次：现在就忘掉 ' + who + '？', { confirmLabel: '忘掉' }))) return
      body.confirm = true
    } else if (mode === 'stop') {
      body.clear = await confirm.ask('以后不记 ' + who + ' 了', {
        hint: '他说的话不再进她的记忆（聊天照常回）。以前关于他的记忆要不要也一起移走？',
        options: [{ label: '一起移进恢复区', value: 'clear' }, { label: '以前的留着', value: 'keep' }],
        cancelLabel: '取消',
      })
    }
    const r = await post('/mind/people/forget', body)
    notify(toast, r)
    load()
  }

  const restorePerson = async (g: MindForgottenPerson) => {
    if (!(await confirm.ask('把 ' + (g.name || g.id) + ' 从恢复区放回来？', { confirmLabel: '放回来' }))) return
    const r = await post('/mind/people/restore', { id: g.id })
    notify(toast, r)
    load()
  }

  const list = d?.list || []
  const needle = q.trim().toLowerCase()
  const shown = list.filter((p) => !needle || [p.name, p.id, ...(p.ids || []), ...(p.aliases || []), p.typeLabel, p.tom?.note].join(' ').toLowerCase().includes(needle)).slice(0, 300)

  const linkAccounts = async () => {
    const mainId = linkMain || list[0]?.id || ''
    const otherId = linkOther.trim()
    if (!mainId || !otherId) { toast('请填好主身份和要关联的跨平台账号（如 telegram:123）', 'err'); return }
    setCrossBusy(true)
    try {
      const r = await post('/mind/people/link', { mainId, otherId })
      notify(toast, r)
      if (r.ok) { setLinkOther(''); load() }
    } finally { setCrossBusy(false) }
  }

  const issueCode = async () => {
    const personId = linkMain || list[0]?.id || ''
    if (!personId) { toast('请先选择主身份', 'err'); return }
    setCrossBusy(true)
    try {
      const r = await post<MindBindCodeResponse>('/mind/people/bind-code', { personId })
      if (r.ok) { setBindCode(r); toast('已生成 10 分钟一次性绑定码', 'ok') }
      else toast(r.message || '生成绑定码失败', 'err')
    } finally { setCrossBusy(false) }
  }

  const redeemCodeAction = async () => {
    const code = redeemCode.trim()
    const otherId = redeemOther.trim()
    if (!code || !otherId) { toast('请填好绑定码与待绑定平台账号（如 telegram:123）', 'err'); return }
    setCrossBusy(true)
    try {
      const r = await post('/mind/people/bind-redeem', { code, otherId })
      notify(toast, r)
      if (r.ok) { setRedeemCode(''); setRedeemOther(''); setBindCode(null); load() }
    } finally { setCrossBusy(false) }
  }

  const unlinkAlias = async (aliasId: string) => {
    setCrossBusy(true)
    try {
      const r = await post('/mind/people/unlink', { id: aliasId })
      notify(toast, r)
      if (r.ok) load()
    } finally { setCrossBusy(false) }
  }
  const edit = async (id: string, patch: Record<string, unknown>) => {
    const r = await post('/mind/people/edit', { id, patch })
    notify(toast, r, '已保存')
    if (r.ok) load()
    return Boolean(r.ok)
  }
  const texts = (arr?: MindTextTag[]) => (arr || []).map((x) => (typeof x === 'string' ? x : x.text || '')).join('、')

  const personCard = (p: MindPerson) => {
    const r = p.rel || {}
    const t = p.tom || {}
    const isOpen = open === p.id
    const id = 'person-' + p.id.replace(/\W/g, '')
    const detailId = id + '-details'
    const name = p.name || '未命名'
    const pending = follows.filter((f) => f.about === p.id)
    const editing = isOpen && impression?.id === p.id
    const scoreFields: Array<[string, number | undefined]> = [['亲近', r.closeness], ['喜欢', r.liking], ['尊重', r.respect], ['信任', r.trust]]
    if (p.owner || r.intimacy) scoreFields.push(['亲密', r.intimacy], ['承诺', r.commitment])
    const showPassion = p.owner && (d?.passionEnabled ?? Boolean(r.passion))
    if (showPassion) scoreFields.push(['激情', r.passion])
    const change = r.passionChange
    const points = change ? Number((change.delta * 100).toFixed(1)) : 0
    const detailFields = [
      ['她叫对方', r.call && '「' + r.call + '」'],
      ['对方叫她', r.callMe && '「' + r.callMe + '」'],
      ['曾用名', (p.aliases || []).join('、')],
      ['喜欢 / 在意', texts(t.likes)],
      ['习惯', texts(t.habits)],
      ['她理解对方知道什么', (t.knowledge || []).slice(-6).map((e) => (e.state === 'known' ? '知道' : '还不知道') + '「' + e.topic + '」').join('；')],
      ['最近', t.mood && (t.mood.text + '（' + timeAgo(t.mood.at) + '）')],
      ['老梗', texts(r.topics)],
      ['别碰', texts(r.limits)],
      ['重要时刻', (r.moments || []).map((m) => mindDay(m.at).slice(0, 10) + ' ' + m.text).join('；')],
      ['没解开的结', texts(r.knots)],
      ['激情', showPassion && (change
        ? '最近一段变化 ' + (points > 0 ? '+' : '') + points + ' 分 · ' + timeAgo(change.at)
        : '整理管理员私聊时，按对话中明确表现出来的吸引变化更新。')],
      ['其他印象', [(r.rivalry ?? 0) >= 0.3 && '有点暗暗较劲', (r.flirts || []).length >= 3 && '最近老撩她、纠缠她'].filter(Boolean).join(' · ')],
    ].filter((pair): pair is [string, string] => Boolean(pair[1]))

    return (
      <article key={p.id} id={id} tabIndex={-1} className={cx('ab-person', p.owner && 'owner', isOpen && 'expanded')}>
        <header className="ab-person-head">
          <span className="ab-person-mark" aria-hidden={true}>{p.name ? Array.from(String(p.name).trim())[0] || navIcon('mind') : navIcon('mind')}</span>
          <div className="ab-person-id">
            <h2>{name}</h2>
            <div className="ab-person-meta">
              {p.typeLabel ? <span className="ab-person-tag">{p.typeLabel}</span> : null}
              <span>{p.id.replace(/^qq:/, 'QQ ')}</span>
              {(p.ids || []).filter((alt) => alt !== p.id).map((alt) => (
                <span key={alt} className="ab-person-tag">{alt}</span>
              ))}
              {r.lastContact ? <span>{timeAgo(r.lastContact) + '联系过'}</span> : p.lastSeen ? <span>{mindDay(p.lastSeen) + ' 来过'}</span> : null}
              {r.n ? <span>{'聊过 ' + r.n + ' 段'}</span> : null}
              {pending.length ? <span>{'惦记着 ' + pending.length + ' 件事'}</span> : null}
              {p.noMemory ? <span>已停止记录</span> : null}
            </div>
          </div>
        </header>
        <dl className="ab-person-scores" aria-label="关系指标（满分 100）">
          {scoreFields.map(([label, score]) => {
            const value = Math.round(Math.max(0, Math.min(1, Number(score) || 0)) * 100)
            return (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
                <span className="track" aria-hidden={true}><i style={{ width: value + '%' }} /></span>
              </div>
            )
          })}
        </dl>
        {r.debt ? <div className="ab-person-meta">{'人情 · ' + (r.debt > 0 ? '她欠 ' + r.debt : '对方欠 ' + -r.debt)}</div> : null}
        {t.note && !editing ? <p className="ab-person-note">{t.note}</p> : null}
        {isOpen ? (
          <div id={detailId} className="ab-person-details">
            {detailFields.length ? (
              <dl className="ab-person-fields">
                {detailFields.map(([label, value]) => (
                  <div className="ab-person-field" key={label}><dt>{label}</dt><dd>{value}</dd></div>
                ))}
              </dl>
            ) : null}
            {(p.ids || []).filter((alt) => alt !== p.id).length ? (
              <div className="ab-person-field">
                <b>已关联跨平台账号</b>
                {(p.ids || []).filter((alt) => alt !== p.id).map((alt) => (
                  <div key={alt} className="ab-person-follow">
                    <span>{alt}</span>
                    <Btn small={true} kind="ghost" disabled={crossBusy} onClick={() => unlinkAlias(alt)}>解绑</Btn>
                  </div>
                ))}
              </div>
            ) : null}
            {pending.length ? (
              <div className="ab-person-field">
                <b>惦记着的事</b>
                {pending.map((f) => (
                  <div className="ab-person-follow" key={f.id}>
                    <span>{f.gist + (f.asks ? '（问过 ' + f.asks + ' 次）' : f.nextAt > Date.now() ? '（' + mindDay(f.nextAt).slice(0, 10) + ' 以后会问）' : '（下次聊天时会问）')}</span>
                    <Btn small={true} kind="ghost" onClick={() => stopAsking(f)}>不用问了</Btn>
                  </div>
                ))}
              </div>
            ) : null}
            {editing && impression ? (
              <div className="ab-person-edit">
                <label htmlFor={id + '-impression'}>对这个人的印象</label>
                <textarea id={id + '-impression'} className="ab-textarea" rows={4} autoFocus={true} value={impression.text} onChange={(e) => setImpression({ id: p.id, text: e.target.value })} />
                <div className="ab-person-actions">
                  <Btn small={true} kind="ghost" onClick={() => setImpression(null)}>取消</Btn>
                  <Btn small={true} kind="primary" onClick={async () => {
                    if (await edit(p.id, { note: impression.text })) setImpression((current) => (current?.id === p.id ? null : current))
                  }}>保存印象</Btn>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
        <footer className="ab-person-actions">
          {isOpen && (r.knots || []).length ? (
            <Btn small={true} kind="ghost" onClick={async () => {
              if (!(await confirm.ask('把她对这个人的心结都清掉？', { confirmLabel: '清掉' }))) return
              await edit(p.id, { knots: [] })
            }}>清掉心结</Btn>
          ) : null}
          {isOpen && !p.owner ? (p.noMemory
            ? <Btn small={true} kind="ghost" onClick={async () => { const r = await post('/mind/people/forget', { id: p.id, mode: 'resume' }); toast(r.message); load() }}>恢复记录</Btn>
            : <Btn small={true} kind="ghost" onClick={() => forget(p, 'stop')}>停止记录</Btn>) : null}
          {isOpen && !p.owner ? <Btn small={true} kind="danger" onClick={() => forget(p, 'delete')}>忘掉这个人</Btn> : null}
          {editing ? null : (
            <Btn small={true} kind="ghost" onClick={() => {
              setOpen(p.id)
              setImpression((current) => (current?.id === p.id ? current : { id: p.id, text: t.note || '' }))
            }}>写印象</Btn>
          )}
          <Btn small={true} expanded={isOpen} controls={isOpen ? detailId : undefined} onClick={() => setOpen(isOpen ? '' : p.id)}>
            {isOpen ? '收起' : '详细'}
          </Btn>
        </footer>
      </article>
    )
  }

  return (
    <div className="ab-people">
      <Card desc={d && (d.exclusive ? '「专一」已开启，亲密、激情和承诺只对管理员。' : '「专一」已关闭，她也可能慢慢喜欢上别人。')}>
        {followupEnabled !== null ? (
          <Row label="惦记别人的事（自然追问）" hint="对方提过还没出结果的事（面试、体检、考试等），她会在聊天时自然问一句">
            <Switch on={followupEnabled} label="惦记别人的事" onChange={(v) => void toggleFollowup(v)} />
          </Row>
        ) : null}
        <div className="ab-people-tools">
          <label className="ab-people-search">
            {navIcon('find')}
            <input className="ab-input" type="search" aria-label="查找人物" placeholder="查找姓名、账号或关系" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <Seg value={view} options={[{ value: 'list', label: '列表' }, { value: 'map', label: '星图' }]} onChange={switchView} />
        </div>
      </Card>
      {list.length ? (
        <Card id="people-cross-platform" fold="people-cross-platform" title="跨平台身份关联与交接" desc="把同一位好友或管理员的 QQ、Telegram 等平台账号并成同一个人：共享关系与记忆，首次跨平台私聊时自动带出熟悉背景。">
          <Row label="主身份">
            <Select
              width={260}
              value={linkMain || list[0]?.id || ''}
              options={list.map((p) => ({ value: p.id, label: `${p.name || p.id}（${p.id}）` }))}
              onChange={(v) => setLinkMain(v)}
            />
          </Row>
          <Row label="手动关联账号" hint="输入另一平台的完整 ID（如 telegram:123456）并入主身份">
            <div className="ab-flex">
              <input
                className="ab-input"
                value={linkOther}
                placeholder="例如 telegram:123456"
                onChange={(e) => setLinkOther(e.target.value)}
              />
              <Btn small={true} kind="primary" disabled={crossBusy} onClick={linkAccounts}>关联</Btn>
            </div>
          </Row>
          <Row label="高熵绑定码" hint="生成 10 分钟一次性随机绑定码，防止暴力猜解与非授权接管">
            <div className="ab-flex">
              <Btn small={true} disabled={crossBusy} onClick={issueCode}>生成绑定码</Btn>
              {bindCode?.code ? (
                <>
                  <code className="ab-small">{bindCode.code}</code>
                  <Btn small={true} kind="ghost" onClick={() => { void clipboard(bindCode.code || '').then(() => toast('绑定码已复制', 'ok')) }}>复制</Btn>
                </>
              ) : null}
            </div>
          </Row>
          <Row label="核销绑定码" hint="输入另一平台的待绑定账号与一次性绑定码完成安全合流">
            <div className="ab-flex">
              <input
                className="ab-input sm"
                value={redeemOther}
                placeholder="如 telegram:123456"
                onChange={(e) => setRedeemOther(e.target.value)}
              />
              <input
                className="ab-input sm"
                value={redeemCode}
                placeholder="输入绑定码"
                onChange={(e) => setRedeemCode(e.target.value)}
              />
              <Btn small={true} disabled={crossBusy} onClick={redeemCodeAction}>核销并关联</Btn>
            </div>
          </Row>
        </Card>
      ) : null}
      {view === 'map' ? <Card><StarMap onPick={pick} q={q.trim()} /></Card>
        : !d ? <Skeleton kind="row" rows={6} label="正在读关系" />
        : !shown.length ? (
          <Card>
            {needle
              ? <Empty icon="🔍" title="没有匹配的人" text="换个名字或 QQ 号试试；也可以切到「星图」按亲近度找。" action="清空搜索" onAction={() => setQ('')} />
              : <Empty icon="👥" title="还没认识谁" text="她收到消息后会自己记下这个人；也可以先把管理员 QQ 号填进「白名单与权限」。" action="去白名单" onAction={() => go && go('access')} />}
          </Card>
        ) : <div className="ab-people-grid">{shown.map(personCard)}</div>}
      {gone.length ? (
        <Card fold="people-recovery" title="恢复区" desc="忘掉的人可以在 30 天内恢复。">
          <div className="ab-list">
            {gone.map((g) => (
              <div key={g.id} className="ab-li">
                <div className="meta">{'保留到 ' + mindDay(g.until).slice(0, 10)}</div>
                <div className="body">
                  <b>{g.name || '未命名'}</b>
                  <div className="ab-muted ab-small">{[g.id.replace(/^qq:/, 'QQ '), g.episodes + ' 件事、' + g.perception + ' 句原话', g.keepPerson && '已停止记录'].filter(Boolean).join(' · ')}</div>
                </div>
                <Btn small={true} onClick={() => restorePerson(g)}>放回来</Btn>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
      {d?.groups?.length ? (
        <Card fold="people-groups" title="她对群的了解">
          <div className="ab-people-groups">
            {d.groups.map((g) => (
              <article key={g.id} className="ab-people-group">
                <b>{g.name || '群'}</b>
                <div className="ab-person-meta">{g.id + (g.at ? ' · ' + timeAgo(g.at) : '')}</div>
                <p>{[...(g.style || []), ...(g.rules || []).map((x) => '规矩：' + x), g.note].filter(Boolean).join('；') || '还没摸清楚'}</p>
              </article>
            ))}
          </div>
        </Card>
      ) : null}
      {confirm.node}
    </div>
  )
}
