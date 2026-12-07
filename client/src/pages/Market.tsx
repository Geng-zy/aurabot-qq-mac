import React, { useEffect, useState } from 'react'
import { notify } from '../components/FormKit'
import { Btn, Card } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { MODULE_REPOS, PROJECT_REPO, errMsg, get, post } from '../lib/api'
import { copy, cx, type ToastFn } from '../lib/format'
import type { ApiResult, GoFn, MarketCatalogResponse, MarketModuleEntry, MarketProgressItem, PanelState } from '../types'

const CAP_LABEL: Record<string, string> = {
  network: '联网',
  filesystem: '读写本机文件',
  process: '启动其他程序',
  'dynamic-code': '动态执行代码',
  'plugin-config': '读写插件配置（含账号 Cookie）',
  'plugin-internals': '使用插件内部接口',
}

const CATEGORY_LABEL: Record<string, string> = {
  platform: '逛平台',
  social: '聊天互动',
  creative: '创作',
  desktop: '桌面',
  manage: '管理',
  tool: '工具',
}

const capText = (m: MarketModuleEntry): string[] => (m.capabilities || []).map((c: string) => CAP_LABEL[c] || c)

const TUTORIAL_URL = PROJECT_REPO + '/blob/main/docs/MODULE-TUTORIAL.md'

function ModuleTutorial({ toast }: { toast: ToastFn }) {
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const open = (e: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (!e.currentTarget.open || text) return
    get<{ text?: string }>('/modules/tutorial').then((r) => (r.ok ? setText(r.text || '') : setErr(r.message || '')))
  }
  return (
    <details className="ab-card" onToggle={open}>
      <summary className="ab-details-summary">想自己写一个模块？</summary>
      <p className="ab-desc ab-mt-2">从零写一个模块，或者改现有模块。不会写代码也行：复制教程给 DSH，告诉它你想要什么。</p>
      <div className="ab-flex ab-mb-3">
        <Btn small={true} kind="primary" disabled={!text} onClick={() => copy(text, toast, '写模块教程复制好了')}>复制教程</Btn>
        <a className="ab-small" href={TUTORIAL_URL} target="_blank" rel="noreferrer">在 GitHub 上看</a>
      </div>
      {err ? <div className="ab-note warn">{err}</div> : null}
      {text ? (
        <pre className="ab-pre-scroll">
          {text}
        </pre>
      ) : (err ? null : <div className="ab-small ab-muted">加载中…</div>)}
    </details>
  )
}

export function Market({ st, toast, reload, go }: {
  st: PanelState
  toast: ToastFn
  reload: () => void
  go: GoFn
}) {
  const [data, setData] = useState<(MarketCatalogResponse & { ok?: boolean; message?: string }) | null>(null)
  const [busy, setBusy] = useState('')
  const [prog, setProg] = useState<MarketProgressItem | null>(null)
  const [q, setQ] = useState('')
  const [show, setShow] = useState<'all' | 'installed' | 'update'>('all')
  const [cat, setCat] = useState('')
  const [loadErr, setLoadErr] = useState('')
  const load = (force?: boolean) => get<MarketCatalogResponse>('/modules/community' + (force ? '?force=1' : '')).then((r) => {
    if (r && r.ok !== false) { setData(r); setLoadErr('') }
    else { setData(r || null); setLoadErr(r?.message || '读不到模块库') }
  }).catch((e: unknown) => setLoadErr('连不上插件：' + errMsg(e)))
  useEffect(() => { void load() }, [])
  // 一直查进度：恢复备份、老用户迁移时模块在后台装，不是从这个页面点的
  useEffect(() => {
    let alive = true
    let was = false
    let inFlight = false
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const tick = async () => {
      if (!alive || inFlight) return
      inFlight = true
      try {
        const r = await get<{ progress?: MarketProgressItem | null }>('/modules/community/progress', { signal: controller?.signal })
        if (!alive || !r || r.aborted) return
        const now = r.progress || null
        setProg(now)
        if (was && !now) void load()
        was = Boolean(now)
      } finally {
        inFlight = false
      }
    }
    const t = setInterval(() => { void tick() }, busy ? 300 : 1000)
    void tick()
    return () => { alive = false; clearInterval(t); controller?.abort() }
  }, [busy])
  const percent = prog && prog.total ? Math.min(100, Math.round(prog.received / prog.total * 100)) : 0
  const stageText = (cur: MarketProgressItem) => {
    if (cur.stage === 'index') return '读取模块列表…'
    if (cur.stage === 'install') return '解压安装…'
    if (cur.stage === 'start') return '启动模块…'
    return '下载中 ' + (cur.total ? percent + '%' : Math.round(cur.received / 1024) + ' KB')
  }
  const progText = (word: string) => (prog ? stageText(prog) : word + '中…')
  const STAGE_BAR: Record<string, number> = { index: 10, install: 90, start: 95 }
  const progBar = prog ? (
    <div className="ab-card ab-mb-3">
      <div className="ab-flex ab-between">
        <b>{'正在安装「' + (prog.name || prog.id) + '」'}</b>
        <span className="ab-muted ab-small">{stageText(prog)}</span>
      </div>
      <div className="ab-market-bar">
        <i style={{ width: (STAGE_BAR[prog.stage || ''] || Math.max(12, 10 + percent * 0.8)) + '%' }} />
      </div>
    </div>
  ) : null
  const done = async (r: ApiResult) => {
    notify(toast, r)
    await load()
    reload()
  }
  const [pending, setPending] = useState<{ kind: 'install' | 'update' | 'uninstall'; m: MarketModuleEntry; why?: string } | null>(null)
  const askInstall = (m: MarketModuleEntry) => {
    const caps = capText(m).join('、') || '无'
    setPending({
      kind: m.installed ? 'update' : 'install',
      m,
      why: '来源：' + (MODULE_REPOS[m.registry] || m.registry) + ' · 版本：' + (m.version || '') + ' · 作者：' + (m.author || '') + ' · 能力：' + caps
        + (m.replacesBuiltin ? ' · 会替换同名内置模块' : '') + '。能力声明不是沙箱：模块和插件在同一进程里运行。',
    })
  }
  const doInstall = async () => {
    const m = pending?.m
    setPending(null)
    if (!m) return
    setBusy(m.id)
    try {
      await done(await post('/modules/community/install', { id: m.id, registry: m.registry, version: m.version, confirmReplace: Boolean(m.replacesBuiltin) }))
    } finally {
      setBusy('')
    }
  }
  const askRemove = (m: MarketModuleEntry) => setPending({ kind: 'uninstall', m })
  const doRemove = async (purge: boolean) => {
    const m = pending?.m
    setPending(null)
    if (!m) return
    setBusy(m.id)
    try {
      await done(await post('/modules/community/remove', { id: m.id, purge: Boolean(purge) }))
    } finally {
      setBusy('')
    }
  }
  const list = (data && data.list) || []
  const counts = {
    all: list.length,
    installed: list.filter((m) => m.installed).length,
    update: list.filter((m) => m.update).length,
  }
  const word = q.trim().toLowerCase()
  const cats = [...new Set(list.map((m) => m.category).filter((c): c is string => Boolean(c)))]
  const shown = list.filter((m) => (
    (!cat || m.category === cat)
    && (show === 'all' || (show === 'installed' && m.installed) || (show === 'update' && m.update))
    && (!word || (m.name + ' ' + m.id + ' ' + (m.description || '') + ' ' + (m.tags || []).join(' ')).toLowerCase().includes(word))
  ))
  const openSettings = (m: MarketModuleEntry) => {
    const running = (st.modules || []).find((x) => x.id === m.id)
    return running && running.tab ? () => go(running.tab!) : null
  }
  const chip = (id: 'all' | 'installed' | 'update', label: string) => (
    <button key={id} type="button" className={cx('ab-chip', show === id && 'on')} onClick={() => setShow(id)}>
      {label}
      <span className="n">{counts[id]}</span>
    </button>
  )
  const card = (m: MarketModuleEntry) => {
    const settings = m.installed ? openSettings(m) : null
    const otherSource = m.installedRegistry && m.installedRegistry !== m.registry
    const originNote = otherSource
      ? `当前安装来自 ${MODULE_REPOS[m.installedRegistry || ''] || m.installedRegistry}。` + (m.switchSource ? `更新将切换到 ${MODULE_REPOS[m.registry] || m.registry}。` : '')
      : ''
    const note = [m.delisted ? '已从市场下架' : '', m.foreign ? '有同名的自己写的文件夹，不会覆盖' : '', originNote, m.blocked].filter(Boolean).join(' · ')
    return (
      <div key={m.id} className="ab-card ab-market-card">
        <h3>
          {m.name}
          {MODULE_REPOS[m.registry] ? (
            <span className="ab-badge" title={MODULE_REPOS[m.registry]}>{m.registry === 'mac' ? 'macOS 模块库' : '上游参考'}</span>
          ) : null}
          {m.update ? <span className="ab-badge">可更新</span> : null}
        </h3>
        <div className="ab-small ab-muted">
          {'v' + (m.installed || m.version || '') + (m.update ? ' → v' + (m.version || '') : '') + (CATEGORY_LABEL[m.category || ''] ? ' · ' + CATEGORY_LABEL[m.category || ''] : '') + (m.author ? ' · ' + m.author : '') + (m.license ? ' · ' + m.license : '')}
        </div>
        <p className="ab-desc ab-my-2">{m.description}</p>
        {capText(m).length ? <div className="ab-small ab-muted ab-mb-3">{'会用到：' + capText(m).join('、')}</div> : null}
        {note ? <div className="ab-note warn ab-mb-3">{note}</div> : null}
        <div className="ab-flex ab-market-foot">
          {!m.installed && !m.foreign && !m.delisted ? (
            <Btn small={true} kind="primary" disabled={Boolean(busy || m.blocked)} onClick={() => askInstall(m)}>
              {busy === m.id ? progText('安装') : '安装'}
            </Btn>
          ) : null}
          {m.update ? (
            <Btn small={true} kind="primary" disabled={Boolean(busy || m.blocked)} onClick={() => askInstall(m)}>
              {busy === m.id ? progText('更新') : '更新'}
            </Btn>
          ) : null}
          {settings ? <Btn small={true} onClick={settings}>去设置</Btn> : null}
          {m.installed ? <Btn small={true} kind="ghost" disabled={Boolean(busy)} onClick={() => askRemove(m)}>卸载</Btn> : null}
        </div>
      </div>
    )
  }
  if (loadErr) {
    return (
      <div className="ab-grid">
        <ErrorBlock title="读不到模块库" message={loadErr} hint="模块库来自 GitHub；没网络时不影响已经装好的模块。" onRetry={() => load(true)} />
      </div>
    )
  }
  return (
    <div className="ab-grid">
      {pending ? (
        <Card title={pending.kind === 'uninstall' ? '卸载「' + pending.m.name + '」' : (pending.kind === 'update' ? '更新「' : '安装「') + pending.m.name + '」'}>
          <p className="ab-muted ab-small ab-mb-2">{pending.why || '装好以后可以在「模块管理」里开关它。'}</p>
          {pending.kind === 'uninstall' ? (
            <div className="ab-flex ab-gap-2 ab-wrap">
              <Btn small={true} kind="primary" onClick={() => doRemove(false)}>卸载，保留数据</Btn>
              <Btn small={true} onClick={() => doRemove(true)}>卸载并清掉数据</Btn>
              <Btn small={true} kind="ghost" onClick={() => setPending(null)}>取消</Btn>
            </div>
          ) : (
            <div className="ab-flex ab-gap-2">
              <Btn small={true} kind="primary" onClick={doInstall}>{pending.kind === 'update' ? '更新' : '安装'}</Btn>
              <Btn small={true} kind="ghost" onClick={() => setPending(null)}>取消</Btn>
            </div>
          )}
        </Card>
      ) : null}
      {data === null ? <Skeleton kind="row" rows={4} label="正在读模块库" /> : null}
      {progBar}
      <Card
        title="AuraBot 模块库"
        desc="这里装的是 AuraBot 自己的 .mjs 模块，不是 DSH 插件；DSH 插件请用 DSH 的插件市场管理。只安装本分支模块库；上游模块只读参考，不能安装。安装前请核对来源和能力，模块会与插件在同一进程运行。"
        right={<Btn small={true} kind="ghost" onClick={() => load(true)}>刷新</Btn>}
      >
        <div className="ab-flex">
          <input className="ab-input" placeholder="搜模块" value={q} onChange={(e) => setQ(e.target.value)} />
          {chip('all', '全部')}
          {chip('installed', '已安装')}
          {chip('update', '可更新')}
        </div>
        {cats.length > 1 ? (
          <div className="ab-flex ab-mt-3">
            {[''].concat(cats).map((c) => (
              <button key={c || 'any'} type="button" className={cx('ab-chip', cat === c && 'on')} onClick={() => setCat(c)}>
                {c ? CATEGORY_LABEL[c] || c : '全部分类'}
              </button>
            ))}
          </div>
        ) : null}
        {((data && data.revoked) || []).map((r) => (
          <div key={r.id} className="ab-note err ab-mt-3">
            {'「' + r.id + '」' + r.version + ' 已撤回：' + r.reason + '。建议关闭或卸载。'}
          </div>
        ))}
      </Card>
      {!data ? <Empty icon="⏳" text="加载中…" /> : null}
      {data && data.ok === false ? <div className="ab-note warn">{'模块库打不开：' + data.message}</div> : null}
      {data?.partial ? <div className="ab-note warn">部分模块库暂时无法访问，当前列表可能不完整。</div> : null}
      {data?.referenceUnavailable ? <div className="ab-muted ab-small ab-mt-2">上游参考库暂时读不到，不影响本分支模块安装。</div> : null}
      {data && data.ok !== false && !shown.length ? (
        <Empty icon="🐟" text={list.length ? '没有符合条件的模块' : '市场里还没有模块'} />
      ) : null}
      {shown.length ? (
        <div className="ab-grid ab-market-grid">
          {shown.map(card)}
        </div>
      ) : null}
      <ModuleTutorial toast={toast} />
    </div>
  )
}
