import React, { useEffect, useRef, useState } from 'react'
import { errMsg, type ApiResponse, type GoFn, type JumpTarget, type MindParamGroup, type MindParamSpec, type MindParamValue, type MindSettingsResponse } from '../types'
import { get, post } from '../lib/api'
import { cx, isEnterSubmit, type ToastFn } from '../lib/format'
import { Btn, Card, Row, Select, Switch } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { DEDUPED_MIND_SETTING_KEYS } from '../lib/navData'

export { DEDUPED_MIND_SETTING_KEYS }

export function MindInput({ value, label, number, min, max, step, unit, onCommit, disabled, invalid }: {
  value: MindParamValue | undefined
  label?: string
  number?: boolean
  min?: number
  max?: number
  step?: number
  unit?: string
  onCommit: (val: string | number | null) => void
  disabled?: boolean
  invalid?: boolean
}) {
  const [v, setV] = useState<string | number>(typeof value === 'string' || typeof value === 'number' ? value : '')
  useEffect(() => { setV(typeof value === 'string' || typeof value === 'number' ? value : '') }, [value])
  const commit = () => {
    if (String(v) === String(value ?? '')) return
    if (number) {
      const n = v === '' ? null : Number(v)
      if (n !== null && !Number.isFinite(n)) return
      onCommit(n)
    } else {
      onCommit(String(v))
    }
  }
  return (
    <span className={cx('ab-flex ab-gap-1', number && 'ab-number-ctl')}>
      <input
        className={cx('ab-input', number ? 'ab-input-xs' : 'ab-input-md', invalid && 'bad')}
        type={number ? 'number' : 'text'}
        aria-label={label}
        aria-invalid={invalid ? 'true' : 'false'}
        disabled={disabled}
        value={v}
        min={min}
        max={max}
        step={step}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => { if (isEnterSubmit(e)) (e.target as HTMLInputElement).blur() }}
      />
      {unit ? <span className="ab-muted">{unit}</span> : null}
    </span>
  )
}

export function MindSettings({ toast, jump, go }: { toast: ToastFn; jump?: JumpTarget | null; go?: GoFn }) {
  const [d, setD] = useState<ApiResponse<MindSettingsResponse> | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const [group, setGroup] = useState('')
  const [search, setSearch] = useState('')
  const [exact, setExact] = useState('')
  const [pending, setPending] = useState('')
  const saving = useRef(false)
  const [loadErr, setLoadErr] = useState('')
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({})

  const load = () => get<MindSettingsResponse>('/mind/settings').then((r) => {
    if (r && r.ok !== false) { setD(r); setLoadErr('') } else setLoadErr(r?.message || '读不到心智参数')
  }).catch((e: unknown) => setLoadErr('连不上插件：' + errMsg(e)))

  useEffect(() => { void load() }, [])
  useEffect(() => {
    if (jump?.section === 'mind-local-model') {
      setGroup('local')
      setSearch('')
      setExact('')
    } else if (jump?.setting) {
      setSearch(jump.setting.label)
      setExact(jump.setting.key)
      if (jump.setting.advanced) setAdvanced(true)
    }
  }, [jump])

  if (loadErr) return <ErrorBlock title="读不到心智参数" message={loadErr} hint="心智核心会在插件启动后几秒内就绪。" onRetry={load} />
  if (!d) return <Skeleton kind="card" label="正在读心智参数" />
  if (!d.ok) {
    return (
      <Empty
        icon="🧠"
        title="心智核心没起来"
        text={d.message || '心智参数读不到，去「模块管理」看看心智核心在不在跑。'}
        action="去模块管理"
        onAction={() => go?.('extensions')}
      />
    )
  }
  if (!(d.groups || []).length) return <Empty icon="🎚️" title="没有可调参数" text="这个版本的心智核心没有暴露参数表。" secondary="重新读取" onSecondary={load} />

  const update = async (key: string, body: unknown, reset = false) => {
    if (saving.current) return
    saving.current = true
    setPending(key)
    try {
      const r = await post<MindSettingsResponse>(reset ? '/mind/settings/reset' : '/mind/settings/save', body)
      if (!r.ok) {
        setFieldErr((old) => ({ ...old, [key]: String(r.message || '保存失败').slice(0, 160) }))
        toast(r.message || '保存失败', 'err')
        return
      }
      setFieldErr((old) => { if (!old[key]) return old; const next = { ...old }; delete next[key]; return next })
      setD((old) => (old ? { ...old, values: r.values ?? old.values, saved: r.saved ?? old.saved } : old))
      toast(reset ? '已恢复默认' : '已保存', 'ok')
    } finally { saving.current = false; setPending('') }
  }

  const check = (p: MindParamSpec, x: unknown) => {
    if (typeof x !== 'number' || !Number.isFinite(x)) return ''
    if (p.min !== undefined && x < p.min) return `不能小于 ${p.min}${p.unit ? ' ' + p.unit : ''}`
    if (p.max !== undefined && x > p.max) return `不能大于 ${p.max}${p.unit ? ' ' + p.unit : ''}`
    return ''
  }
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? '不填' : typeof v === 'boolean' ? (v ? '开' : '关') : String(v))
  const values = d.values || {}
  const ctl = (p: MindParamSpec) => {
    const v = values[p.key]
    const save = (x: unknown) => {
      const bad = check(p, x)
      if (bad) { setFieldErr((old) => ({ ...old, [p.key]: bad })); toast(bad, 'err'); return }
      setFieldErr((old) => { if (!old[p.key]) return old; const next = { ...old }; delete next[p.key]; return next })
      return update(p.key, { patch: { [p.key]: x } })
    }
    if (typeof p.def === 'boolean') return <Switch on={!!v} label={p.label} disabled={Boolean(pending)} onChange={save} />
    if (p.options) return <Select value={typeof v === 'string' ? v : ''} options={p.options} ariaLabel={p.label} disabled={Boolean(pending)} onChange={save} />
    const number = typeof p.def === 'number' || p.min !== undefined
    return <MindInput value={v} label={p.label} disabled={Boolean(pending)} number={number} min={p.min} max={p.max} step={p.step} unit={p.unit} invalid={Boolean(fieldErr[p.key])} onCommit={save} />
  }

  const paramsAll = (d.params || []).filter((p) => !DEDUPED_MIND_SETTING_KEYS.has(p.key))
  const hasAdvanced = paramsAll.some((p) => p.advanced)
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const groups = (d.groups || []).filter((g: MindParamGroup) => paramsAll.some((p) => p.group === g.id && (advanced || !p.advanced)))
  const current = groups.find((g) => g.id === group) || groups[0]
  const panels = (words.length ? groups : [current].filter((g): g is MindParamGroup => Boolean(g))).flatMap((g) => {
    const params = paramsAll.filter((p) => p.group === g.id && (advanced || !p.advanced) && (exact ? p.key === exact : words.every((word) => [g.label, p.label, p.hint, p.key].join(' ').toLowerCase().includes(word))))
    return params.length ? [
      <Card key={g.id} title={g.label}>
        {params.map((p) => (
          <Row
            key={p.key}
            label={p.label}
            hint={p.hint}
            className="ab-param-row"
            error={fieldErr[p.key]}
            details={(
              <details className="ab-param-details">
                <summary>默认值与依据</summary>
                <p>{'默认：' + show(p.def) + (p.unit && typeof p.def === 'number' ? ' ' + p.unit : '')}</p>
                <p>{'依据：' + p.source}</p>
                {p.ownerOnly ? <p>只有你能改。</p> : null}
              </details>
            )}
          >
            {ctl(p)}
            {Object.hasOwn(d.saved || {}, p.key) ? <Btn small={true} kind="ghost" disabled={Boolean(pending)} onClick={() => update(p.key, { key: p.key }, true)}>恢复默认</Btn> : null}
          </Row>
        ))}
      </Card>,
    ] : []
  })

  return (
    <div className="ab-grid">
      <Card className="ab-settings-tools">
        <div className="ab-settings-toolbar">
          <input className="ab-input" type="search" value={search} placeholder="搜索设置，例如跨会话、情绪、预算" aria-label="搜索设置" onChange={(e) => { setSearch(e.target.value); setExact('') }} />
          {hasAdvanced ? (
            <div className="ab-switch-row">
              <span>显示高级</span>
              <Switch label="显示高级" on={advanced} onChange={(v) => { setAdvanced(v); setExact('') }} />
            </div>
          ) : null}
        </div>
        <nav className="ab-settings-nav" aria-label="设置分类">
          {groups.map((g) => (
            <button key={g.id} type="button" aria-current={!words.length && current?.id === g.id ? 'true' : undefined} onClick={() => { setSearch(''); setExact(''); setGroup(g.id) }}>
              {g.label}
            </button>
          ))}
        </nav>
      </Card>
      <div className="ab-grid ab-settings-body">
        {!words.length && current?.id === 'local' ? (
          <div className="ab-note ab-flex ab-between ab-wrap">
            <span>本地小模型的一键下载安装、状态查看与测试已收口到「安全与本地运行 → 本地小模型」，这里仅保留路径与闲置参数。</span>
            {go ? <Btn small={true} kind="ghost" onClick={() => go('runtime', { subTab: 'localModel' })}>前往本地小模型 →</Btn> : null}
          </div>
        ) : null}
        {panels.length ? panels : (
          <Card>
            <Empty
              icon="🔍"
              title="没有找到匹配的设置"
              text={search.trim() ? `没有哪个参数的名称、说明或键名里带「${search.trim()}」。` : '这个分类下暂时没有可调项。'}
              action={search.trim() ? '清空搜索' : undefined}
              onAction={search.trim() ? () => { setSearch(''); setExact(''); setAdvanced(true) } : undefined}
            />
          </Card>
        )}
      </div>
    </div>
  )
}
