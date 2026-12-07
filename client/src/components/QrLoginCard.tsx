import React, { useEffect, useState } from 'react'
import { clipboard, errMsg, post } from '../lib/api'
import { cx, type ToastFn } from '../lib/format'
import type { QrLoginPollResponse, QrLoginSessionSnapshot, QrLoginStartResponse } from '../types'
import { Btn } from './Primitives'

const STATUS_LABELS: Record<string, string> = {
  pending: '等待扫码',
  scanned: '已扫码，请在手机端确认',
  confirmed: '登录成功',
  expired: '二维码已过期',
  cancelled: '已取消扫码',
  error: '扫码异常',
}

export interface QrLoginCardProps {
  startPath: string
  pollPath: string
  cancelPath?: string
  logoutPath?: string
  loggedIn?: boolean
  userLabel?: string
  onLoggedIn?: () => void
  onLoggedOut?: () => void
  toast?: ToastFn
}

/**
 * 通用二维码扫码登录视图：封装发起、2s 自动轮询、取消与登出，供多平台连接页与 Bilibili 模块共用。
 */
export function QrLoginCard({
  startPath,
  pollPath,
  cancelPath,
  logoutPath,
  loggedIn = false,
  userLabel = '',
  onLoggedIn,
  onLoggedOut,
  toast,
}: QrLoginCardProps) {
  const [session, setSession] = useState<QrLoginSessionSnapshot | null>(null)
  const [busy, setBusy] = useState(false)

  const sessionId = session?.id || ''
  const sessionStatus = session?.status || ''
  const pollingActive = Boolean(sessionId && (sessionStatus === 'pending' || sessionStatus === 'scanned'))

  const runPoll = async (id: string) => {
    try {
      const r = await post<QrLoginPollResponse>(pollPath, { id })
      if (!r || r.ok === false) return
      if (r.session) setSession(r.session)
      if (r.session?.status === 'confirmed' || r.loggedIn) {
        toast?.('扫码登录成功', 'ok')
        onLoggedIn?.()
      }
    } catch {
      // 轮询期间网络抖动不弹窗刷屏
    }
  }

  useEffect(() => {
    if (!pollingActive || !sessionId) return undefined
    const timer = setInterval(() => {
      void runPoll(sessionId)
    }, 2000)
    return () => clearInterval(timer)
  }, [pollingActive, sessionId, pollPath])

  const startQr = async () => {
    setBusy(true)
    try {
      const r = await post<QrLoginStartResponse>(startPath, {})
      if (!r?.ok || !r.session) {
        toast?.(r?.message || '获取登录二维码失败', 'err')
        return
      }
      setSession(r.session)
    } catch (e: unknown) {
      toast?.('获取二维码失败：' + errMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  const cancelQr = async () => {
    if (!session?.id || !cancelPath) {
      setSession(null)
      return
    }
    setBusy(true)
    try {
      const r = await post<QrLoginPollResponse>(cancelPath, { id: session.id })
      if (r?.session) setSession(r.session)
      else setSession(null)
    } catch (e: unknown) {
      toast?.(errMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  const doLogout = async () => {
    if (!logoutPath) return
    setBusy(true)
    try {
      const r = await post(logoutPath, {})
      if (r?.ok === false) toast?.(r.message || '退出登录失败', 'err')
      else {
        setSession(null)
        toast?.(r?.message || '已退出登录并清除本地凭据', 'ok')
        onLoggedOut?.()
      }
    } catch (e: unknown) {
      toast?.(errMsg(e), 'err')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ab-grid">
      <div className="ab-flex">
        <span className={cx('ab-badge', loggedIn ? 'ok' : 'dim')}>
          {loggedIn ? `已登录${userLabel ? ` · ${userLabel}` : ''}` : '未登录'}
        </span>
        <Btn small={true} kind="primary" disabled={busy} onClick={startQr}>
          {busy ? '请稍候…' : (session ? '刷新二维码' : (loggedIn ? '重新扫码覆盖' : '生成登录二维码'))}
        </Btn>
        {pollingActive ? (
          <Btn small={true} disabled={busy} onClick={() => void runPoll(sessionId)}>立即检查</Btn>
        ) : null}
        {pollingActive && cancelPath ? (
          <Btn small={true} kind="ghost" disabled={busy} onClick={cancelQr}>取消</Btn>
        ) : null}
        {loggedIn && logoutPath ? (
          <Btn small={true} kind="ghost" disabled={busy} onClick={doLogout}>退出并清除凭据</Btn>
        ) : null}
      </div>

      {session ? (
        <div className="ab-note ab-qr-box" aria-live="polite">
          {session.qrDataUrl ? (
            <img className="ab-qr-img" src={session.qrDataUrl} alt="扫码登录二维码" />
          ) : null}
          <div className="ab-grid">
            <div className="ab-flex">
              <span className="ab-upill">{STATUS_LABELS[session.status] || session.status}</span>
              {session.message ? <span className="ab-small">{session.message}</span> : null}
            </div>
            {session.url ? (
              <div className="ab-flex">
                <span className="ab-small ab-muted">{session.url}</span>
                <Btn small={true} kind="ghost" onClick={() => { void clipboard(session.url).then(() => toast?.('授权链接已复制', 'ok')) }}>复制链接</Btn>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
