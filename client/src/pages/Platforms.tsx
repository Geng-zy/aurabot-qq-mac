import React, { Fragment, useEffect, useState } from 'react'
import { errMsg, exPath, get, post } from '../lib/api'
import { useConfirm } from '../lib/confirmBus'
import { cx, type ToastFn } from '../lib/format'
import { modOn } from '../lib/navData'
import {
  AUTH_LABELS, PLATFORM_CATALOG, STATE_LABELS, addedPlatformItems,
  buildAddedPlatformDraft, buildClearedPlatformSavePatch, findChannelStatus,
  isPlatformAdded, platformNavId, resolvePlatformMeta, restorePlatformDraft,
  unaddedPlatformItems, type PlatformCatalogItem,
} from '../lib/platforms'
import type {
  AurabotConfig, ChannelFeatureCategory, ChannelStatus, DraftSetter,
  GoFn, OnebotDiagnoseResponse, PanelState, TabPageProps,
} from '../types'
import { notify, useField } from '../components/FormKit'
import { PlatformCredentialCard, PlatformPickerDialog, renderStateBadge } from '../components/PlatformForms'
import { Btn, Card, Row } from '../components/Primitives'
import { QrLoginCard } from '../components/QrLoginCard'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { Diary } from './Diary'

export { QrLoginCard }

export function OneBotFields({ draft: _draft, f }: { draft?: AurabotConfig; f: ReturnType<typeof useField> }) {
  return (
    <Fragment>
      <Row label="WebSocket 地址" hint="正向 WebSocket（OneBot v11），收消息靠它，必填。DSH 在 Docker 里的话，要填 DSH 容器能访问到的地址">
        {f.text('platforms.qq.wsUrl', { size: 'wide', placeholder: 'ws://127.0.0.1:3001' })}
      </Row>
      <Row label="WebSocket 令牌" hint="对方设了 access_token 就填，没设留空">
        {f.secret('platforms.qq.wsToken', { savedText: '已保存' })}
      </Row>
      <Row label="HTTP 地址" hint="可选。填了就用 HTTP 调接口，不填就都走 WebSocket">
        {f.text('platforms.qq.httpUrl', { size: 'wide', placeholder: 'http://127.0.0.1:3000' })}
      </Row>
      <Row label="HTTP 令牌">
        {f.secret('platforms.qq.httpToken', { savedText: '已保存' })}
      </Row>
    </Fragment>
  )
}

const CAP_LABELS: Record<string, string> = {
  text: '纯文本消息', reply: '直接回复', images: '图片收发', quote: '引用回复', markdown: 'Markdown 排版',
  qrLogin: '扫码登录', audioNative: '原生音频流', threads: '话题线程',
  faces: '小黄脸', stickers: '表情包', voice: '语音条', files: '文件收发', recall: '消息撤回',
  poke: '戳一戳', react: '表情回应', typing: '输入状态', history: '历史记录', forward: '合并转发',
  card: '分享卡片', friendRequests: '好友申请', groupRequests: '加群申请', profile: '改资料', groupAdmin: '群管理',
}

function summarizeCategories(p: ChannelStatus | undefined, meta: PlatformCatalogItem): ChannelFeatureCategory[] {
  if (p && Array.isArray(p.featureCategories) && p.featureCategories.length) return p.featureCategories
  const merged = p ? { ...p.caps, ...p.features } : (meta.defaultL2Caps || {})
  const supportedKeys = Object.entries(merged).filter(([, v]) => Boolean(v)).map(([key]) => ({
    key,
    label: CAP_LABELS[key] || key,
    supported: true,
  }))
  return supportedKeys.length ? [{ id: 'active', label: '已支持能力', items: supportedKeys }] : []
}

function enabledCapChips(p: ChannelStatus | undefined, meta: PlatformCatalogItem): string[] {
  if (p) {
    const merged = { ...p.caps, ...p.features }
    const keys = Object.entries(merged).filter(([, v]) => Boolean(v)).map(([k]) => CAP_LABELS[k] || k)
    if (keys.length) return keys
  }
  return meta.capPreview
}

export function Platforms({ st, go, setDraft }: {
  st: PanelState
  go: GoFn
  draft: AurabotConfig
  setDraft: DraftSetter
  toast?: ToastFn
  reload?: () => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const added = addedPlatformItems(st.config, st)
  const available = unaddedPlatformItems(st.config, st)

  const handlePickPlatform = (id: string) => {
    setPickerOpen(false)
    setDraft((prev) => buildAddedPlatformDraft(prev, id))
    go(platformNavId(id))
  }

  const listView = added.length ? (
    <div className="ab-list">
      {added.map((meta) => {
        const runtime = findChannelStatus(st, meta.id)
        const runtimeState = runtime?.state || (meta.id === 'qq' ? st.onebot?.state : 'stopped') || 'stopped'
        const ready = Boolean(runtime?.ready || (meta.id === 'qq' && st.onebot?.state === 'connected'))
        const chips = enabledCapChips(runtime, meta)
        const categories = summarizeCategories(runtime, meta)
        const authLabel = meta.authType ? (AUTH_LABELS[meta.authType] || meta.authType) : meta.badge
        const loginLabel = runtime?.login?.nickname || runtime?.login?.username || runtime?.login?.uin || ''
        return (
          <div key={meta.id} className="ab-li ab-platform-row">
            <div className="meta">
              <i className={cx('ab-dot', runtimeState === 'connected' ? 'ok' : runtimeState === 'connecting' || runtimeState === 'paused' ? 'warn' : 'err')} aria-hidden={true} />
              <span>{meta.label}</span>
              <span className="ab-muted ab-small">
                {' · ' + (STATE_LABELS[runtimeState] || runtimeState) + (ready ? ' · 已就绪' : ' · 待配置/未连线')}
              </span>
              {authLabel ? <span className="ab-upill">{authLabel}</span> : null}
              {loginLabel ? <span className="ab-badge ok">{loginLabel}</span> : null}
            </div>
            <div className="ab-platform-caps">
              {chips.slice(0, 6).map((label) => (
                <span key={label} className="ab-platform-chip">{label}</span>
              ))}
              {chips.length > 6 ? (
                <span className="ab-platform-chip">{`+${chips.length - 6} 项`}</span>
              ) : null}
            </div>
            <div className="ab-platform-actions">
              <Btn small={true} onClick={() => go(platformNavId(meta.id))}>{`配置 ${meta.label}`}</Btn>
            </div>
            {categories.length ? (
              <details className="ab-param-details ab-mt-2">
                <summary>{`查看 L2 能力矩阵（已启用 ${chips.length} 项）`}</summary>
                <div className="ab-cap-groups ab-mt-2">
                  {categories.map((cat) => {
                    const activeItems = cat.items.filter((it) => it.supported)
                    if (!activeItems.length) return null
                    return (
                      <div key={cat.id} className="ab-cap-group">
                        <span className="ab-small ab-muted">{cat.label}</span>
                        <div className="ab-platform-caps">
                          {activeItems.map((it) => (
                            <span key={it.key} className="ab-platform-chip">{it.label}</span>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </details>
            ) : null}
          </div>
        )
      })}
    </div>
  ) : (
    <Empty
      icon="🛰️"
      title="还没有接入任何消息平台"
      text={`支持 ${PLATFORM_CATALOG.length} 大通讯平台按需接入；添加后才会出现在左侧栏「平台」菜单与本总览页，保持界面清爽。`}
      action="+ 添加平台"
      onAction={() => setPickerOpen(true)}
    />
  )

  return (
    <div className="ab-grid">
      <Card
        section="platforms-status"
        title="已接入平台与 L2 能力矩阵"
        desc={`按需管理已接入的消息通道（${added.length}/${PLATFORM_CATALOG.length}）；未使用的平台隐藏在「+ 添加平台」中，互不干扰。`}
        right={added.length === 0 ? null : available.length ? (
          <Btn small={true} kind="primary" onClick={() => setPickerOpen(true)}>+ 添加平台</Btn>
        ) : (
          <span className="ab-badge ok">8/8 已全部接入</span>
        )}
      >
        {listView}
      </Card>
      <PlatformPickerDialog
        open={pickerOpen}
        available={available}
        onClose={() => setPickerOpen(false)}
        onPick={handlePickPlatform}
      />
    </div>
  )
}

export function Connect({ st, draft, setDraft, toast, reload, openWizard }: {
  st: PanelState
  draft: AurabotConfig
  setDraft: DraftSetter
  toast: ToastFn
  reload: () => void
  openWizard?: () => void
}) {
  const f = useField(draft, setDraft)
  const [moveTo, setMoveTo] = useState('')
  const conn = st.onebot.state === 'connected'
  const login = st.onebot.login
  const [diag, setDiag] = useState<OnebotDiagnoseResponse | null>(null)
  const [diagErr, setDiagErr] = useState('')
  const confirm = useConfirm()

  const runDiag = async () => {
    setDiag({ busy: true })
    setDiagErr('')
    try {
      const r = await get<OnebotDiagnoseResponse>('/onebot/diagnose')
      if (r && r.ok === false) { setDiag(null); setDiagErr(r.message || '诊断没跑起来') } else setDiag(r)
    } catch (e: unknown) { setDiag(null); setDiagErr('连不上插件：' + errMsg(e)) }
  }

  const diagView = diagErr ? (
    <div className="ab-mt-3">
      <ErrorBlock title="诊断没跑起来" message={diagErr} hint="可能是插件正在重载；稍后再试一次。" onRetry={runDiag} />
    </div>
  ) : diag ? (
    diag.busy ? (
      <div className="ab-mt-2"><Skeleton kind="row" rows={3} label="正在一项项检查" /></div>
    ) : (
      <div className="ab-mt-3" aria-live="polite">
        {diag.problem ? <div className="ab-note warn">{diag.problem}</div> : <div className="ab-note">每一项都正常。</div>}
        <div className="ab-scroll-table ab-mt-2">
          <table className="ab-table">
            <tbody>
              {(diag.items || []).map((it, i) => (
                <tr key={i}>
                  <td className="ab-col-icon">{it.ok === true ? '✓' : it.ok === false ? '✗' : '·'}</td>
                  <td>{it.label}</td>
                  <td>{it.detail}{it.ok === false && it.hint ? <div className="ab-small ab-muted">{it.hint}</div> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )
  ) : null

  const testBtns = (
    <div className="ab-flex ab-mt-3 ab-gap-3">
      <Btn small={true} kind="primary" onClick={runDiag}>一键诊断</Btn>
      <Btn small={true} onClick={async () => { const r = await get('/onebot/test'); toast(r.message) }}>测试连接</Btn>
      <Btn small={true} onClick={async () => { const r = await post('/onebot/reconnect'); notify(toast, r); reload() }}>重新连接</Btn>
    </div>
  )
  const noEndpoint = !st.onebot.endpoint?.wsUrl && !st.onebot.endpoint?.httpUrl
  const stateMap: Record<string, string> = {
    connected: '已连上', connecting: '连接中', disconnected: '断开了，正在重连',
    stopped: '没启动（总开关关着）', unconfigured: '还没配置',
  }

  return (
    <div className="ab-grid">
      {noEndpoint ? (
        <Empty
          icon="🔌"
          title="还没填 QQ 网关地址"
          text="在下面的「QQ 网关配置」里填 WebSocket 或 HTTP 地址（一般是 ws://127.0.0.1:3001），保存后她会自动连上。"
          action="去填网关地址"
          onAction={() => {
            const el = document.getElementById('ab-section-qq-endpoint') as HTMLDetailsElement | null
            if (el && el.tagName === 'DETAILS') el.open = true
            el?.scrollIntoView({ block: 'start' })
          }}
          secondary="重新走一遍向导"
          onSecondary={() => openWizard && openWizard()}
        />
      ) : null}
      <Card title="连接状态">
        <div className="ab-kv">
          <span>QQ 网关</span>
          <span>
            <span className="ab-flex">
              <i className={cx('ab-dot', conn ? 'ok' : st.onebot.state === 'connecting' ? 'warn' : 'err')} />
              {stateMap[st.onebot.state] || st.onebot.state}
            </span>
          </span>
          <span>登录的号</span>
          <span>{login ? `${login.nickname || ''}（${login.uin || ''}）${login.uin !== (draft.platforms?.qq?.botQQ || draft.botQQ) ? ' ⚠ 不是机器人号！' : ''}` : '—'}</span>
          <span>HTTP</span><span>{st.onebot.endpoint?.httpUrl || '—'}</span>
          <span>WebSocket</span><span>{st.onebot.endpoint?.wsUrl || '—'}</span>
        </div>
        {!conn && st.onebot.problem ? <div className="ab-note warn ab-mt-3">{st.onebot.problem}</div> : null}
        {testBtns}
        {diagView}
        <div className="ab-mt-3">
          <Btn small={true} onClick={async () => { const r = await post('/test-send'); toast(r.message) }}>发一条 QQ 自测</Btn>
        </div>
      </Card>
      <Card
        fold={conn ? 'qq-endpoint' : undefined}
        section={conn ? undefined : 'qq-endpoint'}
        title="QQ 网关配置"
        right={openWizard ? <Btn small={true} kind="ghost" onClick={openWizard}>重新走一遍设置向导</Btn> : null}
        desc={'SnowLuma 没有 macOS 版：在 OrbStack（或 Docker Desktop）里跑它的官方镜像，用远程桌面登录机器人号 ' + (draft.platforms?.qq?.botQQ || draft.botQQ || '') + '，再把它的 OneBot 正向 WebSocket 地址和令牌填在这里，保存后插件就会去连。NapCat、LLOneBot、Lagrange 等任何 OneBot v11 实现也可以。插件只连接，不启动、不注入任何东西。'}
      >
        <OneBotFields draft={draft} f={f} />
        <Row label="机器人 QQ 号">{f.text('platforms.qq.botQQ')}</Row>
      </Card>
      <Card fold="qq-disconnect-alert" title="断线多渠道告警" desc="QQ 网关从已连接状态意外断开时，在防抖等待后自动通过 Telegram、QQ 官方 Bot 或 HTTPS Webhook 通知你；试运行或调试模式不发告警。">
        <Row label="开启断线告警" hint="仅总开关开启且非试运行/调试时生效">
          {f.sw('alerts.disconnect.enabled')}
        </Row>
        <Row label="防抖等待（秒）" hint="断线后等几秒再发（在此期间重连成功则取消，默认 30 秒）">
          {f.num('alerts.disconnect.debounceSec', { min: 0, max: 3600 })}
        </Row>
        <Row label="冷却时间（分钟）" hint="两次告警最短间隔，避免网络抖动刷屏（默认 30 分钟）">
          {f.num('alerts.disconnect.cooldownMin', { min: 0, max: 1440 })}
        </Row>
        <Row label="Telegram 接收 ID" hint="留空则沿用 Telegram 管理员账号；填数字 ID 或 telegram:private:xxx">
          {f.text('alerts.disconnect.telegramChatId', { placeholder: '123456789' })}
        </Row>
        <Row label="QQ 官方 Bot 接收目标" hint="留空则沿用 QQ 官方 Bot 管理员账号；填 openid 或 qqbot:private:xxx">
          {f.text('alerts.disconnect.qqbotTarget', { placeholder: 'openid' })}
        </Row>
        <Row label="HTTPS Webhook 地址" hint="只接受 https:// 地址，走严格 SSRF 校验">
          {f.text('alerts.disconnect.webhookUrl', { size: 'wide', placeholder: 'https://hooks.example.com/qq-alert' })}
        </Row>
        <Row label="Webhook 签名密钥" hint="可选，填了会在请求头附带 HMAC-SHA256 x-aurabot-signature">
          {f.secret('alerts.disconnect.webhookSecret', { savedText: '已保存' })}
        </Row>
      </Card>
      <Card fold="qq-workspace" title="工作区与会话维护" desc="每个 QQ 私聊 / 群都是 DSH 里「Aurabot · QQ」工作区下的一个会话，ta在会话里读写文件也在这个文件夹。改了以后新开的会话放到新位置；已有的会话还在原来的地方，想全部换成新会话，可在下方点「重新开始所有 QQ 会话」。">
        <Row label="工作区文件夹" hint={'填完整路径（比如 ' + exPath('Aurabot/qq-chats') + '）；留空 = 使用全局/默认位置'}>
          {f.text('platforms.qq.workspaceDir', { size: 'wide', placeholder: st.config.platforms?.qq?.workspaceDir || st.workspaceDir || '' })}
        </Row>
        <div className="ab-muted ab-small">
          {'现在用的：' + (st.workspaceDir || '—') + (st.workspaceReal && st.workspaceReal !== st.workspaceDir ? '（文件实际在 ' + st.workspaceReal + '）' : '')}
        </div>
        <Row label="把现有文件搬过去" hint="填一个空文件夹的完整路径。已有会话照常接着聊，原路径留一个联接指过去；聊天记录和记忆在用户目录的 .dsh 里，不跟着搬。她正在跑命令时搬不了">
          <div className="ab-flex">
            <input className="ab-input" value={moveTo} placeholder={exPath('Aurabot/qq-chats')} onChange={(e) => setMoveTo(e.target.value)} />
            <Btn small={true} disabled={!moveTo.trim()} onClick={async () => {
              const r = await post('/workspace/move', { to: moveTo.trim() })
              notify(toast, r)
              if (r.ok) { setMoveTo(''); reload() }
            }}>搬过去</Btn>
          </div>
        </Row>
        <Btn small={true} kind="ghost" onClick={async () => {
          if (!(await confirm.ask('重新开始所有 QQ 会话？', { hint: '普通旧会话会归档，有工作树的旧会话会留在侧栏。', confirmLabel: '重新开始' }))) return
          const r = await post('/sessions/reset')
          toast(r.message)
          if (r.ok) reload()
        }}>重新开始所有 QQ 会话</Btn>
      </Card>
      {confirm.node}
    </div>
  )
}

function PlatformDetailHeader({
  meta,
  channel,
  isAdded,
  onBack,
  onCancelPending,
  onRemove,
}: {
  meta: PlatformCatalogItem
  channel?: ChannelStatus
  isAdded: boolean
  onBack: () => void
  onCancelPending: () => void
  onRemove: () => void
}) {
  const state = channel?.state || 'stopped'
  return (
    <Fragment>
      <div className="ab-plat-head-bar">
        <div className="ab-flex ab-gap-2">
          <Btn small={true} kind="ghost" onClick={onBack}>← 平台总览</Btn>
          <span className="ab-upill">{AUTH_LABELS[meta.authType || ''] || meta.badge}</span>
          {renderStateBadge(state)}
        </div>
        <div className="ab-flex ab-gap-2">
          {!isAdded ? (
            <Btn small={true} kind="ghost" onClick={onCancelPending}>取消添加</Btn>
          ) : (
            <Btn small={true} kind="danger" onClick={onRemove}>移除平台</Btn>
          )}
        </div>
      </div>
      {!isAdded ? (
        <div className="ab-note">
          {`正在配置新接入平台「${meta.label}」：填写下方参数后点击页面底部「保存」即可加入左侧栏「平台」菜单与总览；放弃或点「取消添加」不会留下残留设置。`}
        </div>
      ) : null}
      {channel?.problem || channel?.lastError ? (
        <div className="ab-note warn">{channel.problem || channel.lastError}</div>
      ) : null}
    </Fragment>
  )
}

export function QqPlatform(props: TabPageProps & { defaultSubTab?: 'connect' | 'diary' }) {
  const { st, draft, setDraft, save, toast, reload, go, jump, openWizard, defaultSubTab = 'connect' } = props
  const confirm = useConfirm()
  const [subTab, setSubTab] = useState<'connect' | 'diary'>(() => (
    jump?.subTab === 'diary' || jump?.section?.startsWith('diary-') ? 'diary' : defaultSubTab
  ))

  useEffect(() => {
    if (jump?.subTab === 'diary' || jump?.section?.startsWith('diary-')) setSubTab('diary')
    else if (jump?.subTab === 'connect' || jump?.section?.startsWith('qq-')) setSubTab('connect')
  }, [jump])

  const meta = resolvePlatformMeta('qq', st)
  const channel = findChannelStatus(st, 'qq')
  const added = isPlatformAdded(st.config, st, 'qq')
  const diaryOn = modOn(st, 'diary') || modOn(st, 'qzone-social')

  const handleCancelPending = () => {
    setDraft((prev) => restorePlatformDraft(prev, st.config, 'qq'))
    go('platforms')
  }

  const handleRemove = async () => {
    if (!(await confirm.ask('确认移除「QQ」平台？', {
      hint: '将清空已填写的 OneBot 网关地址与令牌并停用 QQ 接入；白名单和记忆数据不会删除，可随时在「+ 添加平台」重新接回。',
      confirmLabel: '确认移除',
    }))) return
    const patch = buildClearedPlatformSavePatch(st.config, 'qq')
    const ok = await save(patch, true)
    if (ok) {
      toast('已移除 QQ 平台，可随时从「+ 添加平台」重新接入', 'ok')
      go('platforms')
    }
  }

  return (
    <div className="ab-grid">
      <PlatformDetailHeader
        meta={meta}
        channel={channel}
        isAdded={added}
        onBack={() => go('platforms')}
        onCancelPending={handleCancelPending}
        onRemove={handleRemove}
      />
      <div className="ab-seg" role="tablist" aria-label="QQ 平台功能分区">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'connect'}
          className={subTab === 'connect' ? 'on' : undefined}
          onClick={() => setSubTab('connect')}
        >
          OneBot 连接
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'diary'}
          className={subTab === 'diary' ? 'on' : undefined}
          onClick={() => setSubTab('diary')}
        >
          {diaryOn ? 'QQ 空间' : 'QQ 空间（未启用）'}
        </button>
      </div>
      {subTab === 'diary' ? (
        <Diary st={st} draft={draft} setDraft={setDraft} toast={toast} go={go} />
      ) : (
        <Connect st={st} draft={draft} setDraft={setDraft} toast={toast} reload={reload} openWizard={openWizard} />
      )}
      {confirm.node}
    </div>
  )
}

function GenericPlatformDetail(props: TabPageProps) {
  const { st, draft, setDraft, save, toast, reload, go, platformId = 'telegram' } = props
  const f = useField(draft, setDraft)
  const confirm = useConfirm()
  const meta = resolvePlatformMeta(platformId, st)
  const channel = findChannelStatus(st, platformId)
  const added = isPlatformAdded(st.config, st, platformId)
  const categories = summarizeCategories(channel, meta)

  const handleCancelPending = () => {
    setDraft((prev) => restorePlatformDraft(prev, st.config, platformId))
    go('platforms')
  }

  const handleRemove = async () => {
    if (!(await confirm.ask(`确认移除「${meta.label}」平台？`, {
      hint: '将清空本平台已保存的密钥、令牌、回调地址与白名单并停用；随时可以从「+ 添加平台」重新接入。',
      confirmLabel: '确认移除',
    }))) return
    if (meta.qrRoutes?.logoutPath) {
      await post(meta.qrRoutes.logoutPath, {}).catch(() => {})
    }
    const patch = buildClearedPlatformSavePatch(st.config, platformId)
    const ok = await save(patch, true)
    if (ok) {
      await reload()
      toast(`已移除 ${meta.label}`, 'ok')
      go('platforms')
    }
  }

  return (
    <div className="ab-grid">
      <PlatformDetailHeader
        meta={meta}
        channel={channel}
        isAdded={added}
        onBack={() => go('platforms')}
        onCancelPending={handleCancelPending}
        onRemove={handleRemove}
      />
      <PlatformCredentialCard
        platformId={platformId}
        meta={meta}
        channel={channel}
        draft={draft}
        f={f}
        go={go}
        toast={toast}
        reload={reload}
      />
      {categories.length ? (
        <Card fold={`plat-caps-${platformId}`} title="L2 能力矩阵与接入说明" desc={meta.docsHint || meta.description}>
          <div className="ab-cap-groups">
            {categories.map((cat) => {
              const activeItems = cat.items.filter((it) => it.supported)
              if (!activeItems.length) return null
              return (
                <div key={cat.id} className="ab-cap-group">
                  <span className="ab-small ab-muted">{cat.label}</span>
                  <div className="ab-platform-caps">
                    {activeItems.map((it) => (
                      <span key={it.key} className="ab-platform-chip">{it.label}</span>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        </Card>
      ) : null}
      {confirm.node}
    </div>
  )
}

export function PlatformDetail(props: TabPageProps) {
  return props.platformId === 'qq' ? <QqPlatform {...props} /> : <GenericPlatformDetail {...props} />
}
