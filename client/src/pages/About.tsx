import React, { useState } from 'react'
import type { AurabotConfig, DraftSetter, PanelState } from '../types'
import { Btn, Card, Row, Seg } from '../components/Primitives'
import { MODULE_REPOS, PROJECT_REPO, UPSTREAM_REPO, errMsg, post } from '../lib/api'
import { setPath, type ToastFn } from '../lib/format'

interface UpdateCheckResult {
  ok?: boolean
  installKind?: string
  currentVersion?: string
  latestVersion?: string
  hasUpdate?: boolean
  notes?: string
  message?: string
  preservedLink?: boolean
  viaMirror?: boolean
}

export function About({ st, draft, setDraft, toast }: {
  st: PanelState
  draft?: AurabotConfig
  setDraft?: DraftSetter
  toast?: ToastFn
}) {
  const savedMirror = st?.config?.update?.mirror
  const activeMirror = draft?.update?.mirror || savedMirror || { mode: 'direct', customUrl: '' }
  const [mirrorLocal, setMirrorLocal] = useState(activeMirror)
  const [checking, setChecking] = useState(false)
  const [applying, setApplying] = useState(false)
  const [checkRes, setCheckRes] = useState<UpdateCheckResult | null>(null)
  const currentMirror = setDraft && draft ? (draft.update?.mirror || { mode: 'direct', customUrl: '' }) : mirrorLocal
  const updateMirror = (patch: { mode?: string; customUrl?: string }) => {
    const next = { mode: currentMirror.mode || 'direct', customUrl: currentMirror.customUrl || '', ...patch }
    setMirrorLocal(next)
    if (setDraft && draft) setDraft(setPath(draft, 'update.mirror', next))
  }
  const runCheck = async () => {
    setChecking(true)
    try {
      const r = await post<UpdateCheckResult>('/update/check', { mirror: currentMirror })
      setCheckRes(r)
      if (r.ok === false && r.message) toast?.(r.message, 'err')
    } catch (e: unknown) {
      const msg = errMsg(e)
      setCheckRes({ ok: false, message: msg })
      toast?.(msg, 'err')
    } finally {
      setChecking(false)
    }
  }
  const runApply = async () => {
    setApplying(true)
    try {
      const r = await post<UpdateCheckResult>('/update/apply', { mirror: currentMirror })
      setCheckRes(r)
      toast?.(r.message || (r.ok ? '更新完成' : '未能更新'), r.ok ? 'ok' : 'err')
    } catch (e: unknown) {
      const msg = errMsg(e)
      setCheckRes({ ok: false, message: msg })
      toast?.(msg, 'err')
    } finally {
      setApplying(false)
    }
  }
  const link = (label: string, href: string, button = false) => (
    <a href={href} className={button ? 'ab-link-btn' : undefined} target="_blank" rel="noreferrer">{label}</a>
  )
  const entry = (title: string, ...content: React.ReactNode[]) => (
    <div key={title}><dt>{title}</dt><dd>{content}</dd></div>
  )
  return (
    <div className="ab-grid">
      <Card className="ab-about-project" title="AuraBot for macOS" desc={'v' + st.version + ' · 面板 API v' + (st.apiVersion || '?')}>
        <p>由 Geng-zy 维护的 DeepSeek Harness 插件。心智核心管理大肥鱼的记忆、情绪和关系。Apple 芯片 Mac 上可通过 OneBot v11 接入 QQ，也可部署本地念头模型和生图模型。</p>
        <div className="ab-note">支持在此通过 GitHub Release 或加速镜像检查与安装更新；若当前以软链接（link）或 Git 仓库方式安装，会自动保护原目录不覆盖。也可继续在 DSH 插件管理器中更新。</div>
        <div className="ab-about-links">
          {link('项目仓库', PROJECT_REPO, true)}
          {link('用户手册', PROJECT_REPO + '/blob/main/docs/USER-MANUAL.md', true)}
          {link('发布记录', PROJECT_REPO + '/releases', true)}
          {link('提交改动', PROJECT_REPO + '/pulls', true)}
        </div>
      </Card>
      <Card
        fold="about-update"
        title="检查更新与 GitHub 镜像"
        desc="为国内网络环境提供 gh-proxy / ghfast / 自定义 HTTPS 镜像加速（同时服务社区模块下载），镜像不可用时自动回退 GitHub 直连。"
      >
        <Row label="下载源 / 镜像" hint="选择加速代理或保持 GitHub 直连">
          <Seg
            value={currentMirror.mode || 'direct'}
            onChange={(v) => updateMirror({ mode: v })}
            options={[
              { value: 'direct', label: '直连 GitHub' },
              { value: 'gh-proxy', label: 'gh-proxy' },
              { value: 'ghfast', label: 'ghfast' },
              { value: 'custom', label: '自定义' },
            ]}
          />
        </Row>
        {currentMirror.mode === 'custom' ? (
          <Row label="自定义镜像前缀" hint="必须以 https:// 开头，例如 https://mirror.example.com/">
            <input
              className="ab-input wide"
              value={currentMirror.customUrl || ''}
              placeholder="https://mirror.example.com/"
              onChange={(e) => updateMirror({ customUrl: e.target.value })}
            />
          </Row>
        ) : null}
        <div className="ab-flex ab-mt-3">
          <Btn small={true} disabled={checking || applying} onClick={runCheck}>
            {checking ? '正在检查…' : '检查新版本'}
          </Btn>
          <Btn small={true} kind="primary" disabled={checking || applying || checkRes?.hasUpdate === false} onClick={runApply}>
            {applying ? '正在更新…' : '一键更新'}
          </Btn>
        </div>
        {checkRes ? (
          <div className={checkRes.ok === false && !checkRes.preservedLink ? 'ab-note warn ab-mt-3' : 'ab-note ab-mt-3'}>
            {checkRes.message
              || (checkRes.hasUpdate
                ? `发现新版本 v${checkRes.latestVersion}（当前 v${checkRes.currentVersion}，安装方式：${checkRes.installKind || 'package'}）`
                : `当前已是最新版本 v${checkRes.currentVersion || st.version}`)}
          </div>
        ) : null}
      </Card>
      <div className="ab-grid ab-g2">
        <Card title="模块来源">
          <dl className="ab-about-origin">
            {entry('macOS 分支模块库', link(MODULE_REPOS.mac || '', 'https://github.com/' + (MODULE_REPOS.mac || '')))}
            {entry('上游模块库（只读参考）', link(MODULE_REPOS.upstream || '', 'https://github.com/' + (MODULE_REPOS.upstream || '')))}
          </dl>
        </Card>
        <Card title="来源与许可">
          <dl className="ab-about-origin">
            {entry('上游项目', link('aureth-labs/dsh-aurabot-qq', UPSTREAM_REPO), ' · ', link('上游贡献者', UPSTREAM_REPO + '/graphs/contributors'))}
            {entry('许可证', link('MIT（插件代码）', PROJECT_REPO + '/blob/main/LICENSE'), ' · ', link('素材和第三方署名', PROJECT_REPO + '/blob/main/THIRD-PARTY-NOTICES.md'))}
          </dl>
        </Card>
      </div>
    </div>
  )
}
