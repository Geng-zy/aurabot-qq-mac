import React, { Fragment, useEffect, useState } from 'react'
import { avatarSrc, get, post } from '../lib/api'
import { AB_CONFIRM, useConfirm } from '../lib/confirmBus'
import {
  PSEC_COLORS, PSEC_SUGGEST, autoRows, cx, joinPersona, mindDay, personaDraftKey,
  psec, splitPersona, type PersonaSec, type ToastFn,
} from '../lib/format'
import { navIcon } from '../lib/navData'
import { AiButton, Btn, Card, Field, Range, Row, Seg, Select } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify } from '../components/FormKit'

async function pickAvatar(toast: ToastFn, reload: () => void) {
  const inp = document.createElement('input')
  inp.type = 'file'
  inp.accept = 'image/png,image/jpeg,image/gif,image/webp'
  const file = await new Promise<File | null>((res) => {
    inp.onchange = () => res((inp.files && inp.files[0]) || null)
    inp.oncancel = () => res(null)
    inp.click()
  })
  if (!file) return
  if (file.size > 5 * 1024 * 1024) { toast('图片太大了，最多 5MB', 'err'); return }
  const data = await new Promise<string>((res) => {
    const fr = new FileReader()
    fr.onload = () => res(String(fr.result || ''))
    fr.readAsDataURL(file)
  })
  const r = await post('/avatar/upload', { data })
  notify(toast, r)
  reload()
}

function AvatarCard({ st, toast, reload }: { st: any; toast: ToastFn; reload: () => void }) {
  const custom = st.avatar && st.avatar.custom
  return (
    <div className="ab-card" style={{ marginTop: 12, padding: 14 }}>
      <div className="ab-flex" style={{ alignItems: 'center', gap: 12 }}>
        <img src={avatarSrc(st)} alt="头像" style={{ width: 56, height: 56, borderRadius: '50%', objectFit: 'cover', objectPosition: '50% 18%', border: '2px solid var(--ab-line)' }} />
        <div>
          <b>头像</b>
          <div className="ab-muted ab-small">{custom ? '用的是你上传的图片' : '默认的大肥鱼'}</div>
        </div>
      </div>
      <div className="ab-flex" style={{ marginTop: 10, flexWrap: 'wrap' }}>
        <Btn small={true} kind="primary" onClick={() => pickAvatar(toast, reload)}>换一张</Btn>
        {custom ? <Btn small={true} kind="ghost" onClick={async () => { const r = await post('/avatar/reset'); toast(r.message, 'ok'); reload() }}>恢复默认</Btn> : null}
        <Btn small={true} kind="ghost" onClick={async () => {
          if (!(await AB_CONFIRM.ask('把这张图设成机器人号的 QQ 头像？', { confirmLabel: '同步' }))) return
          const r = await post('/avatar/sync-qq')
          notify(toast, r)
        }}>同步成 QQ 头像</Btn>
      </div>
      <div className="ab-muted ab-small" style={{ marginTop: 6 }}>这是面板里显示的头像；点「同步成 QQ 头像」才会改机器人号在 QQ 上的头像。</div>
    </div>
  )
}

function PersonaSection({ sec, lead, first, last, onChange, onMove, onDelete, onPolish, pending, onPick, onFlip }: {
  sec: PersonaSec
  lead: boolean
  first: boolean
  last: boolean
  onChange: (patch: Partial<PersonaSec>) => void
  onMove: (delta: number) => void
  onDelete: () => void
  onPolish: () => unknown
  pending?: { text: string; view: 'new' | 'old' }
  onPick: (view: 'new' | 'old') => void
  onFlip: () => void
}) {
  const showing = pending ? (pending.view === 'new' ? pending.text : sec.text) : sec.text
  const color = lead ? 'var(--ab-sea)' : PSEC_COLORS[sec.k % PSEC_COLORS.length]
  return (
    <div className={cx('ab-psec', lead && 'lead', pending && 'cmp')} style={{ '--c': color } as React.CSSProperties}>
      <div className="ab-psec-head">
        {lead
          ? <div className="ab-psec-fixed">开场<small>ta是谁，一两段话</small></div>
          : <input className="ab-psec-title" value={sec.title || ''} placeholder="这一节叫什么" maxLength={30} onChange={(e) => onChange({ title: e.target.value.replace(/[【】\n]/g, '') })} />}
        <span className="ab-psec-n">{showing.length + ' 字'}</span>
        <div className="ab-psec-act">
          {lead ? null : <button type="button" className="ab-ibtn" title="往上移" disabled={first || !!pending} onClick={() => onMove(-1)}>{navIcon('M12 19V5M6 11l6-6 6 6')}</button>}
          {lead ? null : <button type="button" className="ab-ibtn" title="往下移" disabled={last || !!pending} onClick={() => onMove(1)}>{navIcon('M12 5v14M6 13l6 6 6-6')}</button>}
          {lead ? null : <button type="button" className="ab-ibtn danger" title="删掉这一节" disabled={!!pending} onClick={onDelete}>{navIcon('M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12')}</button>}
        </div>
        {pending ? null : <AiButton onClick={onPolish} empty={!sec.text.trim()} />}
      </div>
      <textarea
        value={showing}
        rows={autoRows(showing)}
        readOnly={!!pending}
        placeholder={lead ? '你是「…」，一个真实存在的人，正在用手机 QQ 和对面聊天。' : '- 一条一行，短句就好'}
        onChange={(e) => onChange({ text: e.target.value })}
      />
      {pending ? (
        <div className="ab-compare">
          <span className="ab-compare-tag">{pending.view === 'new' ? 'AI 润色版' : '原版'}</span>
          <span className="ab-muted ab-small">
            {pending.view === 'new' ? '和原版比：' + (pending.text.length - sec.text.length >= 0 ? '多 ' : '少 ') + Math.abs(pending.text.length - sec.text.length) + ' 字' : '还没改过的样子'}
          </span>
          <div className="ab-spacer" />
          <button type="button" className="ab-chip solid" onClick={onFlip}>{pending.view === 'new' ? '看原版' : '看润色版'}</button>
          <Btn small={true} kind="primary" onClick={() => onPick(pending.view)}>{pending.view === 'new' ? '用润色版' : '保留原版'}</Btn>
        </div>
      ) : null}
    </div>
  )
}

function Persona({ st, toast, reload }: { st: any; toast: ToastFn; reload: () => void }) {
  const [list, setList] = useState<any[]>(st.personas)
  const [current, setCurrent] = useState<string>(st.config.persona.current)
  const [sel, setSel] = useState<string>(() => { try { return localStorage.getItem('aurabot.persona.sel') || st.config.persona.current } catch { return st.config.persona.current } })
  const [edit, setEdit] = useState<{ id: string; name: string; nickname: string; tags: string; secs: PersonaSec[] } | null>(null)
  const [dirty, setDirty] = useState(false)
  const [pending, setPending] = useState<Record<number, { text: string; view: 'new' | 'old' }>>({})
  const [whole, setWhole] = useState<boolean>(() => { try { return localStorage.getItem('aurabot.persona.whole') === '1' } catch { return false } })
  const [restore, setRestore] = useState<any>(null)
  const confirm = useConfirm()

  useEffect(() => { try { localStorage.setItem('aurabot.persona.sel', sel) } catch {} }, [sel])
  const load = async (id: string) => {
    const r = await get('/persona/get?id=' + encodeURIComponent(id))
    if (!r.ok) return
    const server = { id: r.persona.id, name: r.persona.name, nickname: r.persona.nickname || '', tags: (r.persona.tags || []).join('，'), secs: splitPersona(r.persona.body) }
    let draft: any = null
    try {
      const raw = localStorage.getItem(personaDraftKey(id))
      if (raw) {
        const d = JSON.parse(raw)
        if (d && d.id === id && typeof d.body === 'string' && d.body !== r.persona.body) draft = d
      }
    } catch {}
    setEdit(server)
    setDirty(false)
    setRestore(draft ? { body: draft.body, name: draft.name, nickname: draft.nickname, tags: draft.tags, at: draft.at || 0 } : null)
    setPending({})
  }
  useEffect(() => { void load(sel) }, [sel])
  useEffect(() => {
    if (!edit || !dirty) return
    const t = setTimeout(() => {
      try { localStorage.setItem(personaDraftKey(edit.id), JSON.stringify({ id: edit.id, name: edit.name, nickname: edit.nickname, tags: edit.tags, body: joinPersona(edit.secs), at: Date.now() })) } catch {}
    }, 200)
    return () => clearTimeout(t)
  }, [edit, dirty])

  const restoreDraft = () => {
    if (!restore || !edit) return
    setEdit({ ...edit, name: restore.name ?? edit.name, nickname: restore.nickname ?? edit.nickname, tags: restore.tags ?? edit.tags, secs: splitPersona(restore.body) })
    setDirty(true)
    setRestore(null)
    toast('已恢复上次的改动（还没保存，确认后点「保存人格」）', 'ok')
  }
  const discardDraft = () => {
    if (edit) { try { localStorage.removeItem(personaDraftKey(edit.id)) } catch {} }
    setRestore(null)
    toast('已丢弃上次没保存的改动')
  }
  const refresh = async () => { const r = await get('/personas'); if (r.ok) { setList(r.list); setCurrent(r.current) } }
  const body = edit ? joinPersona(edit.secs) : ''
  const waiting = Object.keys(pending).length
  const save = async () => {
    if (!edit) return
    const r = await post('/persona/save', { id: edit.id, name: edit.name, nickname: edit.nickname || '', tags: edit.tags.split(/[,，\s]+/).filter(Boolean), body })
    notify(toast, r, '保存好了')
    if (r.ok) {
      setDirty(false)
      setRestore(null)
      try { localStorage.removeItem(personaDraftKey(edit.id)) } catch {}
      void refresh()
    }
  }
  const patch = (p: Partial<NonNullable<typeof edit>>) => { if (!edit) return; setEdit({ ...edit, ...p }); setDirty(true) }
  const setSecs = (secs: PersonaSec[]) => patch({ secs })
  const updSec = (k: number, p: Partial<PersonaSec>) => { if (edit) setSecs(edit.secs.map((s) => (s.k === k ? { ...s, ...p } : s))) }
  const moveSec = (i: number, d: number) => { if (!edit) return; const n = edit.secs.slice(); const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setSecs(n) }
  const delSec = async (s: PersonaSec) => {
    if (!edit) return
    if (s.text.trim() && !(await confirm.ask('删掉「' + (s.title || '未命名') + '」这一节？', { confirmLabel: '删掉' }))) return
    setSecs(edit.secs.filter((x) => x.k !== s.k))
  }
  const addSec = (title: string) => { if (edit) setSecs([...edit.secs, psec(title, '')]) }
  const polish = async (s: PersonaSec) => {
    if (!edit) return
    const r = await post('/persona/polish', { name: edit.name, title: s.title === null ? '' : s.title, text: s.text, others: edit.secs.filter((x) => x.k !== s.k).map((x) => (x.title === null ? '开场' : x.title)) })
    if (!r.ok) { toast(r.message || '润色没成功', 'err'); return }
    if (!s.text.trim()) { updSec(s.k, { text: r.text }); toast('写好了，不满意就接着改', 'ok'); return }
    setPending({ ...pending, [s.k]: { text: r.text, view: 'new' } })
  }
  const pick = (s: PersonaSec, view: 'new' | 'old') => {
    const next = { ...pending }
    delete next[s.k]
    setPending(next)
    if (view === 'new') updSec(s.k, { text: pending[s.k].text })
  }
  const flip = (s: PersonaSec) => setPending({ ...pending, [s.k]: { ...pending[s.k], view: pending[s.k].view === 'new' ? 'old' : 'new' } })
  const setMode = (w: boolean) => { if (w && waiting) { toast('先把 AI 润色的那几节选定一版', 'err'); return } setWhole(w); try { localStorage.setItem('aurabot.persona.whole', w ? '1' : '0') } catch {} }
  const titles = edit ? edit.secs.map((s) => s.title) : []
  const suggest = PSEC_SUGGEST.filter((t) => !titles.includes(t))

  return (
    <div className="ab-persona">
      <div className="ab-plist">
        {list.map((p) => (
          <button key={p.id} type="button" className={cx('ab-pitem', sel === p.id && 'on')} onClick={() => setSel(p.id)}>
            <div className="nm">{p.name}{p.id === current ? <span className="ab-badge">正在用</span> : null}</div>
            <div className="tg">{(p.tags || []).join(' · ') || p.id + ' · ' + p.chars + ' 字'}</div>
          </button>
        ))}
        <Btn kind="ghost" onClick={() => {
          const id = 'persona-' + Date.now().toString(36)
          setEdit({ id, name: '新人格', nickname: '', tags: '', secs: splitPersona('你是……\n\n【打字习惯】\n- 短句、口语，一次只说一两句。') })
          setSel(id)
          setDirty(true)
          setPending({})
        }}>＋ 新建人格</Btn>
        <AvatarCard st={st} toast={toast} reload={reload} />
      </div>
      {edit ? (
        <Card
          title="编辑人格"
          desc="人格写在系统提示词的最前面，按节写更好改。离开不会自动保存；切标签/切页面会先记住草稿，下次进来会问你要不要恢复；输入框里 Ctrl+Z 可撤回。保存后大肥鱼下一轮回复起就按新的来。"
          right={(
            <div className="ab-flex">
              {edit.id !== current ? <Btn small={true} onClick={async () => { const r = await post('/persona/use', { id: edit.id }); toast(r.message); void refresh(); reload() }}>设为当前</Btn> : null}
              {edit.id !== current ? <Btn small={true} kind="danger" onClick={async () => {
                if (!(await confirm.ask('删掉这个人格？', { confirmLabel: '删掉' }))) return
                const r = await post('/persona/delete', { id: edit.id })
                if (r.ok) { try { localStorage.removeItem(personaDraftKey(edit.id)) } catch {} setList(r.list); setSel(current) } else toast(r.message)
              }}>删除</Btn> : null}
            </div>
          )}
        >
          {restore ? (
            <div className="ab-flex" style={{ marginTop: 12, padding: '8px 10px', border: '1px solid var(--ab-line-2, currentColor)', borderRadius: 8, background: 'rgba(255,255,255,.04)' }}>
              <span className="ab-small">{'发现上次没保存的人格改动（' + String(restore.body || '').length + ' 字' + (restore.at ? '，' + new Date(restore.at).toLocaleString() : '') + '）。要恢复吗？'}</span>
              <div className="ab-spacer" />
              <Btn small={true} kind="primary" onClick={restoreDraft}>恢复</Btn>
              <Btn small={true} kind="ghost" onClick={discardDraft}>丢弃</Btn>
            </div>
          ) : null}
          <Row label="名字"><input className="ab-input" value={edit.name} onChange={(e) => patch({ name: e.target.value })} /></Row>
          <Row label="小名" hint="和「人格与自我」里的小名联动"><input className="ab-input" value={edit.nickname || ''} onChange={(e) => patch({ nickname: e.target.value })} /></Row>
          <Row label="标签" hint="用逗号隔开"><input className="ab-input" value={edit.tags} onChange={(e) => patch({ tags: e.target.value })} /></Row>
          <div className="ab-flex" style={{ marginTop: 14 }}>
            <Seg value={whole ? 'whole' : 'secs'} onChange={(v) => setMode(v === 'whole')} options={[{ value: 'secs', label: '分节' }, { value: 'whole', label: '整段' }]} />
            <div className="ab-spacer" />
            <span className="ab-muted ab-small">{(edit.secs.length - 1) + ' 节 · ' + body.length + ' 字'}</span>
          </div>
          {whole ? (
            <textarea className="ab-textarea" style={{ minHeight: 380, marginTop: 12 }} value={body} onChange={(e) => setSecs(splitPersona(e.target.value))} />
          ) : (
            <div className="ab-psecs">
              {edit.secs.map((s, i) => (
                <PersonaSection
                  key={s.k}
                  sec={s}
                  lead={s.title === null}
                  first={i <= 1}
                  last={i === edit.secs.length - 1}
                  pending={pending[s.k]}
                  onChange={(p) => updSec(s.k, p)}
                  onMove={(d) => moveSec(i, d)}
                  onDelete={() => delSec(s)}
                  onPolish={() => polish(s)}
                  onPick={(v) => pick(s, v)}
                  onFlip={() => flip(s)}
                />
              ))}
              <div className="ab-psec-add">
                <span className="ab-muted ab-small">加一节：</span>
                {suggest.map((t) => <button key={t} type="button" className="ab-chip" onClick={() => addSec(t)}>{t}</button>)}
                <button type="button" className="ab-chip solid" onClick={() => addSec('')}>＋ 自己起名</button>
              </div>
            </div>
          )}
          <div className="ab-flex" style={{ marginTop: 14 }}>
            {waiting ? <span className="ab-muted ab-small">{'还有 ' + waiting + ' 节 AI 润色没选定，选好再保存'}</span> : null}
            <div className="ab-spacer" />
            <Btn kind="primary" disabled={!dirty || !!waiting} onClick={save}>{dirty ? '保存人格' : '已保存'}</Btn>
          </div>
        </Card>
      ) : <Card><Empty icon="⏳" text="加载中…" /></Card>}
      {confirm.node}
    </div>
  )
}

function MindVersions({ versions, restore, load, toast }: { versions: any; restore: (k: string, id: any) => void; load: () => void; toast: ToastFn }) {
  const [kind, setKind] = useState('traits')
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [comparison, setComparison] = useState<any[] | null>(null)
  const [extra, setExtra] = useState<any[]>([])
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(false)
  const confirm = useConfirm()
  const kinds = [{ value: 'traits', label: '性格' }, { value: 'habits', label: '习惯' }, { value: 'persona', label: '人格卡' }, { value: 'self', label: '自我' }]
  const rows = [...(versions[kind] || []), ...extra]
  const more = async () => {
    setLoading(true)
    try {
      const r = await get('/mind/version/list?kind=' + kind + '&before=' + rows.at(-1).id)
      if (r.ok) { setExtra([...extra, ...r.items]); setHasMore(r.hasMore) }
      else toast(r.message, 'err')
    } finally { setLoading(false) }
  }
  const options = [{ value: '', label: '选一个版本' }, ...rows.map((v) => ({ value: String(v.id), label: '#' + v.id + ' · ' + mindDay(v.at) + (v.pinned ? ' · 已标记' : '') }))]
  const selected = rows.find((v) => String(v.id) === first)
  const change = async (path: string, body: unknown) => {
    const r = await post(path, body)
    if (r.message) notify(toast, r)
    setComparison(null)
    setExtra([])
    setHasMore(true)
    setFirst('')
    setSecond('')
    load()
  }
  const compare = async () => {
    const r = await get('/mind/version/compare?first=' + encodeURIComponent(first) + '&second=' + encodeURIComponent(second))
    if (r.ok) setComparison(r.versions)
    else toast(r.message, 'err')
  }
  const bulk = async () => {
    const start = new Date(from + 'T00:00:00').getTime()
    const end = new Date(through + 'T00:00:00')
    end.setDate(end.getDate() + 1)
    if (await confirm.ask('清理这段日期内的版本？', { hint: '会保留标记的重要版本和最新版本。', confirmLabel: '清理' })) {
      await change('/mind/version/delete', { kind, from: start, through: end.getTime() })
    }
  }
  const content = (v: any) => {
    if (v.kind === 'persona') return [v.data.name, v.data.card].filter(Boolean).join('\n')
    if (v.kind === 'habits') return v.data.habits.filter((x: any) => x.active).map((x: any) => x.sit + '时，' + x.act).join('\n') || '没有已经形成的习惯'
    if (v.kind === 'traits') return Object.entries(v.data.cur || {}).map(([key, value]) => key + ' · ' + Math.round(Number(value) * 100)).join('\n')
    return [v.data.before, v.data.after].filter(Boolean).join('\n\n')
  }
  return (
    <Fragment>
      <Card fold="self-versions-manage" title="版本对比与清理">
        <Row label="类别">
          <Select value={kind} options={kinds} onChange={(value) => { setKind(value); setFirst(''); setSecond(''); setComparison(null); setExtra([]); setHasMore(true) }} disabled={loading} />
        </Row>
        <Row label="两个版本">
          <Select value={first} options={options} onChange={(value) => { setFirst(value); setComparison(null) }} />
          <Select value={second} options={options} onChange={(value) => { setSecond(value); setComparison(null) }} />
          <Btn small={true} disabled={!first || !second || first === second} onClick={compare}>对比</Btn>
        </Row>
        {hasMore && rows.length >= (kind === 'persona' ? 30 : 50) ? <Btn small={true} disabled={loading} onClick={more}>{loading ? '读取中…' : '加载更早的版本'}</Btn> : null}
        {comparison ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(190px,1fr))', gap: 12 }}>
            {comparison.map((v) => (
              <div key={v.id}>
                <b>{'#' + v.id + ' · ' + mindDay(v.at)}</b>
                <p className="ab-small">{v.reason}</p>
                <pre className="ab-small" style={{ whiteSpace: 'pre-wrap', maxHeight: 300, overflow: 'auto' }}>{content(v)}</pre>
              </div>
            ))}
          </div>
        ) : null}
        {selected ? (
          <Row label="第一个版本">
            <Btn small={true} onClick={() => change('/mind/version/pin', { id: selected.id, pinned: !selected.pinned })}>{selected.pinned ? '取消标记' : '标记重要'}</Btn>
            {kind === 'habits' ? <Btn small={true} onClick={() => restore(kind, selected.id)}>退回习惯版本</Btn> : null}
            <Btn small={true} onClick={async () => {
              if (await confirm.ask('删除所选版本？', { confirmLabel: '删除' })) void change('/mind/version/delete', { id: selected.id }).then(() => setFirst(''))
            }}>删除版本</Btn>
          </Row>
        ) : null}
        <Row label="按日期清理">
          <input type="date" className="ab-input" value={from} aria-label="起始日期" onChange={(e) => setFrom(e.target.value)} />
          <input type="date" className="ab-input" value={through} aria-label="结束日期" onChange={(e) => setThrough(e.target.value)} />
          <Btn small={true} disabled={!from || !through || from > through} onClick={bulk}>清理范围</Btn>
        </Row>
      </Card>
      {confirm.node}
    </Fragment>
  )
}

export function MindSelf({ toast }: { toast: ToastFn }) {
  const [d, setD] = useState<any>(null)
  const [draft, setDraft] = useState<Record<string, number> | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<{ what: string; label: string; multiline: boolean; value: string } | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [editErr, setEditErr] = useState('')
  const confirm = useConfirm()

  const load = () => get('/mind/self').then((r) => {
    if (r && r.ok !== false) {
      setD(r)
      setLoadErr('')
      setDraft(Object.fromEntries((r.personality?.traits || []).map((t: any) => [t.id, t.base])))
    } else {
      setD(r || null)
      setLoadErr(r?.message || '读不到她的人格与自我')
    }
  }).catch((e) => setLoadErr('连不上插件：' + e.message))

  useEffect(() => { void load() }, [])
  if (loadErr) return <div className="ab-grid"><ErrorBlock title="读不到她的人格与自我" message={loadErr} hint="人格卡和特质都跟着心智核心走。" onRetry={load} /></div>
  if (!d) return <div className="ab-grid"><Skeleton kind="card" label="正在读人格与自我" /><Skeleton kind="row" rows={4} label="正在读人格与自我" /></div>
  if (!d.ok) {
    return (
      <div className="ab-grid">
        <Empty
          icon="🪞"
          title="心智核心没起来"
          text={d.message || '人格卡、特质和习惯都读不到；去「模块管理」看看心智核心在不在跑。'}
          action="重新读取"
          onAction={load}
        />
      </div>
    )
  }

  const ps = d.personality
  const groups: Array<[string, string]> = [['E', '外向'], ['A', '宜人'], ['C', '尽责'], ['N', '情绪敏感'], ['O', '开放'], ['H', '诚实谦逊'], ['AT', '依恋'], ['X', '表达']]
  const restore = async (kind: string, id: any) => {
    if (!(await confirm.ask('退回到这个版本？', { hint: '会新存一个版本，写明是退回。', confirmLabel: '退回' }))) return
    const r = await post('/mind/self/restore', { kind, id })
    notify(toast, r, '退回了')
    void load()
  }
  const infer = async () => {
    if (ps.confirmed && !(await confirm.ask('重新从人格卡推一份？', { hint: '只是给你参考，确认之前不会改她本来的样子。', confirmLabel: '推算' }))) return
    setBusy(true)
    const r = await post('/mind/traits/infer', {})
    setBusy(false)
    toast(r.message)
    void load()
  }
  const confirmBase = async () => { const r = await post('/mind/traits/confirm', { base: draft }); toast(r.message); void load() }
  const changeSelf = (what: string, label: string, multiline?: boolean) => {
    const cur = what === 'values' || what === 'hobbies' || what === 'looks' ? d.profile[what]
      : what === 'story' ? d.profile.story.text
      : what === 'name' ? d.identity.name
      : what === 'ownerCall' ? d.ownerCall : d.identity.nickname
    setEdit({ what, label, multiline: Boolean(multiline), value: cur || '' })
  }
  const saveSelf = async () => {
    if (!edit) return
    if (!String(edit.value || '').trim()) { setEditErr('这一段不能空着'); return }
    setEditErr('')
    const r = await post('/mind/self/change', { what: edit.what, content: edit.value, why: '管理员在面板里改的' })
    toast(r.message)
    setEdit(null)
    void load()
  }
  const unread = (ps.alerts || []).filter((a: any) => !a.read)
  const BY: Record<string, string> = { owner: '你', self: '她自己', sleep: '睡觉时', migration: '迁移' }

  return (
    <Fragment>
      {edit ? (
        <Card title={'改' + edit.label} desc="会存一个版本；长文字建议在「人设」页改。">
          <Field
            label={edit.label}
            textarea={true}
            rows={edit.multiline ? 6 : 2}
            value={edit.value}
            error={editErr}
            hint="空着不保存；改完会在「性格的版本」里留一条记录。"
            onChange={(v) => { setEdit({ ...edit, value: v }); if (editErr && v.trim()) setEditErr('') }}
          />
          <div className="ab-flex" style={{ gap: 6 }}>
            <Btn small={true} kind="primary" onClick={saveSelf}>保存</Btn>
            <Btn small={true} onClick={() => setEdit(null)}>取消</Btn>
          </div>
        </Card>
      ) : null}
      {unread.length ? (
        <Card title="提醒" right={<Btn small={true} onClick={async () => { await post('/mind/traits/alerts/read', {}); void load() }}>知道了</Btn>}>
          <div className="ab-list">
            {unread.map((a: any, i: number) => (
              <div key={i} className="ab-li">
                <div className="meta">{mindDay(a.at)}</div>
                <div className="body">{a.text}<span className="ab-muted ab-small">{'  看下面「性格的版本」里的理由，必要时退回'}</span></div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
      <Card
        fold="self-traits"
        title="性格（19 项）"
        desc={'「本来的样子」相当于她的天生气质，从第一版人格卡推出来、由你确认，她改人格卡不会动它。「现在」随经历慢慢变：同一种表现要在不同的日子里出现够多次才走一小步，每晚睡觉时检查。数值只给你看，她看到的是每一档对应的那句话。' + (ps.shadowMode ? ' 影子模式开着：变化只计算、不生效。' : '')}
        right={(
          <div className="ab-flex" style={{ gap: 6 }}>
            <Btn small={true} onClick={infer} disabled={busy}>{busy ? '推算中…' : '从人格卡推一份'}</Btn>
            <Btn small={true} kind="primary" onClick={confirmBase}>{ps.confirmed ? '保存本来的样子' : '确认这就是她'}</Btn>
          </div>
        )}
      >
        {!ps.confirmed ? (
          <div className="ab-note" style={{ marginBottom: 10 }}>
            {ps.inferred ? '下面「本来的样子」是从人格卡推出来的，括号里是依据。看看像不像她，不像就拖一下，再点「确认这就是她」。' : '还没推过：点「从人格卡推一份」（会调用一次模型），或者直接拖滑块设好再确认。'}
          </div>
        ) : null}
        {groups.map(([g, label]) => (
          <div key={g} style={{ marginBottom: 8 }}>
            <div className="ab-muted ab-small" style={{ margin: '6px 0' }}>{label}</div>
            {ps.traits.filter((t: any) => t.group === g).map((t: any) => (
              <Row
                key={t.id}
                label={t.label}
                hint={'现在：' + t.text + (t.band !== t.baseBand ? `（从第 ${t.baseBand} 档变到第 ${t.band} 档）` : '') + (ps.inferred && ps.inferred.why && ps.inferred.why[t.id] ? '　依据：' + ps.inferred.why[t.id] : '')}
              >
                <div className="ab-flex" style={{ gap: 8, minWidth: 260 }}>
                  <Range value={draft ? draft[t.id] : t.base} min={0.02} max={0.98} step={0.01} onChange={(v) => setDraft({ ...draft, [t.id]: v })} fmt={(v) => '本来 ' + Math.round(v * 100)} />
                  <span className="ab-small" title="现在的值">
                    {'现在 ' + Math.round(t.cur * 100) + (t.shadow !== null && t.shadow !== undefined && t.shadow !== t.cur ? '（影子 ' + Math.round(t.shadow * 100) + '）' : '')}
                  </span>
                </div>
              </Row>
            ))}
          </div>
        ))}
      </Card>
      <Card fold="self-habits" title="小习惯" desc="同一类场合里反复出现、又被正面回应的反应会变成习惯；被冷落、被责怪的慢慢消失。">
        {(ps.habits || []).length ? (
          <div className="ab-list">
            {ps.habits.map((x: any) => (
              <div key={x.id} className="ab-li">
                <div className="meta">{(x.active ? '已经是习惯' : '还在形成') + ' · 出现过 ' + x.count + ' 次'}</div>
                <div className="body">{x.sit + '时，' + x.act}</div>
              </div>
            ))}
          </div>
        ) : <Empty text="还没有" />}
      </Card>
      <Card title="她自己写下的" desc="她想通了可以随时改这些（人格卡、名字、价值观、爱好、外貌、自我故事、想变成的样子），改完会给你发通知（「设置 → 身份」里可以关），不需要你同意。年龄、生日、「专一」只有你能改。你也可以在这里改。">
        <Row label="名字" hint={d.identity.name || '（没有）'}><Btn small={true} onClick={() => changeSelf('name', '名字')}>改</Btn></Row>
        <Row label="小名" hint={d.identity.nickname || '（没有）'}><Btn small={true} onClick={() => changeSelf('nickname', '小名')}>改</Btn></Row>
        <Row label="价值观" hint={d.profile.values || '（没写）'}><Btn small={true} onClick={() => changeSelf('values', '价值观')}>改</Btn></Row>
        <Row label="爱好" hint={(d.profile.hobbies || '（没写）') + '（群里聊到这些，她更想接话）'}><Btn small={true} onClick={() => changeSelf('hobbies', '爱好')}>改</Btn></Row>
        <Row label="外貌" hint={d.profile.looks || '（没写）'}><Btn small={true} onClick={() => changeSelf('looks', '外貌')}>改</Btn></Row>
        <Row label="对你的称呼" hint={'她现在叫你「' + (d.ownerCall || '管理员') + '」' + (d.profile.ownerCall ? '' : '（你一开始设的）') + '。' + (d.ownerCallOk === true ? '她可以自己换个叫法，会通知你。' : '她现在不能自己改：' + d.ownerCallOk + '。') + '开关在「设置 → 身份」。'}>
          <Btn small={true} onClick={() => changeSelf('ownerCall', '对你的称呼')}>改</Btn>
        </Row>
        <Row label="想变成的样子" hint={(d.profile.goals || []).length ? d.profile.goals.map((g: any) => g.text).join('；') : '（没有）'}>
          {(d.profile.goals || []).length ? (
            <Btn small={true} onClick={async () => {
              const g = d.profile.goals[0]
              if (!(await confirm.ask('删掉「' + g.text + '」？', { confirmLabel: '删掉' }))) return
              await post('/mind/self/goal/drop', { text: g.text })
              void load()
            }}>删一个</Btn>
          ) : null}
        </Row>
      </Card>
      <Card fold="self-story" title="她的故事" desc="她用自己的话写的「我是怎么变成现在这样的」（叙事身份，McAdams）；有重要的经历时，睡觉整理会更新，重要的经历成为新的一章。" right={<Btn small={true} onClick={() => changeSelf('story', '她的故事', true)}>改</Btn>}>
        {d.profile.story.text ? <div className="ab-small" style={{ whiteSpace: 'pre-wrap' }}>{d.profile.story.text}</div> : <Empty text="还没写" />}
        {(d.profile.story.chapters || []).length ? <div className="ab-muted ab-small" style={{ marginTop: 8 }}>{'章节：' + d.profile.story.chapters.map((c: any) => mindDay(c.at).slice(0, 10) + ' ' + c.title).join(' · ')}</div> : null}
      </Card>
      <Card fold="self-versions" title="人格卡的版本" desc="谁改的、为什么改。退回会新存一个版本。人格卡原文在「人设」页编辑。">
        <div className="ab-list">
          {d.versions.persona.map((v: any, i: number) => (
            <div key={v.id} className="ab-li">
              <div className="meta">{mindDay(v.at) + ' · ' + (BY[v.by] || v.by) + ' · ' + v.data.chars + ' 字' + (v.data.name ? ' · ' + v.data.name : '')}</div>
              <div className="body">{v.reason || '（没写理由）'}</div>
              {i > 0 ? <Btn small={true} onClick={() => restore('persona', v.id)}>退回</Btn> : <span className="ab-muted ab-small">现在用的</span>}
            </div>
          ))}
        </div>
      </Card>
      <Card fold="self-changes" title="她改过自己的记录">
        {d.versions.self.length ? (
          <div className="ab-list">
            {d.versions.self.map((v: any) => (
              <div key={v.id} className="ab-li">
                <div className="meta">{mindDay(v.at) + ' · ' + (BY[v.by] || v.by)}</div>
                <div className="body">
                  {v.reason}
                  {v.data && v.data.what !== 'persona' && v.data.what !== 'story' ? (
                    <div className="ab-muted ab-small">{(v.data.before ? '「' + String(v.data.before).slice(0, 60) + '」→ ' : '') + '「' + String(v.data.after || '').slice(0, 80) + '」'}</div>
                  ) : null}
                </div>
                {v.data && v.data.what !== 'goal' ? <Btn small={true} onClick={() => restore('self', v.id)}>退回这一项</Btn> : null}
              </div>
            ))}
          </div>
        ) : <Empty text="还没改过" />}
      </Card>
      <Card fold="self-trait-versions" title="性格的版本" desc="每次不知不觉走了一步、你确认或退回，都存一个版本，写着理由。">
        {d.versions.traits.length ? (
          <div className="ab-list">
            {d.versions.traits.map((v: any, i: number) => (
              <div key={v.id} className="ab-li">
                <div className="meta">{mindDay(v.at) + ' · ' + (BY[v.by] || v.by)}</div>
                <div className="body ab-small">{v.reason}</div>
                {i > 0 ? <Btn small={true} onClick={() => restore('traits', v.id)}>退回</Btn> : null}
              </div>
            ))}
          </div>
        ) : <Empty text="还没有" />}
      </Card>
      <MindVersions versions={d.versions} restore={restore} load={load} toast={toast} />
      <Card fold="self-prompt" title="她看到的「她是谁」" desc="每轮放在系统提示词开头的内容（人格卡 + 她自己写的 + 故事摘要 + 不知不觉的变化）。很少变，所以大多数时候能命中缓存。">
        <pre className="ab-small" style={{ whiteSpace: 'pre-wrap', maxHeight: 360, overflow: 'auto' }}>{d.prompt}</pre>
      </Card>
      {confirm.node}
    </Fragment>
  )
}

export function Identity({ st, toast, reload, jump }: { st: any; toast: ToastFn; reload: () => void; jump?: any }) {
  const [mode, setMode] = useState(() => { try { return localStorage.getItem('aurabot.identity.mode') || 'self' } catch { return 'self' } })
  useEffect(() => { if (jump?.section === 'self-persona') setMode('persona') }, [jump])
  const pick = (v: string) => { setMode(v); try { localStorage.setItem('aurabot.identity.mode', v) } catch {} }
  return (
    <div className="ab-grid">
      <Card title="人格与自我" desc="人格卡是叙述底稿；名字、小名、自我描述和故事是她的自我记录。改名字/小名会双向同步。">
        <Seg value={mode} onChange={pick} options={[{ value: 'self', label: '自我与性格' }, { value: 'persona', label: '人格卡与头像' }]} />
      </Card>
      {mode === 'persona' ? <Persona st={st} toast={toast} reload={reload} /> : <MindSelf toast={toast} />}
    </div>
  )
}
