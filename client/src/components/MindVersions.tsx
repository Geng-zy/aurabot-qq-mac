import React, { Fragment, useState } from 'react'
import type { MindHabit, MindVersionEntry, MindVersionsByKind } from '../types'
import { get, post } from '../lib/api'
import { useConfirm } from '../lib/confirmBus'
import { mindDay, type ToastFn } from '../lib/format'
import { Btn, Card, Row, Select } from './Primitives'
import { notify } from './FormKit'

export function MindVersions({ versions, restore, load, toast }: {
  versions: MindVersionsByKind
  restore: (k: string, id: string | number) => void
  load: () => void
  toast: ToastFn
}) {
  const [kind, setKind] = useState('traits')
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [comparison, setComparison] = useState<MindVersionEntry[] | null>(null)
  const [extra, setExtra] = useState<MindVersionEntry[]>([])
  const [hasMore, setHasMore] = useState(true)
  const [loading, setLoading] = useState(false)
  const confirm = useConfirm()
  const kinds = [{ value: 'traits', label: '性格' }, { value: 'habits', label: '习惯' }, { value: 'persona', label: '人格卡' }, { value: 'self', label: '自我' }]
  const rows = [...(versions[kind] || []), ...extra]
  const more = async () => {
    const last = rows.at(-1)
    if (!last) return
    setLoading(true)
    try {
      const r = await get<{ items?: MindVersionEntry[]; hasMore?: boolean }>('/mind/version/list?kind=' + kind + '&before=' + last.id)
      if (r.ok) { setExtra([...extra, ...(r.items || [])]); setHasMore(Boolean(r.hasMore)) }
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
    const r = await get<{ versions?: MindVersionEntry[] }>('/mind/version/compare?first=' + encodeURIComponent(first) + '&second=' + encodeURIComponent(second))
    if (r.ok) setComparison(r.versions || [])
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
  const content = (v: MindVersionEntry) => {
    const data = v.data || {}
    if (v.kind === 'persona') return [data.name, data.card].filter(Boolean).join('\n')
    if (v.kind === 'habits') return (data.habits || []).filter((x: MindHabit) => x.active).map((x: MindHabit) => x.sit + '时，' + x.act).join('\n') || '没有已经形成的习惯'
    if (v.kind === 'traits') return Object.entries(data.cur || {}).map(([key, value]) => key + ' · ' + Math.round(Number(value) * 100)).join('\n')
    return [data.before, data.after].filter(Boolean).join('\n\n')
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
