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

export function logEntryKey(e: LogEntry, seen: Map<string, number>): string {
  const base = `${e.time}\u0000${e.level}\u0000${e.area}\u0000${e.text}`
  const count = (seen.get(base) || 0) + 1
  seen.set(base, count)
  return count === 1 ? base : `${base}#${count}`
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
    let inFlight = false
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const load = async () => {
      if (!alive || inFlight) return
      inFlight = true
      try {
        const r = await get<LogsResponse>('/logs?limit=8&level=info', { signal: controller?.signal })
        if (alive && r && !r.aborted) setItems(r.entries || [])
      } finally {
        inFlight = false
      }
    }
    void load()
    const t = setInterval(() => { void load() }, 5000)
    return () => { alive = false; clearInterval(t); controller?.abort() }
  }, [open])
  const seen = new Map<string, number>()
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
            {items.toReversed().map((e) => <LogLine key={logEntryKey(e, seen)} e={e} />)}
          </div>
        )}
    </Card>
  )
}
