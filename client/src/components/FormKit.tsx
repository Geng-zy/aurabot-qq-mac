import React, { useState } from 'react'
import { post } from '../lib/api'
import { cx, getPath, pct, setPath, type ToastFn } from '../lib/format'
import { Btn, Choices, ListArea, Range, Select, Switch, type SelectOption } from './Primitives'

export function notify(toast: ToastFn, result: any, fallback = '好了'): boolean {
  const ok = Boolean(result && result.ok)
  toast((result && result.message) || (ok ? fallback : '没成功'), ok ? 'ok' : 'err')
  return ok
}

export function secretPlaceholder(saved: unknown, { savedText = '已保存（不改就留空）', fallback = '没有就留空' } = {}): string {
  return saved ? savedText : fallback
}

export function useField(draft: any, setDraft: (next: any) => void) {
  return {
    sw: (path: string, extra?: Record<string, any>) => (
      <Switch on={!!getPath(draft, path)} onChange={(v) => setDraft(setPath(draft, path, v))} {...(extra || {})} />
    ),
    text: (path: string, props?: { size?: string; placeholder?: string; type?: string }) => (
      <input
        className={cx('ab-input', props && props.size)}
        value={getPath(draft, path) ?? ''}
        placeholder={props && props.placeholder}
        type={(props && props.type) || 'text'}
        onChange={(e) => setDraft(setPath(draft, path, e.target.value))}
      />
    ),
    secret: (path: string, props: { size?: string; savedText?: string; fallback?: string } = {}) => (
      <input
        className={cx('ab-input', props.size)}
        type="password"
        value={getPath(draft, path) ?? ''}
        placeholder={secretPlaceholder(getPath(draft, path + 'Set'), props)}
        onChange={(e) => setDraft(setPath(draft, path, e.target.value))}
      />
    ),
    area: (path: string, props?: { size?: string; rows?: number; placeholder?: string }) => (
      <textarea
        className={cx('ab-input ab-textarea-mono', props && props.size)}
        rows={(props && props.rows) || 3}
        spellCheck={false}
        value={getPath(draft, path) ?? ''}
        placeholder={props && props.placeholder}
        onChange={(e) => setDraft(setPath(draft, path, e.target.value))}
      />
    ),
    num: (path: string, props?: { min?: number; max?: number; step?: number }) => (
      <input
        className="ab-input sm"
        type="number"
        min={props && props.min}
        max={props && props.max}
        step={(props && props.step) || 1}
        value={getPath(draft, path) ?? ''}
        onChange={(e) => setDraft(setPath(draft, path, e.target.value === '' ? '' : Number(e.target.value)))}
      />
    ),
    percent: (path: string) => (
      <Range min={0} max={100} value={pct(getPath(draft, path))} onChange={(v) => setDraft(setPath(draft, path, v / 100))} fmt={(v) => v + '%'} />
    ),
    range: (path: string, min: number, max: number, step: number, fmt?: (v: any) => React.ReactNode) => {
      const slider = <Range min={min} max={max} step={step} value={getPath(draft, path)} onChange={(v) => setDraft(setPath(draft, path, v))} fmt={fmt} />
      if (max <= 1) return slider
      return (
        <div className="ab-flex">
          {slider}
          <input
            className="ab-input sm"
            type="number"
            step={step}
            value={getPath(draft, path) ?? ''}
            onChange={(e) => setDraft(setPath(draft, path, e.target.value === '' ? '' : Number(e.target.value)))}
          />
        </div>
      )
    },
    list: (path: string, props?: { placeholder?: string; numbers?: boolean }) => (
      <ListArea value={getPath(draft, path) || []} placeholder={props && props.placeholder} numbers={props && props.numbers} onChange={(v) => setDraft(setPath(draft, path, v))} />
    ),
    select: (path: string, options: SelectOption[], props?: { width?: number; placeholder?: string }) => (
      <Select value={getPath(draft, path) ?? ''} options={options} onChange={(v) => setDraft(setPath(draft, path, v))} {...(props || {})} />
    ),
    choices: (path: string, options: Array<{ value: any; label: string; desc?: string; icon?: React.ReactNode }>) => (
      <Choices value={getPath(draft, path)} options={options} onChange={(v) => setDraft(setPath(draft, path, v))} />
    ),
  }
}

export function ModelPicker({ kind, baseUrl, apiKey, keyFrom, value, onPick, toast }: {
  kind: string
  baseUrl?: string
  apiKey?: string
  keyFrom?: string
  value?: string
  onPick: (m: string) => void
  toast: ToastFn
}) {
  const [res, setRes] = useState<{ models: string[]; others: string[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [all, setAll] = useState(false)
  const [q, setQ] = useState('')
  const load = async () => {
    setBusy(true)
    try {
      const r = await post('/provider-models', { kind, baseUrl: baseUrl || '', apiKey: apiKey || '', keyFrom })
      if (!r || r.ok === false) { toast((r && r.message) || '没拿到模型列表', 'err'); setRes(null); return }
      setRes(r)
      setAll(!r.models.length)
      if (!r.models.length && !r.others.length) toast('服务没有列出任何模型，只能自己填', 'err')
    } finally { setBusy(false) }
  }
  const list = res ? (all ? [...res.models, ...res.others] : res.models).filter((m) => !q || m.toLowerCase().includes(q.toLowerCase())) : []
  return (
    <div className="ab-model-box">
      <div className="ab-flex ab-model-bar">
        <Btn small={true} disabled={busy} onClick={load}>{busy ? '获取中…' : res ? '重新获取' : '获取可用模型'}</Btn>
        {res ? (
          <input
            className="ab-input ab-model-filter"
            placeholder={'在 ' + (all ? res.models.length + res.others.length : res.models.length) + ' 个模型里找'}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        ) : null}
        {res && res.others.length && res.models.length ? (
          <Btn small={true} kind="ghost" onClick={() => setAll(!all)}>{all ? '只看像是能用的' : '显示全部（另外 ' + res.others.length + ' 个）'}</Btn>
        ) : null}
        {res ? <Btn small={true} kind="ghost" onClick={() => setRes(null)}>收起</Btn> : null}
      </div>
      {res ? (
        <div className="ab-model-list" role="listbox" aria-label="可用模型列表">
          {list.length ? list.slice(0, 200).map((m) => (
            <button
              key={m}
              type="button"
              role="option"
              aria-selected={m === value}
              onClick={() => { onPick(m); toast('选了 ' + m, 'ok') }}
              className={cx('ab-model-opt', m === value && 'on')}
            >
              {m === value ? '✓ ' + m : m}
            </button>
          )) : <div className="ab-muted ab-small ab-model-empty">没有对得上的</div>}
        </div>
      ) : null}
    </div>
  )
}
