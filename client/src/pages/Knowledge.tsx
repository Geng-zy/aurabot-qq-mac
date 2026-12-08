import React, { useEffect, useRef, useState } from 'react'
import { errMsg, get, post } from '../lib/api'
import { useConfirm } from '../lib/confirmBus'
import { isEnterSubmit, type ToastFn } from '../lib/format'
import type { KnowledgeFileItem, KnowledgeHit, KnowledgeListResponse, KnowledgeReadResponse, KnowledgeSearchResponse } from '../types'
import { Btn, Card, Row, Select } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'

export function Knowledge({ toast }: { toast: ToastFn }) {
  const [list, setList] = useState<KnowledgeFileItem[] | null>(null)
  const [edit, setEdit] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<{ path: string; text: string; total?: number; truncated?: boolean; offset?: number } | null>(null)
  const readSeq = useRef(0)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<KnowledgeHit[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [submittedQ, setSubmittedQ] = useState('')
  const [renaming, setRenaming] = useState<{ path: string; value: string } | null>(null)
  const [folderFilter, setFolderFilter] = useState('')
  const [note, setNote] = useState({ title: '', content: '', scope: 'all' })
  const [loadErr, setLoadErr] = useState('')
  const confirm = useConfirm()

  const load = () => get<KnowledgeListResponse>('/knowledge/list').then((r) => {
    if (r && r.ok !== false) { setList(r.list || []); setLoadErr('') } else { setList([]); setLoadErr(r?.message || '读不到知识库') }
  }).catch((e: unknown) => { setList([]); setLoadErr('连不上插件：' + errMsg(e)) })

  useEffect(() => { void load() }, [])

  const mark = (text: string) => {
    const needle = String(submittedQ || q || '').trim()
    if (!needle) return text
    const safe = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return String(text || '').split(new RegExp('(' + safe + ')', 'ig')).map((part, i) => (part.toLowerCase() === needle.toLowerCase() ? <mark key={i}>{part}</mark> : part))
  }

  const preview = async (path: string) => {
    const seq = ++readSeq.current
    setOpen({ path, text: '加载中…' })
    const r = await get<KnowledgeReadResponse>('/knowledge/read?path=' + encodeURIComponent(path) + '&offset=0&limit=30000')
    if (seq !== readSeq.current) return
    setOpen(r.ok ? { path, text: r.text || '', total: r.total, truncated: r.truncated, offset: String(r.text || '').length } : { path, text: r.message || '读取失败' })
  }

  const loadMore = async () => {
    if (!open?.path || open.truncated === false) return
    const seq = ++readSeq.current
    const r = await get<KnowledgeReadResponse>('/knowledge/read?path=' + encodeURIComponent(open.path) + '&offset=' + encodeURIComponent(open.offset || 0) + '&limit=30000')
    if (seq !== readSeq.current) return
    if (!r.ok) { toast(r.message || '读取失败', 'err'); return }
    setOpen({ ...open, text: open.text + (r.text || ''), total: r.total, truncated: r.truncated, offset: (open.offset || 0) + String(r.text || '').length })
  }

  const importScope = (text: string) => {
    const clean = String(text || '').replace(/^\uFEFF/, '').replace(/^\s*?(?=---\s*\n)/u, '')
    const m = /^---\s*\n([\s\S]*?)\n---/u.exec(clean)
    const line = m?.[1]?.split(/\r?\n/).find((x) => /^\s*(scope|visibility)\s*:/i.test(x))
    if (!line) return note.scope || 'all'
    return line.replace(/^\s*(scope|visibility)\s*:\s*/i, '').trim().replace(/^['"]|['"]$/g, '')
  }

  const importFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      const scope = importScope(text)
      if (!(await confirm.ask('导入「' + file.name + '」？', { hint: '可见范围：' + (scope || '（空，服务端会拒绝）'), confirmLabel: '写入知识库' }))) return
      const r = await post('/knowledge/note', { title: file.name.replace(/\.[^.]+$/, ''), content: text, scope })
      toast(r.ok ? '导入了' : (r.message || '导入失败'), r.ok ? 'ok' : 'err')
      if (r.ok) void load()
    } catch (error: unknown) { toast('读取文件失败：' + errMsg(error), 'err') }
    e.target.value = ''
  }

  const search = async (reset = true) => {
    const needle = reset ? q.trim() : submittedQ.trim()
    if (!needle) { setHits([]); setHasMore(false); return }
    if (reset) setSubmittedQ(needle)
    const offset = reset ? 0 : hits.length
    const r = await get<KnowledgeSearchResponse>('/knowledge/search?q=' + encodeURIComponent(needle) + '&limit=30&offset=' + offset)
    const next = r.list || []
    setHits(reset ? next : [...hits, ...next])
    setHasMore(Boolean(r.hasMore))
  }

  const importFolder = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files || [])].filter((f) => /\.(md|txt)$/i.test(f.name))
    if (!files.length) { toast('文件夹里没有 .md / .txt', 'err'); return }
    const previews: string[] = []
    const ready: Array<{ file: File; text: string; scope: string }> = []
    const preFailed: string[] = []
    for (const file of files) {
      try {
        const text = await file.text()
        const scope = importScope(text)
        if (!scope) { preFailed.push(`${file.name}: scope 为空`); continue }
        ready.push({ file, text, scope })
        previews.push(`${file.name} → ${scope}`)
      } catch (error: unknown) { preFailed.push(`${file.name}: ${errMsg(error)}`) }
    }
    if (!(await confirm.ask('导入 ' + ready.length + ' 份文件？', { hint: (previews.join('\n') + (preFailed.length ? '\n不会提交：' + preFailed.join('\n') : '')).slice(0, 400), confirmLabel: '写入知识库' }))) {
      e.target.value = ''
      return
    }
    let ok = 0
    const failed = [...preFailed]
    for (const { file, text, scope } of ready) {
      try {
        const rel = 'webkitRelativePath' in file ? String((file as File & { webkitRelativePath?: string }).webkitRelativePath || '') : ''
        const folder = String(rel || file.name).split('/').slice(0, -1).join('/')
        const r = await post('/knowledge/note', { title: file.name.replace(/\.[^.]+$/, ''), content: text, scope, folder })
        if (r.ok) ok++
        else failed.push(`${file.name}: ${r.message || '失败'}`)
      } catch (error: unknown) { failed.push(`${file.name}: ${errMsg(error)}`) }
    }
    toast(`导入 ${ok}/${files.length}${failed.length ? '；失败：' + failed.slice(0, 3).join('；') : ''}`, ok ? 'ok' : 'err')
    void load()
    e.target.value = ''
  }

  const save = async (path: string) => {
    const current = list?.find((f) => f.path === path)?.scope
    const scope = edit[path] ?? current
    if (!scope) { toast('scope 不能为空', 'err'); return }
    const r = await post('/knowledge/scope', { path, scope })
    toast(r.ok ? '改好了' : (r.message || '没改成'), r.ok ? 'ok' : 'err')
    if (r.ok) void load()
  }

  const folders = list ? [...new Set(list.map((f) => f.path.split('/').slice(0, -1).join('/')).filter(Boolean))] : []
  const shown = list ? (folderFilter ? list.filter((f) => f.path.split('/').slice(0, -1).join('/') === folderFilter) : list) : null
  const rows = shown ? shown.map((f) => (
    <tr key={f.path}>
      <td>
        {renaming && renaming.path === f.path ? (
          <div className="ab-flex ab-gap-1">
            <input className="ab-input sm" value={renaming.value} onChange={(e) => setRenaming({ path: f.path, value: e.target.value })} />
            <Btn small={true} onClick={async () => {
              const r = await post('/knowledge/rename', { path: f.path, title: renaming.value })
              toast(r.ok ? '改好了' : (r.message || '没改成'), r.ok ? 'ok' : 'err')
              if (r.ok) { setRenaming(null); void load() }
            }}>保存</Btn>
            <Btn small={true} kind="ghost" onClick={() => setRenaming(null)}>取消</Btn>
          </div>
        ) : (
          <div>
            <button type="button" className="ab-link" onClick={() => preview(f.path)}><b>{f.title}</b></button>
            <div className="ab-muted ab-small">{f.path}</div>
          </div>
        )}
      </td>
      <td>
        <input
          className="ab-input"
          value={edit[f.path] ?? f.scope}
          placeholder="all / private / group / qq:group:9"
          onChange={(e) => setEdit({ ...edit, [f.path]: e.target.value })}
        />
      </td>
      <td className="ab-right">
        <Btn small={true} onClick={() => save(f.path)}>保存</Btn>
        <Btn small={true} kind="ghost" onClick={() => setRenaming({ path: f.path, value: f.title })}>改名</Btn>
        <Btn small={true} kind="danger" onClick={async () => {
          if (!(await confirm.ask('删掉这个知识库文件？', { confirmLabel: '删掉' }))) return
          const r = await post('/knowledge/delete', { path: f.path })
          toast(r.ok ? '删掉了' : (r.message || '删不掉'), r.ok ? 'ok' : 'err')
          if (r.ok) void load()
        }}>删除</Btn>
      </td>
    </tr>
  )) : []

  return (
    <div className="ab-grid">
      <Card
        section="knowledge-files"
        title="知识库文件"
        desc="data/knowledge 下的 Markdown / 文本。scope 控制哪些会话能读。"
        right={(
          <span className="ab-flex ab-gap-1">
            <Select value={folderFilter} onChange={setFolderFilter} width={170} options={[{ value: '', label: '全部目录' }, ...folders.map((f) => ({ value: f, label: f }))]} />
            <Btn small={true} kind="ghost" onClick={load}>刷新</Btn>
          </span>
        )}
      >
        {loadErr ? <ErrorBlock title="读不到知识库" message={loadErr} hint="知识库文件在数据目录 knowledge/ 下。" onRetry={load} />
          : !list ? <Skeleton kind="row" rows={4} label="正在读知识库" />
          : list.length === 0 ? (
            <Empty
              icon="📚"
              title="知识库还是空的"
              text="把资料放进数据目录的 knowledge/raw（支持 Markdown 与纯文本），或者在这一页直接写一篇笔记。"
              action="写第一篇笔记"
              onAction={() => { const box = document.getElementById('ab-knowledge-new'); box?.scrollIntoView({ block: 'center' }); (box?.querySelector('input,textarea') as HTMLElement | null)?.focus() }}
            />
          ) : <div className="ab-scroll-table"><table className="ab-table"><tbody>{rows}</tbody></table></div>}
      </Card>
      <Card title="全文搜索" desc="在 knowledge/raw 和 notes 里按关键词搜，返回命中的文件和片段。">
        <div className="ab-flex ab-gap-2">
          <input className="ab-input ab-flex-1" value={q} placeholder="搜资料、笔记、设定…" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (isEnterSubmit(e)) void search() }} />
          <Btn small={true} onClick={() => search(true)}>搜索</Btn>
        </div>
        {hits.length ? (
          <div className="ab-mt-2">
            {hits.map((x, i) => (
              <button key={i} type="button" className="ab-link ab-link-hit" onClick={() => preview(x.path)}>
                <b>{x.path}</b>
                <div className="ab-muted ab-small">{mark(x.snippet)}</div>
              </button>
            ))}
          </div>
        ) : null}
        {hasMore ? <div className="ab-mt-2"><Btn small={true} onClick={() => search(false)}>加载更多</Btn></div> : null}
      </Card>
      <Card id="ab-knowledge-new" title="写一篇笔记" desc="写进 knowledge/notes，之后可以检索。scope 控制哪些会话能读。">
        <div className="ab-note ab-mb-2">{`导入范围预览：${note.scope || 'all'}（文件自带 scope 优先；导入前可在下面修改）`}</div>
        <Row label="标题"><input className="ab-input wide" value={note.title} placeholder="例如：九群设定" onChange={(e) => setNote({ ...note, title: e.target.value })} /></Row>
        <Row label="scope"><input className="ab-input wide" value={note.scope} placeholder="all / private / group / qq:group:9" onChange={(e) => setNote({ ...note, scope: e.target.value })} /></Row>
        <Row label="正文"><textarea className="ab-input wide" rows={5} value={note.content} placeholder="Markdown 正文" onChange={(e) => setNote({ ...note, content: e.target.value })} /></Row>
        <div className="ab-flex ab-mt-2 ab-wrap">
          <label className="ab-file-btn">
            导入文件
            <input type="file" accept=".md,.txt,text/markdown,text/plain" className="ab-hidden-input" onChange={importFile} />
          </label>
          <label className="ab-file-btn">
            导入文件夹
            <input type="file" webkitdirectory="" multiple={true} className="ab-hidden-input" onChange={importFolder} />
          </label>
          <Btn small={true} onClick={async () => {
            const r = await post('/knowledge/note', note)
            toast(r.ok ? '写好了' : (r.message || '没写成'), r.ok ? 'ok' : 'err')
            if (r.ok) { setNote({ title: '', content: '', scope: 'all' }); void load() }
          }}>写入知识库</Btn>
        </div>
      </Card>
      {open ? (
        <Card title={open.path} right={<Btn small={true} kind="ghost" onClick={() => { readSeq.current++; setOpen(null) }}>关闭</Btn>}>
          <pre className="ab-pre-scroll">{open.text}</pre>
          {open.total ? <div className="ab-small ab-muted ab-mt-2">{`已显示 ${String(open.text || '').length} / ${open.total} 字` + (open.truncated ? '，还有后续内容' : '，已到结尾')}</div> : null}
          {open.truncated ? <div className="ab-mt-2"><Btn small={true} onClick={loadMore}>加载更多</Btn></div> : null}
        </Card>
      ) : null}
      {confirm.node}
    </div>
  )
}
