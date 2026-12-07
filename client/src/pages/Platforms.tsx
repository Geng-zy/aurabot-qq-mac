import React, { Fragment, useState } from 'react'
import { errMsg, exPath, get, post } from '../lib/api'
import { useConfirm } from '../lib/confirmBus'
import { cx, type ToastFn } from '../lib/format'
import type {
  AurabotConfig, ChannelFeatureCategory, ChannelMeta, ChannelStatus,
  DraftSetter, GoFn, OnebotDiagnoseResponse, PanelState,
} from '../types'
import { Btn, Card, Row } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify, useField } from '../components/FormKit'
import { QrLoginCard } from '../components/QrLoginCard'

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

const STATE_LABELS: Record<string, string> = {
  connected: '已连接',
  connecting: '连接中',
  stopped: '未启动',
  paused: '已暂停',
  disconnected: '已断开',
  error: '异常',
}

function renderStateBadge(state: string) {
  const tone = state === 'connected' ? 'ok' : state === 'error' ? 'err' : state === 'paused' || state === 'connecting' ? 'warn' : 'dim'
  return <span className={cx('ab-badge', tone)}>{STATE_LABELS[state] || state || '未启用'}</span>
}

const AUTH_LABELS: Record<string, string> = {
  'onebot-ws': 'OneBot 网关',
  'bot-token': 'Bot Token',
  qr: '扫码登录',
  webhook: 'Webhook 回调',
  oauth: 'OAuth 授权',
  bridge: '本地桥接',
}

const CAP_LABELS: Record<string, string> = {
  text: '纯文本消息', reply: '直接回复', images: '图片收发', quote: '引用回复', markdown: 'Markdown 排版',
  qrLogin: '扫码登录', audioNative: '原生音频流', threads: '话题线程',
  faces: '小黄脸', stickers: '表情包', voice: '语音条', files: '文件收发', recall: '消息撤回',
  poke: '戳一戳', react: '表情回应', typing: '输入状态', history: '历史记录', forward: '合并转发',
  card: '分享卡片', friendRequests: '好友申请', groupRequests: '加群申请', profile: '改资料', groupAdmin: '群管理',
}

/** 兜底元信息表：即使老版状态快照没带 meta 字段，也按数据字典渲染配置区，避免组件内硬编码判断。 */
const FALLBACK_META: Record<string, ChannelMeta> = {
  qq: {
    id: 'qq',
    label: 'QQ',
    authType: 'onebot-ws',
    configPath: 'platforms.qq',
    navTarget: 'connect',
    description: '通过 OneBot v11 正向 WebSocket / HTTP 连接 QQ 网关。',
  },
  telegram: {
    id: 'telegram',
    label: 'Telegram',
    authType: 'bot-token',
    configPath: 'platforms.telegram',
    configSection: 'telegram',
    description: '长轮询 Bot API，不需要公网端口。先在 @BotFather 创建 Bot，把 Token 填在这里。',
  },
}

interface SlotRendererCtx {
  channel: ChannelStatus
  meta: ChannelMeta
  f: ReturnType<typeof useField>
  toast?: ToastFn
  reload?: () => void
}

/** 可扩展平台配置渲染插槽表：新平台挂入后只注册卡片渲染或复用通用模板，无需改核心列表逻辑。 */
const PLATFORM_CONFIG_SLOTS: Record<string, (ctx: SlotRendererCtx) => React.ReactNode> = {
  telegram: ({ channel, meta, f }) => {
    const state = channel.state || ''
    return (
      <Card
        key={channel.platform}
        section={meta.configSection || channel.platform}
        title={meta.label || channel.label || channel.platform}
        desc={meta.description}
        right={renderStateBadge(state)}
      >
        <Row label="启用 Telegram">{f.sw('platforms.telegram.enabled', { label: '启用 Telegram' })}</Row>
        <Row label="Bot API 地址" hint="默认 https://api.telegram.org；服务器访问不了 Telegram 时填可用反代">
          {f.text('platforms.telegram.apiBase', { placeholder: 'https://api.telegram.org' })}
        </Row>
        <Row label="Bot Token" hint="只保存在本机配置里">
          {f.secret('platforms.telegram.token', { savedText: '已保存', fallback: '123456:ABC...' })}
        </Row>
        <Row label="管理员 Telegram ID" hint="你的 Telegram 用户 ID，可先用 @userinfobot 查">
          {f.text('platforms.telegram.ownerQQ')}
        </Row>
        <Row label="私聊白名单" hint="允许私聊的 Telegram 用户 ID，一行一个">
          {f.list('platforms.telegram.allow.private', { placeholder: '每行一个用户 ID' })}
        </Row>
        <Row label="群白名单" hint="允许的 Telegram 群 ID，一行一个（群 ID 通常是负数）">
          {f.list('platforms.telegram.allow.groups', { placeholder: '每行一个群 ID' })}
        </Row>
      </Card>
    )
  },
}

function GenericPlatformSlot({ channel, meta, f, toast, reload }: SlotRendererCtx) {
  const basePath = meta.configPath || `platforms.${channel.platform}`
  const qrRoutes = meta.qrRoutes
  const state = channel.state || ''
  const titleLabel = meta.label || channel.label || channel.platform
  return (
    <Card
      key={channel.platform}
      section={meta.configSection || channel.platform}
      title={titleLabel}
      desc={meta.description || meta.docsHint}
      right={renderStateBadge(state)}
    >
      <Row label={`启用 ${titleLabel}`}>{f.sw(`${basePath}.enabled`, { label: `启用 ${titleLabel}` })}</Row>
      {qrRoutes ? (
        <Row label="扫码授权" hint="扫码状态通过统一 core.qr 管理，凭据仅保存于本机">
          <QrLoginCard
            startPath={qrRoutes.startPath}
            pollPath={qrRoutes.pollPath}
            cancelPath={qrRoutes.cancelPath}
            logoutPath={qrRoutes.logoutPath}
            loggedIn={Boolean(channel.ready && (channel.login || state === 'connected'))}
            userLabel={channel.login?.nickname || channel.login?.username || channel.login?.uin || ''}
            toast={toast}
            onLoggedIn={reload}
            onLoggedOut={reload}
          />
        </Row>
      ) : null}
      <Row label="私聊白名单" hint="每行一个账号 ID">
        {f.list(`${basePath}.allow.private`, { placeholder: '每行一个账号 ID' })}
      </Row>
      <Row label="群白名单" hint="每行一个群 ID">
        {f.list(`${basePath}.allow.groups`, { placeholder: '每行一个群 ID' })}
      </Row>
    </Card>
  )
}

function summarizeCategories(p: ChannelStatus): ChannelFeatureCategory[] {
  if (Array.isArray(p.featureCategories) && p.featureCategories.length) return p.featureCategories
  const merged = { ...p.caps, ...p.features }
  const supportedKeys = Object.entries(merged).filter(([, v]) => Boolean(v)).map(([key]) => ({
    key,
    label: CAP_LABELS[key] || key,
    supported: true,
  }))
  return supportedKeys.length ? [{ id: 'active', label: '已支持能力', items: supportedKeys }] : []
}

export function Platforms({ st, go, draft, setDraft, toast, reload }: {
  st: PanelState
  go: GoFn
  draft: AurabotConfig
  setDraft: DraftSetter
  toast?: ToastFn
  reload?: () => void
}) {
  const list = st.channels || []
  const f = useField(draft, setDraft)
  const scrollTo = (id: string) => document.getElementById('ab-section-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const resolveMeta = (p: ChannelStatus): ChannelMeta => ({ ...(FALLBACK_META[p.platform] || { id: p.platform, label: p.label || p.platform }), ...p.meta })

  const items = list.length ? (
    <div className="ab-list">
      {list.map((p: ChannelStatus) => {
        const meta = resolveMeta(p)
        const featMap = { ...p.caps, ...p.features }
        const enabledChips = Object.entries(featMap).filter(([, v]) => Boolean(v))
        const categories = summarizeCategories(p)
        const targetSection = meta.configSection || (PLATFORM_CONFIG_SLOTS[p.platform] || meta.qrRoutes ? p.platform : '')
        const authLabel = meta.authType ? (AUTH_LABELS[meta.authType] || meta.authType) : ''
        return (
          <div key={p.platform} className="ab-li ab-platform-row">
            <div className="meta">
              <i className={cx('ab-dot', p.state === 'connected' ? 'ok' : p.state === 'connecting' || p.state === 'paused' ? 'warn' : 'err')} aria-hidden={true} />
              <span>{p.label || meta.label || p.platform}</span>
              <span className="ab-muted ab-small">
                {' · ' + (STATE_LABELS[p.state] || p.state || '未知') + (p.ready ? ' · 已就绪' : ' · 未就绪')}
              </span>
              {authLabel ? <span className="ab-upill">{authLabel}</span> : null}
            </div>
            <div className="ab-platform-caps">
              {enabledChips.slice(0, 8).map(([k]) => (
                <span key={k} className="ab-platform-chip">{CAP_LABELS[k] || k}</span>
              ))}
              {enabledChips.length > 8 ? (
                <span className="ab-platform-chip">{`+${enabledChips.length - 8} 项`}</span>
              ) : null}
            </div>
            <div className="ab-platform-actions">
              {meta.navTarget ? (
                <Btn small={true} onClick={() => go(meta.navTarget!)}>{`配置 ${meta.label || p.label || p.platform}`}</Btn>
              ) : targetSection ? (
                <Btn small={true} onClick={() => scrollTo(targetSection)}>{`配置 ${meta.label || p.label || p.platform}`}</Btn>
              ) : null}
            </div>
            {categories.length ? (
              <details className="ab-param-details ab-mt-2">
                <summary>{`查看 L2 能力矩阵（已启用 ${enabledChips.length} 项）`}</summary>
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
      title="还没有挂载消息平台适配器"
      text="开启任意已注册平台的开关并填好连接凭据或扫码登录后，适配器会自动出现在这个工作台。"
      action="去模块管理"
      onAction={() => go('modules')}
    />
  )

  const configCards = list
    .map((channel) => {
      const meta = resolveMeta(channel)
      const slot = PLATFORM_CONFIG_SLOTS[channel.platform]
      if (slot) return slot({ channel, meta, f, toast, reload })
      if (!meta.navTarget && (meta.qrRoutes || meta.configSection)) {
        return <GenericPlatformSlot key={channel.platform} channel={channel} meta={meta} f={f} toast={toast} reload={reload} />
      }
      return null
    })
    .filter(Boolean)

  return (
    <div className="ab-grid">
      <Card
        section="platforms-status"
        title="平台连接与 L2 能力矩阵"
        desc="所有消息平台的适配器、鉴权方式与分组能力一览；扩展新平台时只需向注册表提供适配器与元信息插槽。"
      >
        {items}
      </Card>
      {configCards}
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
