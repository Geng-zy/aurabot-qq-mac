import React, { useCallback, useEffect, useState } from 'react'
import { get } from '../lib/api'
import { Card, Select, Switch } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { LogLine, type LogEntry } from '../components/LogsView'

export function Logs() {
  const [items, setItems] = useState<LogEntry[] | null>(null)
  const [level, setLevel] = useState('info')
  const [area, setArea] = useState('')
  const [auto, setAuto] = useState(true)
  const [err, setErr] = useState('')
  const load = useCallback(() => get('/logs?limit=400&level=' + level + '&area=' + area).then((r) => {
    if (r && r.ok !== false) { setItems(r.entries || []); setErr('') } else { setItems([]); setErr(r?.message || '读不到日志') }
  }).catch((e) => { setItems([]); setErr('连不上插件：' + e.message) }), [level, area])
  useEffect(() => {
    void load()
    if (!auto) return
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [load, auto])
  return (
    <Card
      title="日志"
      desc={'所有后台动作都在这里，令牌和密码已自动打码。完整日志文件在 ~/.dsh/plugins-data/aurabot/logs/。'}
      right={(
        <div className="ab-flex">
          <Select value={level} onChange={setLevel} width={110} options={[['debug', '全部'], ['info', '一般'], ['warn', '警告'], ['error', '错误']].map(([value, label]) => ({ value, label }))} />
          <Select value={area} onChange={setArea} width={130} options={[['', '所有模块'], ['core', '核心'], ['chat', '聊天'], ['onebot', 'QQ 网关'], ['snowluma', 'SnowLuma'], ['sticker', '表情'], ['qzone', '空间'], ['voice', '语音'], ['imagegen', '生图'], ['mind', '心智']].map(([value, label]) => ({ value, label }))} />
          <span className="ab-switch-row"><Switch on={auto} onChange={setAuto} /><span className="ab-muted ab-small">自动刷新</span></span>
        </div>
      )}
    >
      {err ? <ErrorBlock title="读不到日志" message={err} onRetry={load} />
        : items === null ? <Skeleton kind="row" rows={6} label="正在读日志" />
        : items.length === 0 ? <Empty icon="🗒️" title="没有符合条件的日志" text="换个级别或模块看看；「全部」会显示 debug 级别的细节。" action="看全部级别" onAction={() => { setLevel('debug'); setArea('') }} />
        : <div className="ab-logs">{items.slice().reverse().map((e, i) => <LogLine key={i} e={e} />)}</div>}
    </Card>
  )
}
