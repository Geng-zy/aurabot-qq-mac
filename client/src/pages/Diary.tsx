import React, { Fragment, useEffect, useRef, useState } from 'react'
import { errMsg, get, post } from '../lib/api'
import { useConfirm } from '../lib/confirmBus'
import { AUDIENCE_LABEL, AUDIENCE_OPTIONS, SOCIAL_KIND, setPath, timeAgo, type ToastFn } from '../lib/format'
import { modOn } from '../lib/navData'
import type {
  AurabotConfig, DiaryArchiveResponse, DiaryFriendItem, DiaryFriendsResponse,
  DiaryHistoryResponse, DiaryPreviewResponse, DraftSetter, GoFn, PanelState,
  QzoneSocialStateResponse,
} from '../types'
import { Btn, Card, Row, Select } from '../components/Primitives'
import { Empty, ErrorBlock, ModOff, Skeleton } from '../components/StateViews'
import { notify, useField } from '../components/FormKit'

function QzoneSocial({ draft, setDraft, toast }: { draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const f = useField(draft, setDraft)
  const [s, setS] = useState<QzoneSocialStateResponse | null>(null)
  const load = () => get<QzoneSocialStateResponse>('/qzone/social/state').then(setS)
  useEffect(() => { void load() }, [])
  return (
    <Card fold="diary-social" title="空间互动" right={f.sw('qzoneSocial.enabled')} desc="她醒着、空闲时会定期检查自己说说下的新评论，并决定是否回复。她想逛好友空间时，也会按设置点赞或评论。">
      <Row label="回复自己说说下的评论">{f.sw('qzoneSocial.replyOwn')}</Row>
      <Row label="评论好友的说说">{f.sw('qzoneSocial.commentFriends')}</Row>
      <Row label="顺手点赞">{f.sw('qzoneSocial.like')}</Row>
      <Row label="好友说说互动概率" hint="每条说说只判断一次">{f.percent('qzoneSocial.friendChance')}</Row>
      <Row label="你的说说互动概率">{f.percent('qzoneSocial.ownerChance')}</Row>
      <Row label="每天最多评论" hint="点赞不算">{f.range('qzoneSocial.maxPerDay', 0, 30, 1, (v) => v + ' 条')}</Row>
      <div className="ab-flex ab-mt-3">
        <span className="ab-muted ab-small">
          {s ? '今天评论了 ' + (s.count ?? 0) + ' 条' + (s.lastReplyCheck ? '，上次检查新评论 ' + timeAgo(s.lastReplyCheck) : '') + (s.lastRun ? '，上次逛空间 ' + timeAgo(s.lastRun) : '') : ''}
        </span>
        <div className="ab-spacer" />
        <Btn small={true} onClick={async () => { toast('ta去逛空间了…'); const r = await post('/qzone/social/run'); notify(toast, r); void load() }}>现在逛一次</Btn>
      </div>
      {s && s.history && s.history.length ? (
        <div className="ab-list ab-mt-3">
          {s.history.map((x, i) => (
            <div key={i} className="ab-li">
              <div className="meta">{timeAgo(x.at)}<br />{SOCIAL_KIND[x.kind] || x.kind}</div>
              <div className="body"><b>{x.who}</b>{x.post ? <span className="ab-muted">{' 的「' + x.post + '」'}</span> : null}{x.text ? <div>{x.text}</div> : null}</div>
            </div>
          ))}
        </div>
      ) : null}
    </Card>
  )
}

function DiaryAudience({ draft, setDraft, toast }: { draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const mode = draft.diary.visibility
  const partial = mode === 'selected' || mode === 'excluded'
  const [friends, setFriends] = useState<DiaryFriendItem[] | null>(null)
  const [query, setQuery] = useState('')
  const qqText = draft.diary.audienceQQs || ''
  const selected = Array.from(new Set(String(qqText).split(/[\s,，;；]+/).filter(Boolean)))
  const setList = (list: string[]) => setDraft(setPath(draft, 'diary.audienceQQs', Array.from(new Set(list)).join('\n')))
  const toggle = (qq: string) => setList(selected.includes(qq) ? selected.filter((q) => q !== qq) : [...selected, qq])
  return (
    <div>
      <Row label="谁能看" hint="和 QQ 空间的可见范围一致">
        <Select value={mode} options={AUDIENCE_OPTIONS} width={170} onChange={(v) => setDraft(setPath(draft, 'diary.visibility', v))} />
      </Row>
      {partial ? (
        <div className="ab-mt-3">
          <div className="ab-flex ab-gap-2 ab-mb-2">
            <Btn small={true} kind="ghost" onClick={async () => {
              try { const r = await get<DiaryFriendsResponse>('/diary/friends'); if (!r.ok) { toast(r.message || '读取好友失败'); return } setFriends(r.friends || []) } catch (e: unknown) { toast(errMsg(e)) }
            }}>从好友列表选择</Btn>
            <span className="ab-muted ab-small">{'已选 ' + selected.length + ' 人，只对之后发的说说生效'}</span>
          </div>
          {friends ? (
            <div className="ab-mb-2">
              <input className="ab-input" placeholder="搜索昵称或 QQ 号" value={query} onChange={(e) => setQuery(e.target.value)} />
              <div className="ab-scroll-sm ab-mt-2">
                {friends.filter((f) => ((f.name || '') + f.qq).toLowerCase().includes(query.toLowerCase())).map((f) => (
                  <label key={f.qq} className="ab-checkrow">
                    <input type="checkbox" checked={selected.includes(f.qq)} onChange={() => toggle(f.qq)} />
                    {' ' + (f.name || '（无备注）') + '（' + f.qq + '）'}
                  </label>
                ))}
              </div>
            </div>
          ) : null}
          <textarea className="ab-textarea ab-textarea-sm" placeholder="也可以直接填 QQ 号，一行一个" value={qqText} onChange={(e) => setDraft(setPath(draft, 'diary.audienceQQs', e.target.value))} />
          <div className="ab-small ab-muted ab-mt-2">{mode === 'selected' ? '名单为空时不会发布，也不会退回公开。' : '这些好友看不到之后的说说。'}</div>
        </div>
      ) : null}
    </div>
  )
}

function DiaryMedia({ st, draft, setDraft, toast }: { st: PanelState; draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const f = useField(draft, setDraft)
  const [preview, setPreview] = useState<DiaryPreviewResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  const unsaved = JSON.stringify(draft.diary) !== JSON.stringify(st.config.diary)
  useEffect(() => { request.current++; setPreview(null); setBusy(false) }, [JSON.stringify(draft.diary)])
  useEffect(() => () => { request.current++ }, [])
  const generate = async () => {
    const id = ++request.current
    setBusy(true)
    setPreview(null)
    try {
      const result = await post<DiaryPreviewResponse>('/diary/preview', {})
      if (id !== request.current) return
      if (!result.ok) { toast(result.message || '预览没有生成'); return }
      setPreview(result)
    } finally { if (id === request.current) setBusy(false) }
  }
  return (
    <Card fold="diary-rich" title="图文日记与预览" right={f.sw('diary.rich.enabled')} desc="默认关闭。开启后围绕公开浏览经历或心情写日记，按备注挑选配图；关闭后沿用原来的日记流程。">
      {draft.diary.rich?.enabled ? (
        <div>
          <Row label="表情包" hint="默认关闭，需管理员单独开启；开启后可能将从群聊收藏的表情图发布到空间">{f.sw('diary.rich.stickers')}</Row>
          <Row label="公开浏览配图" hint="仅取已浏览作品的公开封面；发布会附原作者和作品链接">{f.sw('diary.rich.browsing')}</Row>
          <Row label="使用指定目录的图片" hint="只放你允许自动发布到空间的图片；文件内容不会自动识别隐私">{f.sw('diary.rich.local')}</Row>
          <Row label="本地图片目录" hint="由管理员主动填写完整路径。留空不扫描；不读取桌面或聊天截图">{f.text('diary.rich.folder', { placeholder: '留空不读取本地图库' })}</Row>
          <Row label="每篇最多配图">{f.num('diary.rich.maxImages', { min: 1, max: 4 })}</Row>
        </div>
      ) : null}
      <div className="ab-small ab-muted ab-my-3">先保存设置再预览。预览不会发布、记入发布历史或消耗当天次数；「现在写一篇」会重新写作，遵守保存的可见范围。</div>
      {unsaved ? <div className="ab-small ab-warn-text ab-mb-2">日记设置尚未保存，保存后可生成预览。</div> : null}
      <Btn kind="ghost" disabled={busy || unsaved} onClick={generate}>{busy ? '正在生成预览…' : '生成预览（不发布）'}</Btn>
      {preview ? (
        <div className="ab-note ab-mt-3">
          <div className="ab-small ab-muted">{'预览 · ' + (preview.label || '') + ' · 尚未发布'}</div>
          <div className="ab-pre-wrap ab-my-2">{preview.text}</div>
          <div className="ab-diary-figs">
            {(preview.media || []).map((image) => (
              <figure key={image.id} className="ab-diary-fig">
                <img className="ab-diary-img" src={image.src} alt={image.caption || '日记配图'} />
                <figcaption className="ab-small ab-muted ab-mt-1">
                  {image.kind === 'browsing' || image.sourceKind === 'browsing' ? (image.platform || '') + ' · ' + (image.title || '') : image.kind === 'local' ? '管理员指定图库 · ' + (image.caption || '') : '表情包 · ' + (image.caption || '')}
                </figcaption>
              </figure>
            ))}
          </div>
          {(preview.warnings || []).map((warning, i) => <div key={i} className="ab-small ab-warn-text">{warning}</div>)}
        </div>
      ) : null}
    </Card>
  )
}

function DiaryArchive({ st, draft, setDraft, toast }: { st: PanelState; draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn }) {
  const f = useField(draft, setDraft)
  const [status, setStatus] = useState<DiaryArchiveResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const unsaved = JSON.stringify(draft.diary.archive) !== JSON.stringify(st.config.diary.archive)
  const load = async (signal?: AbortSignal) => {
    const r = await get<DiaryArchiveResponse>('/diary/archive', { signal })
    if (!signal?.aborted && !r?.aborted) setStatus(r)
  }
  useEffect(() => {
    let alive = true
    let inFlight = false
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const tick = async () => {
      if (!alive || inFlight) return
      inFlight = true
      try { await load(controller?.signal) } finally { inFlight = false }
    }
    void tick()
    const timer = setInterval(() => { void tick() }, 15_000)
    return () => { alive = false; clearInterval(timer); controller?.abort() }
  }, [])
  return (
    <Card fold="diary-archive" title="按日期归档浏览图" right={f.sw('diary.archive.enabled')} desc="默认关闭。每五分钟把已有的公开浏览配图保存一份，按浏览日期放入 20261031 这样的文件夹。不截取桌面或聊天。">
      <Row label="归档文件夹" hint="管理员主动指定的输出目录，留空不保存；每张图附来源说明文件">{f.text('diary.archive.folder', { placeholder: '请填写完整路径' })}</Row>
      <div className="ab-small ab-muted ab-my-2">{status ? '已归档 ' + (status.count ?? 0) + ' 张' + (status.lastAt ? ' · 最近收集 ' + new Date(status.lastAt).toLocaleString() : '') : '正在读取归档状态…'}</div>
      {status?.error ? <div className="ab-small ab-warn-text">{status.error}</div> : null}
      <Btn kind="ghost" disabled={busy || unsaved || !draft.diary.archive?.enabled || !draft.diary.archive?.folder} onClick={async () => {
        setBusy(true)
        try { const result = await post('/diary/archive/collect', {}); toast(result.message || '归档完成'); await load() }
        finally { setBusy(false) }
      }}>{busy ? '正在收集…' : '现在收集浏览图'}</Btn>
      <div className="ab-small ab-muted ab-mt-2">先保存设置。总开关关闭或试运行开启时不保存图片；归档本身不会发布到空间。要用作日记配图，另在上方启用指定图库。</div>
    </Card>
  )
}

export function Diary({ st, draft, setDraft, toast, go }: { st: PanelState; draft: AurabotConfig; setDraft: DraftSetter; toast: ToastFn; go?: GoFn }) {
  const f = useField(draft, setDraft)
  const [data, setData] = useState<(DiaryHistoryResponse & { ok?: boolean }) | null>(null)
  const [loadErr, setLoadErr] = useState('')
  const on = modOn(st, 'diary')
  const load = () => (on ? get<DiaryHistoryResponse>('/diary/history').then((r) => {
    if (r && r.ok !== false) { setData(r); setLoadErr(''); if (r.warning) toast(r.warning) } else { setData(null); setLoadErr(r?.message || '读不到日记状态') }
  }).catch((e: unknown) => setLoadErr('连不上插件：' + errMsg(e))) : Promise.resolve())
  useEffect(() => { void load() }, [on])
  const confirm = useConfirm()
  const socialOn = modOn(st, 'qzone-social')
  const social = socialOn ? <QzoneSocial draft={draft} setDraft={setDraft} toast={toast} /> : <ModOff name="空间互动" go={go} />
  const compat = <Card title="QZone Web 兼容模式" right={f.sw('diary.qzoneWebCompat')} desc="默认关闭，日记和空间互动沿用网关原有的空间接口。只有网关不支持空间接口时才需要开启；开启后通过 OneBot 取登录凭据，直接请求 QQ 空间 Web 接口。" />
  if (!on) return <Fragment><div className="ab-grid">{socialOn ? compat : null}<ModOff name="空间日记" go={go} />{social}</div>{confirm.node}</Fragment>
  return (
    <div className="ab-grid">
      {compat}
      <Card title="空间日记" right={f.sw('diary.enabled')} desc="她用可公开的经历和当前心情写说说。普通日记只在「仅自己可见」时自动从当天的画作或表情包里配图。">
        <Row label="每天自动发布上限" hint="设为 0 可暂停自动发布">{f.num('diary.timesPerDay', { min: 0, max: 6 })}</Row>
        <Row label="日界线" hint="凌晨算前一天还是新的一天；默认 04:00，填 00:00 按自然日统计">{f.text('diary.dayStart', { size: 'sm', placeholder: '04:00' })}</Row>
        <Row label="自动发布时段" hint="按心智时区，空闲且有动力时才写">{f.text('diary.windowStart', { size: 'sm' })}<span className="ab-muted">到</span>{f.text('diary.windowEnd', { size: 'sm' })}</Row>
        <Row label="自动发布最短间隔">{f.num('diary.minGapMinutes', { min: 0 })}<span className="ab-muted">分钟</span></Row>
        <Row label="字数">{f.num('diary.minChars', { min: 10 })}<span className="ab-muted">到</span>{f.num('diary.maxChars', { min: 20 })}<span className="ab-muted">字</span></Row>
        <DiaryAudience draft={draft} setDraft={setDraft} toast={toast} />
      </Card>
      <Card
        section="diary-write"
        title="现在写日记"
        right={(
          <div className="ab-flex">
            {data?.automatic ? <span className="ab-muted ab-small">{'今天 ' + data.automatic.count + '/' + data.automatic.limit + ' · ' + (data.automatic.reason || '等她空闲时决定')}</span> : null}
            <Btn small={true} kind="ghost" title="刷新空间状态" onClick={load}>
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden={true}>
                <path d="M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17" />
              </svg>
            </Btn>
            <Btn small={true} kind="primary" onClick={async () => {
              toast('ta在写了…')
              try {
                const r = await post<{ dryRun?: boolean; warnings?: string[] }>('/diary/run', {})
                const message = r.dryRun ? '写好了（试运行，没真发）' : '发出去了'
                toast(r.ok ? [message, ...(r.warnings || [])].join('；') : r.message)
              } catch (e: unknown) { toast(errMsg(e)) }
              finally { await load() }
            }}>现在写一篇</Btn>
            <Btn small={true} onClick={async () => { const r = await post('/diary/run', { visibility: 'self' }); toast(r.message || (r.ok ? '已写入日记' : '日记生成失败')); await load() }}>写一篇仅自己可见的日记</Btn>
          </div>
        )}
      />
      <DiaryMedia st={st} draft={draft} setDraft={setDraft} toast={toast} />
      <DiaryArchive st={st} draft={draft} setDraft={setDraft} toast={toast} />
      <Card fold="diary-history" title="发布历史">
        {loadErr ? <ErrorBlock title="读不到日记状态" message={loadErr} hint="空间日记由 diary 模块提供。" onRetry={load} />
          : !data ? <Skeleton kind="row" rows={3} label="正在读日记状态" />
          : !data.items || data.items.length === 0 ? <Empty icon="📔" title="还没写过日记" text="到了设定的时段、她又正好有空有动力时会自己写一条；也可以现在让她写一篇试试。" />
          : (
            <div className="ab-list">
              {data.items.map((d, i) => (
                <div key={i} className="ab-li">
                  <div className="meta">{new Date(d.at).toLocaleString()}<br />{d.deletedAt ? '已从空间删除' : d.dryRun ? '试运行' : d.ok ? (AUDIENCE_LABEL[d.visibility || ''] || '已发布') : '失败'}</div>
                  <div className="body">
                    {d.text}
                    {(d.warnings || []).map((warning, index) => <div key={index} className="ab-small ab-warn-text">{warning}</div>)}
                    {d.error ? <div className="ab-small ab-err-text">{d.error}</div> : null}
                  </div>
                  {d.tid && !d.deletedAt ? (
                    <Btn small={true} kind="ghost" onClick={async () => {
                      if (!(await confirm.ask('从 QQ 空间删除这条说说？', { confirmLabel: '删除' }))) return
                      try { const r = await post('/qzone/delete', { tid: d.tid }); toast(r.message) } catch (e: unknown) { toast(errMsg(e)) }
                      finally { await load() }
                    }}>从空间删除</Btn>
                  ) : null}
                </div>
              ))}
            </div>
          )}
      </Card>
      {social}
      {confirm.node}
    </div>
  )
}
