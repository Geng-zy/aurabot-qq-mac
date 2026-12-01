import React, { useEffect, useState } from 'react'
import type { LogsResponse } from '../types'
import { get } from '../lib/api'
import { cx } from '../lib/format'
import { Btn, Card } from './Primitives'
import { Empty } from './StateViews'

export interface LogEntry {
  level: string
  time: string
  area: string
  text: string
}

export function LogLine({ e }: { e: LogEntry }) {
  return (
    <div className={cx('ab-log', e.level)}>
      <span className="t">{e.time}</span>
      <span className="a">{e.area}</span>
      <span className="m">{e.text}</span>
    </div>
  )
}

export function RecentLogs({ go }: { go: (tab: string) => void }) {
  const [items, setItems] = useState<LogEntry[] | null>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    let alive = true
    let controller: AbortController | null = null
    const load = () => {
      controller?.abort()
      controller = typeof AbortController === 'function' ? new AbortController() : null
      return get<LogsResponse>('/logs?limit=8&level=info', { signal: controller?.signal }).then((r) => {
        if (alive && !r?.aborted) setItems(r.entries || [])
      })
    }
    load()
    const t = setInterval(load, 5000)
    return () => { alive = false; clearInterval(t); controller?.abort() }
  }, [open])
  return (
    <Card
      fold="overview-logs"
      title="最近日志"
      className="ab-recent"
      onToggle={(e) => setOpen(e.currentTarget.open)}
      right={<Btn kind="ghost" small={true} onClick={() => go('logs')}>{'全部日志 →'}</Btn>}
    >
      {items === null ? <Empty icon="⏳" text="加载中…" />
        : items.length === 0 ? <p className="ab-muted ab-small">暂无日志</p>
        : (
          <div className="ab-logs compact">
            {items.toReversed().map((e, i) => <LogLine key={i} e={e} />)}
          </div>
        )}
    </Card>
  )
}
