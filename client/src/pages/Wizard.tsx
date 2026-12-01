import React, { useState } from 'react'
import { notify, useField } from '../components/FormKit'
import { Btn, Choices, Row } from '../components/Primitives'
import { exPath, get, post } from '../lib/api'
import { type ToastFn } from '../lib/format'
import { Backup } from './Backup'
import { OneBotFields } from './Platforms'

const WIZ_STEPS = ['你们的 QQ 号', '接 QQ 网关', '连上机器人号', '完成']

export function Wizard({ st, draft, setDraft, save, toast, reload, onClose }: {
  st: any
  draft: any
  setDraft: (v: any) => void
  save: (body?: any, immediate?: boolean) => Promise<boolean>
  toast: ToastFn
  reload: () => void
  onClose?: () => void
}) {
  const [step, setStep] = useState(() => {
    try { return Number(localStorage.getItem('aurabot.wiz') || 0) } catch { return 0 }
  })
  const go = (i: number) => {
    setStep(i)
    try { localStorage.setItem('aurabot.wiz', String(i)) } catch {}
  }
  const f = useField(draft, setDraft)
  const conn = st.onebot.state === 'connected'
  const login = st.onebot.login
  const [live, setLive] = useState<'dry' | 'live'>('dry')
  const botQQ = draft.platforms?.qq?.botQQ || draft.botQQ
  const ownerQQ = draft.platforms?.qq?.ownerQQ || draft.ownerQQ
  const qqOk = /^\d{5,11}$/.test(botQQ || '') && /^\d{5,11}$/.test(ownerQQ || '') && botQQ !== ownerQQ
  const verified = conn && login && String(login.uin) === String(st.config.botQQ) && !st.onebot.problem
  const canNext = [
    qqOk,
    Boolean(draft.platforms?.qq?.wsUrl || st.config.platforms?.qq?.wsUrl || draft.snowluma?.wsUrl || st.config.snowluma?.wsUrl),
    verified,
    true,
  ][step]
  const next = async () => {
    if ((step === 0 || step === 1) && !(await save({ ...draft, enabled: true }))) return
    go(Math.min(step + 1, WIZ_STEPS.length - 1))
    reload()
  }
  const useExisting = async () => {
    const r = await post('/setup/done', { existingConnection: true })
    notify(toast, r)
    if (r.ok) {
      try { localStorage.removeItem('aurabot.wiz') } catch {}
      reload()
      onClose?.()
    }
  }
  const body = [
    <div key="qq">
      <p className="ab-desc">大肥鱼需要一个自己的 QQ 号（机器人号），还要知道谁是ta的管理员。</p>
      <Row label="机器人 QQ 号" hint="强烈建议用小号：非官方 QQ 工具有被限制的风险">
        {f.text('platforms.qq.botQQ', { placeholder: '例如 123456789' })}
      </Row>
      <Row label="你的 QQ 号（管理员）" hint="群管、操作电脑这些只听管理员的">
        {f.text('platforms.qq.ownerQQ', { placeholder: '你的大号' })}
      </Row>
      <Row label="ta怎么称呼你">{f.text('ownerName', { placeholder: '管理员' })}</Row>
      <Row
        label="工作区文件夹"
        hint={'ta在 QQ 会话里读写文件的地方，想放在别处就填完整路径，比如 ' + exPath('Aurabot/qq-chats') + '。填完整路径，留空用默认位置。以后想换，在「连接」页能搬。聊天记录和记忆在用户目录的 .dsh 里，不在这个文件夹'}
      >
        {f.text('platforms.qq.workspaceDir', { size: 'wide', placeholder: st.config.platforms?.qq?.workspaceDir || st.workspaceDir || '' })}
      </Row>
      {(draft.platforms?.qq?.botQQ || draft.botQQ) && (draft.platforms?.qq?.ownerQQ || draft.ownerQQ) && (draft.platforms?.qq?.botQQ || draft.botQQ) === (draft.platforms?.qq?.ownerQQ || draft.ownerQQ) ? (
        <div className="ab-note err">机器人号和管理员号不能是同一个。</div>
      ) : null}
    </div>,
    <div key="gw">
      <p className="ab-desc">
        SnowLuma 没有 macOS 版：在 OrbStack（或 Docker Desktop）里用它官方的 docker-compose.yml 跑起来，打开它的远程桌面登录机器人号，再把 OneBot 的正向 WebSocket 地址（一般是 ws://127.0.0.1:3001）和令牌填在下面。NapCat、LLOneBot、Lagrange 等任何 OneBot v11 实现也可以。插件只连接，不会启动或注入任何东西。
      </p>
      <OneBotFields draft={draft} f={f} />
    </div>,
    <div key="conn">
      <p className="ab-desc">
        {'确认你的 OneBot 服务登录的是机器人号 ' + (st.config.botQQ || '') + '，然后点「连接」。插件连上后会先核对登录的号，不是机器人号就断开。'}
      </p>
      <div className="ab-flex">
        <Btn kind="primary" small={true} onClick={async () => { const r = await post('/onebot/reconnect'); notify(toast, r); reload() }}>连接</Btn>
        <Btn small={true} onClick={async () => { const r = await get('/onebot/test'); toast(r.message) }}>测试连接</Btn>
      </div>
      {conn && login ? (
        <div className="ab-note" style={{ marginTop: 10 }}>
          {login.uin === st.config.botQQ
            ? '✓ 连上了：' + login.nickname + '（' + login.uin + '）'
            : '⚠ 连上的是 ' + login.uin + '，不是机器人号'}
        </div>
      ) : (
        <div className="ab-muted ab-small" style={{ marginTop: 10 }}>点「连接」后稍等几秒，连上了这里会显示。</div>
      )}
    </div>,
    <div key="done">
      <p className="ab-desc">都准备好了！最后选一下ta怎么上线：</p>
      <Choices
        value={live}
        onChange={(v) => setLive(v as 'dry' | 'live')}
        options={[
          { value: 'dry', label: '先试运行', desc: 'ta会照常思考，但只写进日志、不真的发出去。看几条没问题再在右上角关掉试运行' },
          { value: 'live', label: '直接上线', desc: '马上开始真的回 QQ 消息' },
        ]}
      />
      <div className="ab-flex" style={{ marginTop: 12 }}>
        <Btn
          small={true}
          onClick={async () => {
            await save({ ...draft, enabled: true, dryRun: false })
            const r = await post('/test-send')
            toast(r.message)
            await save({ ...draft, enabled: true, dryRun: live === 'dry' })
          }}
        >
          给我发一条自测消息
        </Btn>
      </div>
    </div>,
  ][step]
  return (
    <div className="ab-card" style={{ padding: '20px 22px' }}>
      <div className="ab-flex" style={{ marginBottom: 6 }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>设置向导</h3>
        <span className="ab-muted ab-small">{'第 ' + (step + 1) + ' / ' + WIZ_STEPS.length + ' 步 · ' + WIZ_STEPS[step]}</span>
        <div className="ab-spacer" />
        {st.config.setupDone && onClose ? <Btn small={true} kind="ghost" onClick={onClose}>关闭向导</Btn> : null}
      </div>
      {!st.config.setupDone ? (
        <details style={{ marginTop: 10 }}>
          <summary className="ab-small">换电脑了？从备份恢复</summary>
          <div style={{ marginTop: 10 }}><Backup toast={toast} /></div>
        </details>
      ) : null}
      <div className="ab-wiz-bar">
        {WIZ_STEPS.map((s, i) => (
          <button
            key={s}
            type="button"
            className={['seg', i < step ? 'done' : '', i === step ? 'on' : ''].filter(Boolean).join(' ')}
            onClick={() => i <= step && go(i)}
            title={s}
          >
            <span>{s}</span>
          </button>
        ))}
      </div>
      {verified && !st.config.setupDone ? (
        <div className="ab-note" style={{ marginTop: 12 }}>
          机器人号已经连接并核对通过。{' '}
          <Btn small={true} onClick={useExisting}>使用现有连接，进入面板</Btn>
        </div>
      ) : null}
      <div style={{ minHeight: 220, marginTop: 14 }}>{body}</div>
      <div className="ab-flex" style={{ marginTop: 16, borderTop: '1px solid var(--ab-line)', paddingTop: 12 }}>
        {step > 0 ? <Btn kind="ghost" onClick={() => go(step - 1)}>上一步</Btn> : null}
        <div className="ab-spacer" />
        {step < WIZ_STEPS.length - 1 ? (
          <Btn kind="primary" disabled={!canNext} onClick={next}>下一步</Btn>
        ) : (
          <Btn
            kind="primary"
            onClick={async () => {
              if (!(await save({ ...draft, enabled: true, dryRun: live === 'dry' }))) return
              const r = await post('/setup/done')
              notify(toast, r)
              if (r.ok) {
                try { localStorage.removeItem('aurabot.wiz') } catch {}
                reload()
                onClose?.()
              }
            }}
          >
            完成，让大肥鱼上线
          </Btn>
        )}
      </div>
    </div>
  )
}
