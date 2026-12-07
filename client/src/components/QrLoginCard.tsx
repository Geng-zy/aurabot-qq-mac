import React, { useEffect, useRef, useState } from 'react'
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
  const mountedRef = useRef(true)
  const activeSessionIdRef = useRef('')
  const inFlightRef = useRef(false)

  const sessionId = session?.id || ''
  const sessionStatus = session?.status || ''
  const pollingActive = Boolean(sessionId && (sessionStatus === 'pending' || sessionStatus === 'scanned'))

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    activeSessionIdRef.current = sessionId
  }, [sessionId])

  const runPoll = async (id: string, signal?: AbortSignal) => {
    if (!id || inFlightRef.current || !mountedRef.current || signal?.aborted) return
    inFlightRef.current = true
    try {
      const r = await post<QrLoginPollResponse>(pollPath, { id }, { signal })
      if (!mountedRef.current || signal?.aborted || r?.aborted || activeSessionIdRef.current !== id) return
      if (!r || r.ok === false) return
      if (r.session) setSession(r.session)
      if (r.session?.status === 'confirmed' || r.loggedIn) {
        toast?.('扫码登录成功', 'ok')
        onLoggedIn?.()
      }
    } catch {
      // 轮询期间网络抖动不弹窗刷屏
    } finally {
      inFlightRef.current = false
    }
  }

  useEffect(() => {
    if (!pollingActive || !sessionId) return undefined
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = setInterval(() => {
      void runPoll(sessionId, controller?.signal)
    }, 2000)
    return () => { clearInterval(timer); controller?.abort() }
  }, [pollingActive, sessionId, pollPath])

  const startQr = async () => {
    setBusy(true)
    activeSessionIdRef.current = ''
    try {
      const r = await post<QrLoginStartResponse>(startPath, {})
      if (!mountedRef.current) return
      if (!r?.ok || !r.session) {
        toast?.(r?.message || '获取登录二维码失败', 'err')
        return
      }
      activeSessionIdRef.current = r.session.id || ''
      setSession(r.session)
    } catch (e: unknown) {
      if (mountedRef.current) toast?.('获取二维码失败：' + errMsg(e), 'err')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const cancelQr = async () => {
    if (!session?.id || !cancelPath) {
      activeSessionIdRef.current = ''
      setSession(null)
      return
    }
    const targetId = session.id
    setBusy(true)
    activeSessionIdRef.current = ''
    try {
      const r = await post<QrLoginPollResponse>(cancelPath, { id: targetId })
      if (!mountedRef.current) return
      if (r?.session) setSession(r.session)
      else setSession(null)
    } catch (e: unknown) {
      if (mountedRef.current) toast?.(errMsg(e), 'err')
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const doLogout = async () => {
    if (!logoutPath) return
    setBusy(true)
    activeSessionIdRef.current = ''
    try {
      const r = await post(logoutPath, {})
      if (!mountedRef.current) return
      if (r?.ok === false) toast?.(r.message || '退出登录失败', 'err')
      else {
        setSession(null)
        toast?.(r?.message || '已退出登录并清除本地凭据', 'ok')
        onLoggedOut?.()
      }
    } catch (e: unknown) {
      if (mountedRef.current) toast?.(errMsg(e), 'err')
    } finally {
      if (mountedRef.current) setBusy(false)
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
                <span className="ab-small ab-muted ab-flex-1 ab-qr-url">{session.url}</span>
                <Btn
                  small={true}
                  kind="ghost"
                  onClick={() => {
                    void clipboard(session.url)
                      .then((ok) => toast?.(ok === false ? '复制失败，请手动复制' : '授权链接已复制', ok === false ? 'err' : 'ok'))
                      .catch((e: unknown) => toast?.(errMsg(e), 'err'))
                  }}
                >
                  复制链接
                </Btn>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
