import React, { useEffect, useRef, useState } from 'react'
import { errMsg, get, post } from '../lib/api'
import { timeAgo, type ToastFn } from '../lib/format'
import type { AurabotConfig, BiliShotsResponse, BiliStatusResponse, DraftSetter, PanelState } from '../types'
import { Btn, Card, Row } from '../components/Primitives'
import { Empty, ErrorBlock, Skeleton } from '../components/StateViews'
import { notify, useField } from '../components/FormKit'
import { QrLoginCard } from '../components/QrLoginCard'

export function Bili({ st: _st, draft, setDraft, toast }: {
  st: PanelState
  draft: AurabotConfig
  setDraft: DraftSetter
  toast: ToastFn
}) {
  const f = useField(draft, setDraft)
  const [status, setStatus] = useState<BiliStatusResponse | null>(null)
  const [shots, setShots] = useState<BiliShotsResponse | null>(null)
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [loadErr, setLoadErr] = useState('')
  const mountedRef = useRef(true)
  const shotsSeqRef = useRef(0)

  const loadStatus = async (signal?: AbortSignal) => {
    try {
      const r = await get<BiliStatusResponse>('/bili/status', signal ? { signal } : {})
      if (r?.aborted || !mountedRef.current) return
      if (r && r.ok !== false) {
        setStatus(r)
        setLoadErr('')
      } else {
        setLoadErr(r?.message || '读取 Bilibili 状态失败')
      }
    } catch (e: unknown) {
      if (mountedRef.current) setLoadErr('连不上 Bilibili 模块：' + errMsg(e))
    }
  }

  const loadShots = async (targetPage = page, signal?: AbortSignal) => {
    const seq = ++shotsSeqRef.current
    try {
      const r = await get<BiliShotsResponse>(`/bili/shots?page=${targetPage}&pageSize=12`, signal ? { signal } : {})
      if (r?.aborted || !mountedRef.current || seq !== shotsSeqRef.current) return
      if (r && r.ok !== false) setShots(r)
    } catch {
      // 状态卡片已经报过错时不重复叠加
    }
  }

  const refreshAll = async (targetPage = page, signal?: AbortSignal) => {
    if (mountedRef.current) setBusy(true)
    try {
      await Promise.all([loadStatus(signal), loadShots(targetPage, signal)])
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    const ac = new AbortController()
    void refreshAll(1, ac.signal)
    return () => {
      mountedRef.current = false
      ac.abort()
    }
  }, [])

  const deleteShot = async (file: string) => {
    setBusy(true)
    try {
      const r = await post('/bili/shots/delete', { file })
      notify(toast, r)
      await refreshAll(page)
    } catch (e: unknown) {
      toast(errMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  const clearShots = async () => {
    setBusy(true)
    try {
      const r = await post('/bili/shots/delete', { clearAll: true })
      notify(toast, r)
      setPage(1)
      await refreshAll(1)
    } catch (e: unknown) {
      toast(errMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  const resumeAccount = async () => {
    setBusy(true)
    try {
      const r = await post('/bili/resume', {})
      notify(toast, r)
      await loadStatus()
    } catch (e: unknown) {
      toast(errMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  if (loadErr && !status) {
    return (
      <div className="ab-grid">
        <ErrorBlock
          title="读不到 Bilibili 状态"
          message={loadErr}
          hint="确认内置 bili 模块未被关闭。"
          onRetry={() => void refreshAll(page)}
        />
      </div>
    )
  }

  const acct = status?.account
  const userLabel = acct?.uname
    ? `${acct.uname}${acct.mid ? ` (UID ${acct.mid})` : ''}`
    : (acct?.mid ? `UID ${acct.mid}` : '')

  return (
    <div className="ab-grid">
      <Card
        section="bili-account"
        title="Bilibili 账号与扫码登录"
        desc="通过宿主统一 core.qr 状态机完成 B 站 Web 扫码；凭据仅以 0o600 落盘且绝不回传到前端，遇到 -101 或风控会自动暂停保护。"
        right={f.sw('bili.enabled', { label: '启用 Bilibili 模块' })}
      >
        {!status ? (
          <Skeleton kind="row" rows={2} label="正在读取 Bilibili 登录状态" />
        ) : (
          <div className="ab-grid">
            {acct?.paused ? (
              <div className="ab-note warn">
                <div className="ab-flex">
                  <span className="ab-small">{acct.pauseReason || '账号因鉴权失效或风控已自动暂停。'}</span>
                  <Btn small={true} disabled={busy} onClick={resumeAccount}>恢复状态</Btn>
                </div>
              </div>
            ) : null}
            <QrLoginCard
              startPath="/bili/qr/start"
              pollPath="/bili/qr/poll"
              cancelPath="/bili/qr/cancel"
              logoutPath="/bili/qr/logout"
              loggedIn={Boolean(acct?.loggedIn)}
              userLabel={userLabel}
              toast={toast}
              onLoggedIn={() => void loadStatus()}
              onLoggedOut={() => void loadStatus()}
            />
          </div>
        )}
      </Card>

      <Card
        section="bili-settings"
        title="解析、视觉与分享策略"
        desc="控制工具权限、群聊单队列防刷屏以及视频理解（video-understand）增强选项。改动后点击底部保存生效。"
      >
        <Row label="只允许管理员调用" hint="开启后群里或非管理员私聊不能主动调用 B 站检索与分享工具">
          {f.sw('bili.ownerOnly', { label: '只允许管理员调用' })}
        </Row>
        <Row label="允许在群聊分享" hint="关掉后仅可在私聊解析和分享 B 站视频">
          {f.sw('bili.allowGroups', { label: '允许在群聊分享' })}
        </Row>
        <Row label="群聊分享队列上限" hint="默认 1 条并发防刷屏（1–10），配合冷静期确保群消息秩序">
          {f.num('bili.groupQueueLimit', { min: 1, max: 10 })}
        </Row>
        <Row label="群分享冷却时间（秒）" hint="同一群两次自动分享之间的最短间隔（0–3600 秒）">
          {f.num('bili.shareThrottleSec', { min: 0, max: 3600 })}
        </Row>
        <Row label="解析官方字幕" hint="获取视频官方 CC / AI 字幕要点（自动兼容 WBI 接口）">
          {f.sw('bili.includeSubtitles', { label: '解析官方字幕' })}
        </Row>
        <Row label="附带热门弹幕" hint="抽取代表性弹幕样本，辅助模型把握视频梗点与节奏">
          {f.sw('bili.includeDanmaku', { label: '附带热门弹幕' })}
        </Row>
        <Row label="附带热门评论" hint="私聊解析与分享时补充精选高赞评论摘录">
          {f.sw('bili.includeComments', { label: '附带热门评论' })}
        </Row>
        <Row label="启用帧视觉理解" hint={status?.videoUnderstandReady ? '已连接 video-understand 管线，支持抽帧多模态摘要' : '未检测到 video-understand 模块时自动降级为元信息摘要'}>
          {f.sw('bili.visualUnderstand', { label: '启用帧视觉理解' })}
        </Row>
        <Row label="本地截图保留上限" hint="超出容量或过期 14 天将自动清理旧封面/截图，防止磁盘膨胀">
          {f.num('bili.galleryMaxEntries', { min: 8, max: 240 })}
        </Row>
        <Row label="失效/风控主动提醒" hint="遇到 -101 或风控暂停时给管理员发私聊提醒重新扫码">
          {f.sw('bili.pollPausedNotice', { label: '失效/风控主动提醒' })}
        </Row>
      </Card>

      <Card
        section="bili-gallery"
        title="B 站截图与封面相册"
        desc="每次解析/分享过的视频封面和抽帧截图按时间倒序保存在此，支持分页浏览与安全删除。"
        right={
          <div className="ab-flex">
            <span className="ab-upill">{`${status?.shotsCount ?? shots?.total ?? 0} / ${status?.maxEntries ?? 48} 张`}</span>
            <Btn small={true} kind="ghost" disabled={busy || !(shots?.items?.length)} onClick={clearShots}>清空相册</Btn>
          </div>
        }
      >
        {!shots ? (
          <Skeleton kind="row" rows={3} label="正在加载截图相册" />
        ) : !shots.items.length ? (
          <Empty
            icon="📺"
            title="还没有 B 站截图记录"
            text="在聊天里发一段 BV 号或 B 站链接让模型解析/分享后，视频封面与视觉分析截图会归档在这里。"
          />
        ) : (
          <div className="ab-grid">
            <div className="ab-shots">
              {shots.items.map((item) => (
                <div key={item.file} className="ab-shot">
                  <img
                    src={`/aurabot/api/bili/shot?file=${encodeURIComponent(item.file)}`}
                    alt={item.title || item.bvid}
                    loading="lazy"
                  />
                  <div className="cap">{`${item.title || item.bvid} · ${timeAgo(item.createdAt)}`}</div>
                  <div className="x">
                    <Btn small={true} kind="danger" title={`删除 ${item.title || item.bvid}`} disabled={busy} onClick={() => void deleteShot(item.file)}>删</Btn>
                  </div>
                </div>
              ))}
            </div>
            {shots.totalPages > 1 ? (
              <div className="ab-flex">
                <Btn
                  small={true}
                  disabled={busy || shots.page <= 1}
                  onClick={() => {
                    const next = Math.max(1, shots.page - 1)
                    setPage(next)
                    void loadShots(next)
                  }}
                >
                  上一页
                </Btn>
                <span className="ab-small ab-muted">{`第 ${shots.page} / ${shots.totalPages} 页`}</span>
                <Btn
                  small={true}
                  disabled={busy || shots.page >= shots.totalPages}
                  onClick={() => {
                    const next = Math.min(shots.totalPages, shots.page + 1)
                    setPage(next)
                    void loadShots(next)
                  }}
                >
                  下一页
                </Btn>
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  )
}
