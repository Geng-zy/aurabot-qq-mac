import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { LogsResponse } from '../types'
import { errMsg, get } from '../lib/api'
import { Card, Select, Switch, type SelectOption } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { LogLine, logEntryKey, type LogEntry } from '../components/LogsView'

const LEVEL_OPTIONS: SelectOption<string>[] = [
  { value: 'debug', label: '全部' },
  { value: 'info', label: '一般' },
  { value: 'warn', label: '警告' },
  { value: 'error', label: '错误' },
]

const AREA_OPTIONS: SelectOption<string>[] = [
  { value: '', label: '所有模块' },
  { value: 'core', label: '核心' },
  { value: 'chat', label: '聊天' },
  { value: 'onebot', label: 'QQ 网关' },
  { value: 'snowluma', label: 'SnowLuma' },
  { value: 'sticker', label: '表情' },
  { value: 'qzone', label: '空间' },
  { value: 'voice', label: '语音' },
  { value: 'imagegen', label: '生图' },
  { value: 'mind', label: '心智' },
]

export function Logs() {
  const [items, setItems] = useState<LogEntry[] | null>(null)
  const [level, setLevel] = useState('info')
  const [area, setArea] = useState('')
  const [auto, setAuto] = useState(true)
  const [err, setErr] = useState('')
  const inFlightRef = useRef(false)
  const load = useCallback(async (signal?: AbortSignal) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    try {
      const r = await get<LogsResponse>('/logs?limit=400&level=' + level + '&area=' + area, { signal })
      if (signal?.aborted || r?.aborted) return
      if (r && r.ok !== false) { setItems(r.entries || []); setErr('') } else { setItems([]); setErr(r?.message || '读不到日志') }
    } catch (e: unknown) {
      if (!signal?.aborted) { setItems([]); setErr('连不上插件：' + errMsg(e)) }
    } finally {
      inFlightRef.current = false
    }
  }, [level, area])
  useEffect(() => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    void load(controller?.signal)
    if (!auto) return () => controller?.abort()
    const t = setInterval(() => { void load(controller?.signal) }, 3000)
    return () => { clearInterval(t); controller?.abort() }
  }, [load, auto])
  const seen = new Map<string, number>()
  return (
    <Card
      title="日志"
      desc={'所有后台动作都在这里，令牌和密码已自动打码。完整日志文件在 ~/.dsh/plugins-data/aurabot/logs/。'}
      right={(
        <div className="ab-flex">
          <Select value={level} onChange={setLevel} width={110} options={LEVEL_OPTIONS} />
          <Select value={area} onChange={setArea} width={130} options={AREA_OPTIONS} />
          <span className="ab-switch-row"><Switch on={auto} onChange={setAuto} /><span className="ab-muted ab-small">自动刷新</span></span>
        </div>
      )}
    >
      {err ? <ErrorBlock title="读不到日志" message={err} onRetry={() => { void load() }} />
        : items === null ? <Skeleton kind="row" rows={6} label="正在读日志" />
        : items.length === 0 ? <Empty icon="🗒️" title="没有符合条件的日志" text="换个级别或模块看看；「全部」会显示 debug 级别的细节。" action="看全部级别" onAction={() => { setLevel('debug'); setArea('') }} />
        : <div className="ab-logs">{items.toReversed().map((e) => <LogLine key={logEntryKey(e, seen)} e={e} />)}</div>}
    </Card>
  )
}
