import React, { Fragment, useEffect, useState } from 'react'
import { errMsg, get, post } from '../lib/api'
import { useConfirm } from '../lib/confirmBus'
import { mindDay, type ToastFn } from '../lib/format'
import type { ApiResponse, JumpTarget, MindSelfResponse, PanelState } from '../types'
import { Btn, Card, Field, Range, Row, Seg } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify } from '../components/FormKit'
import { MindVersions } from '../components/MindVersions'
import { Persona } from '../components/PersonaEditor'

export function MindSelf({ toast, onEditPersona }: { toast: ToastFn; onEditPersona?: () => void }) {
  const [d, setD] = useState<ApiResponse<MindSelfResponse> | null>(null)
  const [draft, setDraft] = useState<Record<string, number> | null>(null)
  const [busy, setBusy] = useState(false)
  const [edit, setEdit] = useState<{ what: string; label: string; multiline: boolean; value: string } | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const [editErr, setEditErr] = useState('')
  const confirm = useConfirm()

  const load = () => get<MindSelfResponse>('/mind/self').then((r) => {
    if (r && r.ok !== false) {
      setD(r)
      setLoadErr('')
      setDraft(Object.fromEntries((r.personality?.traits || []).map((t) => [t.id, t.base])))
    } else {
      setD(r || null)
      setLoadErr(r?.message || '读不到她的人格与自我')
    }
  }).catch((e: unknown) => setLoadErr('连不上插件：' + errMsg(e)))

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

  const ps = d.personality || {}
  const profile = d.profile || {}
  const identity = d.identity || {}
  const story = profile.story || {}
  const versions = d.versions || {}
  const groups: Array<[string, string]> = [['E', '外向'], ['A', '宜人'], ['C', '尽责'], ['N', '情绪敏感'], ['O', '开放'], ['H', '诚实谦逊'], ['AT', '依恋'], ['X', '表达']]
  const restore = async (kind: string, id: string | number) => {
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
    const cur = what === 'values' || what === 'hobbies' || what === 'looks' ? profile[what]
      : what === 'story' ? story.text
      : what === 'name' ? identity.name
      : what === 'ownerCall' ? d.ownerCall : identity.nickname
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
  const unread = (ps.alerts || []).filter((a) => !a.read)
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
          <div className="ab-flex ab-gap-1">
            <Btn small={true} kind="primary" onClick={saveSelf}>保存</Btn>
            <Btn small={true} onClick={() => setEdit(null)}>取消</Btn>
          </div>
        </Card>
      ) : null}
      {unread.length ? (
        <Card title="提醒" right={<Btn small={true} onClick={async () => { await post('/mind/traits/alerts/read', {}); void load() }}>知道了</Btn>}>
          <div className="ab-list">
            {unread.map((a, i) => (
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
          <div className="ab-flex ab-gap-1">
            <Btn small={true} onClick={infer} disabled={busy}>{busy ? '推算中…' : '从人格卡推一份'}</Btn>
            <Btn small={true} kind="primary" onClick={confirmBase}>{ps.confirmed ? '保存本来的样子' : '确认这就是她'}</Btn>
          </div>
        )}
      >
        {!ps.confirmed ? (
          <div className="ab-note ab-mb-2">
            {ps.inferred ? '下面「本来的样子」是从人格卡推出来的，括号里是依据。看看像不像她，不像就拖一下，再点「确认这就是她」。' : '还没推过：点「从人格卡推一份」（会调用一次模型），或者直接拖滑块设好再确认。'}
          </div>
        ) : null}
        {groups.map(([g, label]) => (
          <div key={g} className="ab-mb-2">
            <div className="ab-muted ab-small ab-mt-1 ab-mb-1">{label}</div>
            {(ps.traits || []).filter((t) => t.group === g).map((t) => (
              <Row
                key={t.id}
                label={t.label}
                hint={'现在：' + (t.text || '') + (t.band !== t.baseBand ? `（从第 ${t.baseBand} 档变到第 ${t.band} 档）` : '') + (ps.inferred && ps.inferred.why && ps.inferred.why[t.id] ? '　依据：' + ps.inferred.why[t.id] : '')}
              >
                <div className="ab-trait-ctl">
                  <Range value={draft ? (draft[t.id] ?? t.base) : t.base} min={0.02} max={0.98} step={0.01} onChange={(v) => setDraft({ ...draft, [t.id]: v })} fmt={(v) => '本来 ' + Math.round(v * 100)} />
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
            {(ps.habits || []).map((x) => (
              <div key={x.id || `${x.sit}-${x.act}`} className="ab-li">
                <div className="meta">{(x.active ? '已经是习惯' : '还在形成') + ' · 出现过 ' + (x.count ?? 0) + ' 次'}</div>
                <div className="body">{x.sit + '时，' + x.act}</div>
              </div>
            ))}
          </div>
        ) : <Empty text="还没有" />}
      </Card>
      <Card title="她自己写下的" desc="她想通了可以随时改这些（人格卡、名字、价值观、爱好、外貌、自我故事、想变成的样子），改完会给你发通知（「心智参数 → 身份」里可以关），不需要你同意。年龄、生日、「专一」只有你能改。名字与小名在「人格卡与头像」中统一编辑并双向同步。">
        <Row label="名字与小名" hint={`名字：${identity.name || '（没有）'} · 小名：${identity.nickname || '（没有）'}（在「人格卡与头像」保存后会双向同步）`}>
          {onEditPersona ? <Btn small={true} kind="ghost" onClick={onEditPersona}>去人格卡修改 →</Btn> : null}
        </Row>
        <Row label="价值观" hint={profile.values || '（没写）'}><Btn small={true} onClick={() => changeSelf('values', '价值观')}>改</Btn></Row>
        <Row label="爱好" hint={(profile.hobbies || '（没写）') + '（群里聊到这些，她更想接话）'}><Btn small={true} onClick={() => changeSelf('hobbies', '爱好')}>改</Btn></Row>
        <Row label="外貌" hint={profile.looks || '（没写）'}><Btn small={true} onClick={() => changeSelf('looks', '外貌')}>改</Btn></Row>
        <Row label="对你的称呼" hint={'她现在叫你「' + (d.ownerCall || '管理员') + '」' + (profile.ownerCall ? '' : '（你一开始设的）') + '。' + (d.ownerCallOk === true ? '她可以自己换个叫法，会通知你。' : '她现在不能自己改：' + d.ownerCallOk + '。') + '开关在「心智参数 → 身份」。'}>
          <Btn small={true} onClick={() => changeSelf('ownerCall', '对你的称呼')}>改</Btn>
        </Row>
        <Row label="想变成的样子" hint={(profile.goals || []).length ? (profile.goals || []).map((g) => g.text).join('；') : '（没有）'}>
          {(profile.goals || []).length ? (
            <Btn small={true} onClick={async () => {
              const g = profile.goals?.[0]
              if (!g) return
              if (!(await confirm.ask('删掉「' + g.text + '」？', { confirmLabel: '删掉' }))) return
              await post('/mind/self/goal/drop', { text: g.text })
              void load()
            }}>删一个</Btn>
          ) : null}
        </Row>
      </Card>
      <Card fold="self-story" title="她的故事" desc="她用自己的话写的「我是怎么变成现在这样的」（叙事身份，McAdams）；有重要的经历时，睡觉整理会更新，重要的经历成为新的一章。" right={<Btn small={true} onClick={() => changeSelf('story', '她的故事', true)}>改</Btn>}>
        {story.text ? <div className="ab-small ab-pre-wrap">{story.text}</div> : <Empty text="还没写" />}
        {(story.chapters || []).length ? <div className="ab-muted ab-small ab-mt-2">{'章节：' + (story.chapters || []).map((c) => mindDay(c.at || 0).slice(0, 10) + ' ' + (c.title || '')).join(' · ')}</div> : null}
      </Card>
      <Card fold="self-versions" title="人格卡的版本" desc="谁改的、为什么改。退回会新存一个版本。人格卡原文在「人设」页编辑。">
        <div className="ab-list">
          {(versions.persona || []).map((v, i) => (
            <div key={v.id} className="ab-li">
              <div className="meta">{mindDay(v.at) + ' · ' + (BY[v.by || ''] || v.by || '') + ' · ' + (v.data?.chars ?? 0) + ' 字' + (v.data?.name ? ' · ' + v.data.name : '')}</div>
              <div className="body">{v.reason || '（没写理由）'}</div>
              {i > 0 ? <Btn small={true} onClick={() => restore('persona', v.id)}>退回</Btn> : <span className="ab-muted ab-small">现在用的</span>}
            </div>
          ))}
        </div>
      </Card>
      <Card fold="self-changes" title="她改过自己的记录">
        {(versions.self || []).length ? (
          <div className="ab-list">
            {(versions.self || []).map((v) => (
              <div key={v.id} className="ab-li">
                <div className="meta">{mindDay(v.at) + ' · ' + (BY[v.by || ''] || v.by || '')}</div>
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
        {(versions.traits || []).length ? (
          <div className="ab-list">
            {(versions.traits || []).map((v, i) => (
              <div key={v.id} className="ab-li">
                <div className="meta">{mindDay(v.at) + ' · ' + (BY[v.by || ''] || v.by || '')}</div>
                <div className="body ab-small">{v.reason}</div>
                {i > 0 ? <Btn small={true} onClick={() => restore('traits', v.id)}>退回</Btn> : null}
              </div>
            ))}
          </div>
        ) : <Empty text="还没有" />}
      </Card>
      <MindVersions versions={versions} restore={restore} load={load} toast={toast} />
      <Card fold="self-prompt" title="她看到的「她是谁」" desc="每轮放在系统提示词开头的内容（人格卡 + 她自己写的 + 故事摘要 + 不知不觉的变化）。很少变，所以大多数时候能命中缓存。">
        <pre className="ab-pre-scroll">{d.prompt}</pre>
      </Card>
      {confirm.node}
    </Fragment>
  )
}

export function Identity({ st, toast, reload, jump }: { st: PanelState; toast: ToastFn; reload: () => void; jump?: JumpTarget | null }) {
  const [mode, setMode] = useState(() => { try { return localStorage.getItem('kith.identity.mode') || 'self' } catch { return 'self' } })
  useEffect(() => { if (jump?.section === 'self-persona') setMode('persona') }, [jump])
  const pick = (v: string) => { setMode(v); try { localStorage.setItem('kith.identity.mode', v) } catch {} }
  return (
    <div className="ab-grid">
      <Card title="人格与自我" desc="人格卡是叙述底稿；名字、小名、自我描述和故事是她的自我记录。改名字/小名会双向同步。">
        <Seg value={mode} onChange={pick} options={[{ value: 'self', label: '自我与性格' }, { value: 'persona', label: '人格卡与头像' }]} />
      </Card>
      {mode === 'persona' ? <Persona st={st} toast={toast} reload={reload} /> : <MindSelf toast={toast} onEditPersona={() => pick('persona')} />}
    </div>
  )
}
