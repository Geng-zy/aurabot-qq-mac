import React, { Fragment, useEffect, useId, useRef, useState } from 'react'
import { errMsg } from '../lib/api'
import type { ToastFn } from '../lib/format'
import {
  AUTH_LABELS, PLATFORM_CATALOG, STATE_LABELS, webhookEndpointUrl,
  type PlatformCatalogItem,
} from '../lib/platforms'
import { primitives } from '../lib/primitives'
import type { KithConfig, ChannelStatus, GoFn, OnebotDiagnoseResponse } from '../types'
import { useField } from './FormKit'
import { Btn, Card, Row } from './Primitives'
import { QrLoginCard } from './QrLoginCard'

export function renderStateBadge(state: string): React.ReactElement {
  const tone = state === 'connected' ? 'ok' : state === 'error' ? 'err' : state === 'paused' || state === 'connecting' ? 'warn' : 'dim'
  const cls = 'ab-badge ' + tone
  return <span className={cls}>{STATE_LABELS[state] || state || '未启用'}</span>
}

function WebhookCopyRow({ platformId, hint, toast }: { platformId: string; hint: string; toast?: ToastFn }) {
  const url = webhookEndpointUrl(platformId)
  const copyUrl = async () => {
    try {
      const writeClip = primitives().writeClipboard
      if (typeof writeClip === 'function') await writeClip(url)
      else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) await navigator.clipboard.writeText(url)
      else throw new Error('当前环境不支持剪贴板写入')
      toast?.('回调地址已复制', 'ok')
    } catch (error: unknown) {
      toast?.('复制失败：' + errMsg(error), 'err')
    }
  }
  return (
    <Row label="Webhook 回调地址" hint={hint}>
      <div className="ab-copy-url">
        <code>{url}</code>
        <Btn small={true} onClick={copyUrl}>复制</Btn>
      </div>
    </Row>
  )
}

function PlatformAccessRows({
  basePath,
  f,
  ownerLabel = '管理员账号 ID',
  ownerHint,
  privateHint = '允许私聊对话的账号 ID，每行一个（留空则仅管理员或按策略处理）',
  groupHint = '允许互动的群组 / 会话 ID，每行一个',
}: {
  basePath: string
  f: ReturnType<typeof useField>
  ownerLabel?: string
  ownerHint?: string
  privateHint?: string
  groupHint?: string
}) {
  return (
    <Fragment>
      <Row label={ownerLabel} hint={ownerHint}>
        {f.text(`${basePath}.ownerId`, { placeholder: '管理员在该平台的账号 ID' })}
      </Row>
      <Row label="私聊白名单" hint={privateHint}>
        {f.list(`${basePath}.allow.private`, { placeholder: '每行一个账号 ID' })}
      </Row>
      <Row label="群白名单" hint={groupHint}>
        {f.list(`${basePath}.allow.groups`, { placeholder: '每行一个群 ID' })}
      </Row>
    </Fragment>
  )
}

export function PlatformPickerDialog({
  open,
  available,
  onClose,
  onPick,
}: {
  open: boolean
  available: PlatformCatalogItem[]
  onClose: () => void
  onPick: (id: string) => void
}) {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const restoreFocusRef = useRef<HTMLElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const titleId = useId()
  const [query, setQuery] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setQuery('')
      if (typeof dialog.showModal === 'function' && !dialog.open) {
        try { dialog.showModal() } catch {}
      } else if (!dialog.open) {
        dialog.setAttribute('open', '')
      }
      requestAnimationFrame(() => searchRef.current?.focus())
      return () => {
        if (typeof dialog.close === 'function' && dialog.open) {
          try { dialog.close() } catch {}
        } else {
          dialog.removeAttribute('open')
        }
        restoreFocusRef.current?.focus?.()
        restoreFocusRef.current = null
      }
    }
    if (typeof dialog.close === 'function' && dialog.open) {
      try { dialog.close() } catch {}
    } else {
      dialog.removeAttribute('open')
    }
    return undefined
  }, [open])

  if (!open) return null

  const kw = query.trim().toLowerCase()
  const filtered = kw
    ? available.filter((p) => [p.label, p.id, p.badge, p.description, p.search].join(' ').toLowerCase().includes(kw))
    : available

  return (
    <dialog
      ref={dialogRef}
      className="ab-plat-dialog"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        }
      }}
      onPointerDown={(e) => {
        const rect = e.currentTarget.getBoundingClientRect()
        pressedOutsideRef.current = e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom
      }}
      onPointerUp={(e) => {
        if (!pressedOutsideRef.current) return
        pressedOutsideRef.current = false
        const rect = e.currentTarget.getBoundingClientRect()
        if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
          onClose()
        }
      }}
    >
      <div className="ab-plat-dialog-head">
        <div>
          <h2 id={titleId} className="ab-confirm-title">添加消息平台</h2>
          <p className="ab-small ab-muted">选择要接入的平台，保存配置后会自动出现在左侧栏「平台」导航与概览中。</p>
        </div>
        <Btn small={true} kind="ghost" onClick={onClose}>关闭</Btn>
      </div>
      <div className="ab-plat-dialog-search">
        <input
          ref={searchRef}
          className="ab-input ab-flex-1"
          type="search"
          aria-label="筛选可添加的平台"
          placeholder={`搜索可添加平台（剩余 ${available.length} / ${PLATFORM_CATALOG.length} 个）…`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {available.length === 0 ? (
        <div className="ab-note">8 个内置平台已全部接入，可以直接在左侧栏或平台总览进入配置。</div>
      ) : filtered.length === 0 ? (
        <div className="ab-finder-empty">没有匹配「{query}」的未接入平台</div>
      ) : (
        <div className="ab-plat-picker-grid">
          {filtered.map((item) => (
            <button
              key={item.id}
              type="button"
              className="ab-plat-pick"
              onClick={() => onPick(item.id)}
            >
              <div className="ab-plat-pick-head">
                <b>{item.label}</b>
                <span className="ab-upill">{AUTH_LABELS[item.authType || ''] || item.badge}</span>
              </div>
              <p className="ab-small ab-muted ab-plat-pick-desc">{item.description}</p>
              <div className="ab-platform-caps">
                {item.capPreview.map((cap) => (
                  <span key={cap} className="ab-platform-chip">{cap}</span>
                ))}
              </div>
            </button>
          ))}
        </div>
      )}
    </dialog>
  )
}

export function PlatformCredentialCard({
  platformId,
  meta,
  channel,
  draft,
  f,
  go,
  toast,
  reload,
}: {
  platformId: string
  meta: PlatformCatalogItem
  channel?: ChannelStatus
  draft: KithConfig
  f: ReturnType<typeof useField>
  go: GoFn
  toast: ToastFn
  reload: () => void
}) {
  const state = channel?.state || ''
  const platDraft = (draft.platforms?.[platformId] || {}) as Record<string, unknown>

  if (platformId === 'telegram') {
    return (
      <Card section="telegram" title="Telegram 连接配置" desc={meta.description} right={renderStateBadge(state)}>
        <Row label="启用 Telegram">{f.sw('platforms.telegram.enabled', { label: '启用 Telegram' })}</Row>
        <Row label="Bot API 地址" hint="默认 https://api.telegram.org；直连受限时可填反代">
          {f.text('platforms.telegram.apiBase', { placeholder: 'https://api.telegram.org' })}
        </Row>
        <Row label="Bot Token" hint="来自 @BotFather，仅保存在本机配置">
          {f.secret('platforms.telegram.token', { savedText: '已保存', fallback: '123456:ABC...' })}
        </Row>
        <PlatformAccessRows basePath="platforms.telegram" f={f} ownerLabel="管理员 Telegram ID" ownerHint="你的 Telegram 数字 ID，可用 @userinfobot 查询" />
      </Card>
    )
  }

  if (platformId === 'feishu') {
    const mode = String(platDraft.mode || 'ws')
    return (
      <Card section="feishu" title="飞书 / Lark 连接配置" desc={meta.description} right={renderStateBadge(state)}>
        <Row label="启用飞书 / Lark">{f.sw('platforms.feishu.enabled', { label: '启用飞书' })}</Row>
        <Row label="接入模式" hint="长连接无需公网 IP 与域名；Webhook 需开启独立路由防重放与加密">
          {f.select('platforms.feishu.mode', [
            { value: 'ws', label: 'WebSocket 长连接（推荐）' },
            { value: 'webhook', label: '加密 Webhook 事件回调' },
          ], { defaultValue: 'ws' })}
        </Row>
        <Row label="服务区域" hint="国内团队选飞书，海外版选 Lark">
          {f.select('platforms.feishu.domain', [
            { value: 'feishu', label: '飞书（open.feishu.cn）' },
            { value: 'lark', label: 'Lark（open.larksuite.com）' },
          ], { defaultValue: 'feishu' })}
        </Row>
        <Row label="App ID" hint="飞书开放平台应用凭证 Cli_xxxx">{f.text('platforms.feishu.appId', { placeholder: 'cli_...' })}</Row>
        <Row label="App Secret" hint="仅保存在本机配置">
          {f.secret('platforms.feishu.appSecret', { savedText: '已保存' })}
        </Row>
        {mode === 'webhook' ? (
          <Fragment>
            <WebhookCopyRow platformId="feishu" hint="填入飞书开发者后台事件订阅请求地址（Fail-Closed 隔离路由）" toast={toast} />
            <Row label="Encrypt Key" hint="事件推送 AES-256-CBC 解密密钥">
              {f.secret('platforms.feishu.encryptKey', { savedText: '已保存' })}
            </Row>
            <Row label="Verification Token" hint="事件校验 Verification Token">
              {f.secret('platforms.feishu.verificationToken', { savedText: '已保存' })}
            </Row>
          </Fragment>
        ) : null}
        <PlatformAccessRows basePath="platforms.feishu" f={f} ownerLabel="管理员 OpenID / UserID" ownerHint="飞书开放平台的用户 open_id（ou_...）" />
      </Card>
    )
  }

  if (platformId === 'qqbot') {
    const mode = String(platDraft.mode || 'ws')
    return (
      <Card section="qqbot" title="QQ 官方 Bot 连接配置" desc={meta.description} right={renderStateBadge(state)}>
        <Row label="启用 QQ 官方 Bot">{f.sw('platforms.qqbot.enabled', { label: '启用 QQ 官方 Bot' })}</Row>
        <Row label="接入模式" hint="WebSocket Gateway 会自动维护鉴权与心跳；Webhook 强制 Ed25519 签名验证">
          {f.select('platforms.qqbot.mode', [
            { value: 'ws', label: 'WebSocket Gateway（推荐）' },
            { value: 'webhook', label: 'Ed25519 Webhook 回调' },
          ], { defaultValue: 'ws' })}
        </Row>
        <Row label="沙箱环境" hint="开发联调期开启沙箱接口（sandbox.api.sgroup.qq.com）">
          {f.sw('platforms.qqbot.sandbox', { label: '使用沙箱环境' })}
        </Row>
        <Row label="AppID" hint="QQ 开放平台机器人 AppID">{f.text('platforms.qqbot.appId', { placeholder: '102...' })}</Row>
        <Row label="ClientSecret" hint="用于获取 AppAccessToken 及计算 Ed25519 回调验签种子">
          {f.secret('platforms.qqbot.clientSecret', { savedText: '已保存' })}
        </Row>
        {mode === 'webhook' ? (
          <WebhookCopyRow platformId="qqbot" hint="填入 QQ 开放平台 Webhook 回调地址，自动响应 op=13 地址校验" toast={toast} />
        ) : null}
        <PlatformAccessRows basePath="platforms.qqbot" f={f} ownerLabel="管理员 OpenID" ownerHint="C2C / 群内交互产生的 openid" />
      </Card>
    )
  }

  if (platformId === 'dingtalk') {
    const mode = String(platDraft.mode || 'stream')
    return (
      <Card section="dingtalk" title="钉钉连接配置" desc={meta.description} right={renderStateBadge(state)}>
        <Row label="启用钉钉">{f.sw('platforms.dingtalk.enabled', { label: '启用钉钉' })}</Row>
        <Row label="接入模式" hint="Stream Mode 无需公网域名；Webhook 使用 HMAC-SHA256 防重放验签">
          {f.select('platforms.dingtalk.mode', [
            { value: 'stream', label: 'Stream Mode 长连接（推荐）' },
            { value: 'webhook', label: '加签 Webhook 回调' },
          ], { defaultValue: 'stream' })}
        </Row>
        <Row label="Client ID / AppKey">{f.text('platforms.dingtalk.clientId', { placeholder: 'ding...' })}</Row>
        <Row label="Client Secret / AppSecret">{f.secret('platforms.dingtalk.clientSecret', { savedText: '已保存' })}</Row>
        <Row label="RobotCode" hint="可选，若未填默认复用 Client ID（用于 OpenAPI 主动兜底发信）">
          {f.text('platforms.dingtalk.robotCode', { placeholder: '默认同 Client ID' })}
        </Row>
        {mode === 'webhook' ? (
          <WebhookCopyRow platformId="dingtalk" hint="填入钉钉机器人消息接收地址，自动校对 timestamp ±5 分钟与 sign" toast={toast} />
        ) : null}
        <PlatformAccessRows basePath="platforms.dingtalk" f={f} ownerLabel="管理员 StaffID / UnionID" />
      </Card>
    )
  }

  if (platformId === 'wecom') {
    const mode = String(platDraft.mode || 'webhook')
    return (
      <Card section="wecom" title="企业微信连接配置" desc={meta.description} right={renderStateBadge(state)}>
        <Row label="启用企业微信">{f.sw('platforms.wecom.enabled', { label: '启用企业微信' })}</Row>
        <Row label="接入模式" hint="官方默认加密 XML Webhook；自建中继可选 WebSocket">
          {f.select('platforms.wecom.mode', [
            { value: 'webhook', label: 'AES-256-CBC 加密 Webhook（推荐）' },
            { value: 'ws', label: 'WebSocket 中继桥接' },
          ], { defaultValue: 'webhook' })}
        </Row>
        <Row label="企业 ID（CorpID）">{f.text('platforms.wecom.corpId', { placeholder: 'ww...' })}</Row>
        <Row label="应用 AgentID">{f.text('platforms.wecom.agentId', { placeholder: '1000002' })}</Row>
        <Row label="应用 Secret">{f.secret('platforms.wecom.secret', { savedText: '已保存' })}</Row>
        {mode === 'webhook' ? (
          <Fragment>
            <WebhookCopyRow platformId="wecom" hint="填入企业微信接收消息 URL（同时支持 GET echostr 核验与 POST XML 解密）" toast={toast} />
            <Row label="回调 Token">{f.secret('platforms.wecom.token', { savedText: '已保存' })}</Row>
            <Row label="EncodingAESKey" hint="企业微信后台生成的 43 位随机字符">
              {f.secret('platforms.wecom.encodingAesKey', { savedText: '已保存' })}
            </Row>
          </Fragment>
        ) : (
          <Row label="WebSocket 中继地址">{f.text('platforms.wecom.wsUrl', { size: 'wide', placeholder: 'wss://...' })}</Row>
        )}
        <PlatformAccessRows basePath="platforms.wecom" f={f} ownerLabel="管理员企业微信 UserID" />
      </Card>
    )
  }

  if (platformId === 'wechat-clawbot') {
    return (
      <Fragment>
        <Card section="wechat-clawbot" title="微信 ClawBot 扫码授权" desc={meta.description} right={renderStateBadge(state)}>
          <Row label="启用微信 ClawBot">{f.sw('platforms.wechat-clawbot.enabled', { label: '启用微信 ClawBot' })}</Row>
          <Row label="扫码登录" hint="通过统一 core.qr 管理二维码状态，本机凭据以 0o600 隔离保存">
            <QrLoginCard
              startPath={meta.qrRoutes?.startPath || '/platforms/wechat-clawbot/qr/start'}
              pollPath={meta.qrRoutes?.pollPath || '/platforms/wechat-clawbot/qr/poll'}
              cancelPath={meta.qrRoutes?.cancelPath || '/platforms/wechat-clawbot/qr/cancel'}
              logoutPath={meta.qrRoutes?.logoutPath || '/platforms/wechat-clawbot/qr/logout'}
              loggedIn={Boolean(channel?.ready && (channel?.login || state === 'connected'))}
              userLabel={channel?.login?.nickname || channel?.login?.username || channel?.login?.uin || ''}
              toast={toast}
              onLoggedIn={reload}
              onLoggedOut={reload}
            />
          </Row>
          <div className="ab-note">
            <span>微信语音采用 SILK 编码：若本机未安装 FFmpeg 将自动附带提示或降级为文本识别，需要音频转码可前往</span>
            <Btn small={true} kind="ghost" onClick={() => go('runtime', { subTab: 'local', section: 'local-ffmpeg' })}>检查 FFmpeg 工具</Btn>
          </div>
          <Row label="iLink 接口基址" hint="默认 https://ilinkai.weixin.qq.com">
            {f.text('platforms.wechat-clawbot.apiBase', { placeholder: 'https://ilinkai.weixin.qq.com' })}
          </Row>
          <Row label="Bot 类型参数" hint="默认 3">{f.text('platforms.wechat-clawbot.botType', { placeholder: '3' })}</Row>
          <PlatformAccessRows basePath="platforms.wechat-clawbot" f={f} ownerLabel="管理员微信号 ID" />
        </Card>
      </Fragment>
    )
  }

  const mode = String(platDraft.mode || 'ws')
  return (
    <Card section={platformId} title="通用 Bridge 连接配置" desc={meta.description} right={renderStateBadge(state)}>
      <Row label="启用通用 Bridge">{f.sw('platforms.bridge.enabled', { label: '启用通用 Bridge' })}</Row>
      <Row label="传输方式" hint="WS 客户端全双工，或 HMAC-SHA256 Webhook + 出站 POST">
        {f.select('platforms.bridge.mode', [
          { value: 'ws', label: '出站 WebSocket 客户端' },
          { value: 'webhook', label: 'HMAC Webhook + HTTP POST' },
        ], { defaultValue: 'ws' })}
      </Row>
      {mode === 'ws' ? (
        <Row label="WebSocket 地址" hint="Kith 作为客户端主动连接的外部网关地址">
          {f.text('platforms.bridge.wsUrl', { size: 'wide', placeholder: 'ws://127.0.0.1:8787/ws' })}
        </Row>
      ) : (
        <Fragment>
          <WebhookCopyRow platformId="bridge" hint="入站事件需带 X-Bridge-Timestamp 与 X-Bridge-Signature: sha256=..." toast={toast} />
          <Row label="出站 HTTP POST 地址" hint="Kith 回复消息时主动投递的外部网关 URL">
            {f.text('platforms.bridge.httpPostUrl', { size: 'wide', placeholder: 'http://127.0.0.1:8787/send' })}
          </Row>
          <Row label="Webhook 签名密钥" hint="用于校验 X-Bridge-Signature HMAC-SHA256（±5 分钟防重放）">
            {f.secret('platforms.bridge.webhookSecret', { savedText: '已保存' })}
          </Row>
        </Fragment>
      )}
      <Row label="访问令牌 AccessToken" hint="可选，自动附带于 WS Authorization / POST Bearer 头">
        {f.secret('platforms.bridge.accessToken', { savedText: '已保存' })}
      </Row>
      <PlatformAccessRows basePath="platforms.bridge" f={f} ownerLabel="管理员账号 ID" />
    </Card>
  )
}

export type OnebotDiagState = OnebotDiagnoseResponse | null
