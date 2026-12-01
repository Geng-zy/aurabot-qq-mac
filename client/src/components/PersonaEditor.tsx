import React, { Fragment, useEffect, useState } from 'react'
import { avatarSrc, get, post } from '../lib/api'
import { AB_CONFIRM, useConfirm } from '../lib/confirmBus'
import {
  PSEC_COLORS, PSEC_SUGGEST, autoRows, cx, joinPersona, mindDay, personaDraftKey,
  psec, splitPersona, type PersonaSec, type ToastFn,
} from '../lib/format'
import { navIcon } from '../lib/navData'
import { AiButton, Btn, Card, Row, Seg, Select } from './Primitives'
import { Empty } from './StateViews'
import { notify } from './FormKit'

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
    <div className="ab-card ab-avatar-card">
      <div className="ab-flex ab-gap-3">
        <img className="ab-avatar-img" src={avatarSrc(st)} alt="头像" />
        <div>
          <b>头像</b>
          <div className="ab-muted ab-small">{custom ? '用的是你上传的图片' : '默认的大肥鱼'}</div>
        </div>
      </div>
      <div className="ab-flex ab-wrap ab-mt-3">
        <Btn small={true} kind="primary" onClick={() => pickAvatar(toast, reload)}>换一张</Btn>
        {custom ? <Btn small={true} kind="ghost" onClick={async () => { const r = await post('/avatar/reset'); toast(r.message, 'ok'); reload() }}>恢复默认</Btn> : null}
        <Btn small={true} kind="ghost" onClick={async () => {
          if (!(await AB_CONFIRM.ask('把这张图设成机器人号的 QQ 头像？', { confirmLabel: '同步' }))) return
          const r = await post('/avatar/sync-qq')
          notify(toast, r)
        }}>同步成 QQ 头像</Btn>
      </div>
      <div className="ab-muted ab-small ab-mt-2">这是面板里显示的头像；点「同步成 QQ 头像」才会改机器人号在 QQ 上的头像。</div>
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

export function Persona({ st, toast, reload }: { st: any; toast: ToastFn; reload: () => void }) {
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
            <div className="ab-flex ab-restore-banner">
              <span className="ab-small">{'发现上次没保存的人格改动（' + String(restore.body || '').length + ' 字' + (restore.at ? '，' + new Date(restore.at).toLocaleString() : '') + '）。要恢复吗？'}</span>
              <div className="ab-spacer" />
              <Btn small={true} kind="primary" onClick={restoreDraft}>恢复</Btn>
              <Btn small={true} kind="ghost" onClick={discardDraft}>丢弃</Btn>
            </div>
          ) : null}
          <Row label="名字"><input className="ab-input" value={edit.name} onChange={(e) => patch({ name: e.target.value })} /></Row>
          <Row label="小名" hint="和「人格与自我」里的小名联动"><input className="ab-input" value={edit.nickname || ''} onChange={(e) => patch({ nickname: e.target.value })} /></Row>
          <Row label="标签" hint="用逗号隔开"><input className="ab-input" value={edit.tags} onChange={(e) => patch({ tags: e.target.value })} /></Row>
          <div className="ab-flex ab-mt-3">
            <Seg value={whole ? 'whole' : 'secs'} onChange={(v) => setMode(v === 'whole')} options={[{ value: 'secs', label: '分节' }, { value: 'whole', label: '整段' }]} />
            <div className="ab-spacer" />
            <span className="ab-muted ab-small">{(edit.secs.length - 1) + ' 节 · ' + body.length + ' 字'}</span>
          </div>
          {whole ? (
            <textarea className="ab-textarea ab-persona-whole" value={body} onChange={(e) => setSecs(splitPersona(e.target.value))} />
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
          <div className="ab-flex ab-mt-3">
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

export function MindVersions({ versions, restore, load, toast }: { versions: any; restore: (k: string, id: any) => void; load: () => void; toast: ToastFn }) {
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
          <div className="ab-version-grid">
            {comparison.map((v) => (
              <div key={v.id}>
                <b>{'#' + v.id + ' · ' + mindDay(v.at)}</b>
                <p className="ab-small">{v.reason}</p>
                <pre className="ab-pre-scroll">{content(v)}</pre>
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
