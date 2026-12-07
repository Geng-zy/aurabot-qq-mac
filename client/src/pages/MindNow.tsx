import React, { useEffect, useState } from 'react'
import { errMsg, type ApiResponse, type MindEmotionEntry, type MindNowResponse } from '../types'
import { get, post } from '../lib/api'
import { AB_CONFIRM } from '../lib/confirmBus'
import { isEnterSubmit, timeAgo, type ToastFn } from '../lib/format'
import { navIcon } from '../lib/navData'
import { Btn, Card, Meter } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify } from '../components/FormKit'

export function MindNow({ toast }: { toast: ToastFn }) {
  const [d, setD] = useState<ApiResponse<MindNowResponse> | null>(null)
  const [food, setFood] = useState('')
  const [err, setErr] = useState('')
  const load = async (signal?: AbortSignal) => {
    try {
      const r = await get<MindNowResponse>('/mind/now', { signal })
      if (signal?.aborted || r?.aborted) return
      if (r && r.ok !== false) { setD(r); setErr('') } else { setD(r || null); setErr(r?.message || '读不到她的状态') }
    } catch (e: unknown) {
      if (!signal?.aborted) setErr('连不上插件：' + errMsg(e))
    }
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
    const t = setInterval(() => { void tick() }, 30000)
    return () => { alive = false; clearInterval(t); controller?.abort() }
  }, [])
  if (err) return <div className="ab-grid"><ErrorBlock title="读不到她的状态" message={err} hint="心智核心会在插件启动后几秒内就绪。" onRetry={() => { void load() }} /></div>
  if (!d) return <div className="ab-grid"><Skeleton kind="card" label="正在读她的状态" /><Skeleton kind="row" rows={3} label="正在读她的状态" /></div>
  if (!d.ok) {
    return (
      <div className="ab-grid">
        <Empty
          icon="🧠"
          title="心智核心没起来"
          text={d.message || '她的身体与心情读不到；去「模块管理」看看心智核心在不在跑。'}
          action="重新读取"
          onAction={() => { void load() }}
        />
      </div>
    )
  }
  const b = d.body || {}
  const mood = d.mood || {}
  const act = async (path: string, body?: unknown) => {
    const r = await post(path, body || {})
    notify(toast, r)
    void load()
    return r
  }
  const feed = async () => {
    if (!food.trim()) return toast('填一个吃的')
    const r = await act('/mind/feed', { food: food.trim() })
    if (r.ok) setFood('')
  }
  const deg = (i: number) => (i >= 0.75 ? '很' : i >= 0.45 ? '有些' : '一点')
  const emotions = (d.emotions || []).filter((e: MindEmotionEntry) => (e.intensity ?? 0) >= 0.05)
  const bodyState = b.asleep ? '睡着了' : b.groggy ? '刚睡醒' : '醒着'
  const details: Array<[string, number]> = [
    ['愉快度', Math.round((mood.v ?? 0) * 100)],
    ['活跃度', Math.round((mood.a ?? 0) * 100)],
  ]
  return (
    <div className="ab-now">
      <div className="ab-now-lead">
        <section className="ab-now-mood">
          <div className="ab-now-heading">{navIcon(b.asleep ? 'moon' : 'pulse')}<h1>她现在</h1></div>
          <p className="ab-now-date">{d.now}{b.shift ? ' · 时差 ' + b.shift + ' 小时' : ''}</p>
          <p className="ab-now-label">当前心情<strong>{mood.label}</strong></p>
          <dl aria-label="心情指标，范围为负 100 到正 100">
            {details.map(([label, value]) => (
              <div key={label}><dt>{label}</dt><dd>{value > 0 ? '+' + value : value}</dd></div>
            ))}
          </dl>
        </section>
        <section className="ab-card ab-body-state">
          <div className="ab-section-heading">
            <h2>身体状态</h2>
            <span>{bodyState}{b.asleep && b.sleepAt ? ' · ' + timeAgo(b.sleepAt) : ''}</span>
          </div>
          <Meter compact={true} icon="bolt" label="精力" value={b.energy} warn={(b.energy ?? 1) < 0.25} />
          <Meter compact={true} icon="moon" label="困意" value={b.sleepiness} warn={(b.sleepiness ?? 0) >= 0.6} />
          {d.hunger
            ? <Meter compact={true} icon="meal" label="饥饿" value={b.hunger} warn={(b.hunger ?? 0) >= 0.6} />
            : <p className="ab-small ab-muted">「会饿」已关闭</p>}
          <div className="ab-body-foot">
            {b.lastSleep ? <span>{`上一觉 ${b.lastSleep.hours ?? 0} 小时 · 睡眠质量 ${Math.round((b.lastSleep.quality ?? 0) * 100)}%` + (b.lastSleep.wokenBy ? ' · 被叫醒' : '')}</span> : null}
            {b.asleep
              ? <Btn small={true} onClick={() => act('/mind/wake')}>叫醒她</Btn>
              : <Btn small={true} onClick={async () => { if (await AB_CONFIRM.ask('让她现在去睡？', { confirmLabel: '让她睡' })) await act('/mind/sleepnow') }}>让她睡吧</Btn>}
          </div>
        </section>
      </div>
      <div className="ab-now-detail">
        <Card fold="mind-feelings" title={'此刻的感受（' + emotions.length + ' 项）'} className="ab-feelings" collapseAtEnd={emotions.length > 5}>
          {emotions.length ? (
            <ul className="ab-feeling-list">
              {emotions.map((e: MindEmotionEntry, i: number) => (
                <li key={i}>
                  <span className="ab-feeling-mark">{navIcon('pulse')}</span>
                  <div>
                    <b>{deg(e.intensity ?? 0) + e.name}</b>
                    <div className="ab-muted ab-small">
                      {'起于 ' + timeAgo(e.at) + (e.targetName ? ' · 对' + e.targetName : '') + (e.source === 'thought' ? ' · 源自念头' : e.source === 'deep' ? ' · 源自深想' : e.source === 'recall' ? ' · 回忆唤起' : '') + (e.hidden ? ' · 没表现出来' : '')}
                    </div>
                    {e.why && !(e.source === 'thought' && e.why === '想着想着') ? <p>{e.why}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : <div className="ab-quiet">{navIcon('pulse')}<span>此刻没有明显的情绪</span></div>}
        </Card>
        <Card title="投喂" desc="虚拟投喂，不涉及任何付款。" className="ab-feed">
          <div className="ab-feed-form">
            <input
              className="ab-input"
              aria-label="想投喂的食物"
              placeholder="例如 奶茶"
              value={food}
              onChange={(e) => setFood(e.target.value)}
              onKeyDown={(e) => { if (isEnterSubmit(e)) void feed() }}
            />
            <Btn kind="primary" onClick={feed} disabled={!food.trim()}>投喂</Btn>
          </div>
          {b.lastMeal ? (
            <p className="ab-small ab-muted">
              {'上次吃东西 · '}{timeAgo(b.lastMeal.at)}
              {b.lastMeal.by === 'self' || !b.lastMeal.by ? '，自己吃的' : '，' + (b.lastMeal.by === 'qq:' + (d.ownerQQ || '') ? '你' : b.lastMeal.by.replace(/^qq:/, '')) + '喂的'}
              {b.lastMeal.food ? '：' + b.lastMeal.food : ''}
            </p>
          ) : null}
          <details className="ab-feed-help">
            <summary>怎么投喂</summary>
            <ul>
              <li>在 QQ 里直接说「这块蛋糕给你」，也可以配一张食物图。</li>
              <li>在 QQ 发送 <code>/投喂 食物名</code> 或 <code>/喂 食物名</code>。</li>
              <li>在这里填食物，点「投喂」。</li>
            </ul>
            <p>{d.feedOnlyByOwner ? '「只靠管理员投喂」已开启。她饿了会来找你。' : '她饿了也会自己找吃的。'}</p>
          </details>
        </Card>
      </div>
      {(d.history || []).length ? (
        <Card fold="mood-history" title="最近的情绪变化" className="ab-emotion-history">
          <ol>
            {(d.history || []).slice(0, 15).map((x: MindEmotionEntry, i: number) => (
              <li key={i}>
                <span>{timeAgo(x.at)}</span>
                <b>{deg(x.i ?? x.intensity ?? 0) + x.name}</b>
                {x.why ? <small>{x.why}</small> : null}
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
    </div>
  )
}
