import React, { Fragment, useState } from 'react'
import { errMsg, exPath, get, post } from '../lib/api'
import { useConfirm } from '../lib/confirmBus'
import { cx, type ToastFn } from '../lib/format'
import type { AurabotConfig, ChannelStatus, DraftSetter, GoFn, OnebotDiagnoseResponse, PanelState } from '../types'
import { Btn, Card, Row } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify, useField } from '../components/FormKit'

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

export function Platforms({ st, go, draft, setDraft }: { st: PanelState; go: GoFn; draft: AurabotConfig; setDraft: DraftSetter }) {
  const list = st.channels || []
  const f = useField(draft, setDraft)
  const label = (s: string) => ({ connected: '已连接', connecting: '连接中', stopped: '未启动', error: '异常' }[s] || s || '未知')
  const capLabel: Record<string, string> = {
    faces: '小黄脸', stickers: '表情包', voice: '语音', files: '文件', recall: '撤回', poke: '戳一戳',
    react: '贴表情', typing: '输入状态', history: '历史消息', forward: '合并转发', card: '名片',
    friendRequests: '好友申请', groupRequests: '入群申请', profile: '改资料', groupAdmin: '群管',
    text: '文字', reply: '回复', images: '图片',
  }
  const scrollTo = (id: string) => document.getElementById('ab-section-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const tg = list.find((p: ChannelStatus) => p.platform === 'telegram')
  const items = list.length ? (
    <div className="ab-list">
      {list.map((p: ChannelStatus) => (
        <div key={p.platform} className="ab-li ab-platform-row">
          <div className="meta">
            <i className={cx('ab-dot', p.state === 'connected' ? 'ok' : p.state === 'connecting' ? 'warn' : 'err')} />
            {p.label || p.platform}
            <span className="ab-muted ab-small">{' · ' + label(p.state) + (p.ready ? ' · 已就绪' : ' · 未就绪')}</span>
          </div>
          <div className="ab-platform-caps">
            {Object.entries(p.caps || {}).filter(([, v]) => v).map(([k]) => (
              <span key={k} className="ab-platform-chip">{capLabel[k] || k}</span>
            ))}
          </div>
          <div className="ab-platform-actions">
            {p.platform === 'qq' ? <Btn small={true} onClick={() => go('connect')}>配置 QQ</Btn> : null}
            {p.platform === 'telegram' ? <Btn small={true} onClick={() => scrollTo('telegram')}>配置 Telegram</Btn> : null}
          </div>
        </div>
      ))}
    </div>
  ) : (
    <Empty
      icon="🛰️"
      title="还没有平台适配器"
      text="至少接一个平台她才能收到消息：QQ 在「QQ 会话 → 连接」里配网关，Telegram 在下面填 Bot Token。"
      action="去配 QQ"
      onAction={() => go('connect')}
    />
  )
  return (
    <div className="ab-grid">
      <Card title="平台连接" desc="所有平台的适配器和能力。QQ 的详细参数在「QQ 会话 → 连接」里配置；Telegram 直接在下方填写。">{items}</Card>
      <Card
        section="telegram"
        title="Telegram"
        desc="长轮询 Bot API，不需要公网端口。先在 @BotFather 创建 Bot，把 Token 填在这里。"
        right={<span className={cx('ab-badge', tg?.state === 'connected' && 'ok')}>{tg ? label(tg.state) : '未启用'}</span>}
      >
        <Row label="启用 Telegram">{f.sw('platforms.telegram.enabled')}</Row>
        <Row label="Bot API 地址" hint="默认 https://api.telegram.org；服务器访问不了 Telegram 时填可用反代">{f.text('platforms.telegram.apiBase', { placeholder: 'https://api.telegram.org' })}</Row>
        <Row label="Bot Token" hint="只保存在本机配置里">{f.secret('platforms.telegram.token', { savedText: '已保存', fallback: '123456:ABC...' })}</Row>
        <Row label="管理员 Telegram ID" hint="你的 Telegram 用户 ID，可先用 @userinfobot 查">{f.text('platforms.telegram.ownerQQ')}</Row>
        <Row label="私聊白名单" hint="允许私聊的 Telegram 用户 ID，一行一个">{f.list('platforms.telegram.allow.private', { placeholder: '每行一个用户 ID' })}</Row>
        <Row label="群白名单" hint="允许的 Telegram 群 ID，一行一个（群 ID 通常是负数）">{f.list('platforms.telegram.allow.groups', { placeholder: '每行一个群 ID' })}</Row>
      </Card>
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
