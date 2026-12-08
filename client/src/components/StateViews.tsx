import React, { useState } from 'react'
import { clipboard } from '../lib/api'
import { Btn, Card } from './Primitives'

export function Empty({ icon, title, text, action, onAction, secondary, onSecondary }: {
  icon?: string
  title?: string
  text?: string
  action?: string
  onAction?: () => void
  secondary?: string
  onSecondary?: () => void
}) {
  const heading = title || text || ''
  const detail = title ? text : ''
  return (
    <div className="ab-empty" role="status">
      <div className="big" aria-hidden="true">{icon || '🐋'}</div>
      <b className="ab-empty-title">{heading}</b>
      {detail ? <p className="ab-empty-desc">{detail}</p> : null}
      {(action || secondary) ? (
        <div className="ab-empty-actions">
          {action ? <Btn kind="primary" small={true} onClick={onAction}>{action}</Btn> : null}
          {secondary ? <Btn kind="ghost" small={true} onClick={onSecondary}>{secondary}</Btn> : null}
        </div>
      ) : null}
    </div>
  )
}

export function Skeleton({ kind = 'row', rows = 3, label = '正在载入' }: {
  kind?: 'row' | 'card' | 'avatar'
  rows?: number
  label?: string
}) {
  if (kind === 'card') {
    return (
      <div className="ab-skel-card" role="status" aria-busy="true" aria-live="polite">
        <span className="ab-sr">{label}</span>
        <div className="ab-skel ab-skel-title" />
        <div className="ab-skel ab-skel-line" />
        <div className="ab-skel ab-skel-line short" />
      </div>
    )
  }
  if (kind === 'avatar') {
    return (
      <div className="ab-skel ab-skel-avatar" role="status" aria-busy="true">
        <span className="ab-sr">{label}</span>
      </div>
    )
  }
  return (
    <div className="ab-skel-rows" role="status" aria-busy="true" aria-live="polite">
      <span className="ab-sr">{label}</span>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="ab-skel ab-skel-line" />)}
    </div>
  )
}

export function ErrorBlock({ title = '这一块没读出来', message = '', hint = '', onRetry, detail = '' }: {
  title?: string
  message?: string
  hint?: string
  onRetry?: () => void
  detail?: string
}) {
  const [copied, setCopied] = useState(false)
  const copyDiag = async () => {
    try {
      await clipboard([title, message, detail].filter(Boolean).join('\n'))
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className="ab-errorblock" role="alert">
      <b>{title}</b>
      {message ? <p>{message}</p> : null}
      {hint ? <small>{hint}</small> : null}
      <div className="ab-errorblock-actions">
        {onRetry ? <Btn kind="primary" small={true} onClick={onRetry}>重试</Btn> : null}
        {(message || detail) ? <Btn kind="ghost" small={true} onClick={copyDiag}>{copied ? '已复制' : '复制诊断'}</Btn> : null}
      </div>
    </div>
  )
}

export class ErrorBoundary extends React.Component<{
  title?: string
  hint?: string
  onHome?: () => void
  onRetry?: () => void
  children?: React.ReactNode
}, { error: unknown }> {
  constructor(p: {
    title?: string
    hint?: string
    onHome?: () => void
    onRetry?: () => void
    children?: React.ReactNode
  }) {
    super(p)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error: unknown) {
    return { error }
  }
  componentDidCatch() {
    try { localStorage.setItem('aurabot.tab', 'overview') } catch {}
  }
  render() {
    if (!this.state.error) return this.props.children
    const err = this.state.error as { message?: string } | null
    const msg = String((err && err.message) || err || '未知错误')
    return (
      <Card title={this.props.title || '这一块出错了'}>
        <div className="ab-note err">{msg}</div>
        <div className="ab-small ab-muted ab-tab-hint">{this.props.hint || '别的页面不受影响。把这段报错截图发给作者就行。'}</div>
        <div className="ab-flex">
          {this.props.onHome ? <Btn small={true} kind="primary" onClick={() => { this.setState({ error: null }); this.props.onHome?.() }}>回到概览</Btn> : null}
          <Btn small={true} kind={this.props.onHome ? 'ghost' : 'primary'} onClick={() => { this.setState({ error: null }); this.props.onRetry?.() }}>再试一次</Btn>
        </div>
      </Card>
    )
  }
}

export class TabBoundary extends ErrorBoundary {}

export function MissingPrimitivesPage({ error }: { error?: unknown }) {
  const err = error as { message?: string } | null
  return (
    <div className="ab-missing-page">
      <h1>AuraBot 界面需要 DSH UI primitives</h1>
      <p>当前 DSH 没有提供 <code>client-ui-primitives</code>，所以面板不能加载。</p>
      <p>请把 DeepSeek Harness 升级到 <b>0.2.2-rc.3 或更新版本</b>，然后重启 DSH。</p>
      <p className="ab-missing-page-err">{String(err?.message || err || '')}</p>
    </div>
  )
}

export function ModOff({ name, go }: { name: string; go?: (tab: string) => void }) {
  return (
    <Card title={name}>
      <Empty
        icon="🧩"
        title={'「' + name + '」模块关着'}
        text={'这一页的内容由「' + name + '」模块提供；打开它以后设置会出现在这里，聊天里对应的能力也一起恢复。'}
        action={go ? '去模块管理' : undefined}
        onAction={go ? () => go('modules') : undefined}
      />
    </Card>
  )
}
