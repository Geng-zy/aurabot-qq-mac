import React, { useEffect, useState } from 'react'
import { errMsg, type AllowListConfig, type KithConfig, type ChatNamesResponse, type DraftSetter, type GoFn, type PanelState } from '../types'
import { exPath, get, post } from '../lib/api'
import { cx, setPath, type ToastFn } from '../lib/format'
import { modOn } from '../lib/navData'
import { Btn, Card, Choices, Row, Switch } from '../components/Primitives'
import { useField } from '../components/FormKit'

type ChatKind = 'private' | 'groups'
type ProfilePermKey = keyof KithConfig['profilePerms']

interface NoticeWorkspaceItem {
  path: string
  name: string
  sessions?: number
  approval?: boolean
  question?: boolean
}

interface GroupRoleEntry {
  groupId: string
  name?: string
  label: string
  canManage?: boolean
}

interface CommandItem {
  name: string
  aliases: string[]
  desc: string
}

const arrOf = (allow: AllowListConfig | undefined, kind: ChatKind): string[] | undefined => (
  Array.isArray(allow?.[kind]) ? allow[kind] : undefined
)

export function DrawChatPermissions({ st, draft, setDraft }: { st: PanelState; draft: KithConfig; setDraft: DraftSetter }) {
  const owner = String(draft.platforms?.qq?.ownerQQ || draft.ownerQQ || '')
  const bot = String(draft.platforms?.qq?.botQQ || draft.botQQ || '')
  const [names, setNames] = useState<ChatNamesResponse>({})
  const savedAllow = st.config?.platforms?.qq?.allow || st.config?.allow
  useEffect(() => {
    let active = true
    void get<ChatNamesResponse>('/access/chat-names').then((result) => {
      if (active && result.ok) setNames(result)
    }).catch(() => {})
    return () => { active = false }
  }, [savedAllow?.private?.join(','), savedAllow?.groups?.join(',')])

  const row = (kind: ChatKind, label: string, ids: string[], fallback: string) => {
    const selected = arrOf(draft.platforms?.qq?.drawAllow, kind) ?? arrOf(draft.drawAllow, kind) ?? []
    const kindNames = names[kind] || {}
    return (
      <Row label={label}>
        {ids.length ? ids.map((id) => (
          <button
            className={cx('ab-chip', selected.includes(id) && 'on')}
            key={id}
            type="button"
            aria-pressed={selected.includes(id)}
            onClick={() => setDraft((prev) => {
              const current = arrOf(prev.platforms?.qq?.drawAllow, kind) ?? arrOf(prev.drawAllow, kind) ?? []
              return setPath(prev, 'platforms.qq.drawAllow.' + kind, current.includes(id) ? current.filter((x) => x !== id) : [...current, id])
            })}
          >
            {kindNames[id] || fallback}
            <span className="n">{id}</span>
          </button>
        )) : <span className="ab-muted ab-small">暂无可选会话。</span>}
      </Row>
    )
  }

  return (
    <Card fold="qq-draw-allow" title="生图白名单" desc="生图启用后，管理员有权限画图。其他人只能在这里勾选的会话里请求画图。">
      {row('private', '其他好友私聊', ((draft.platforms?.qq?.allow || draft.allow)?.private || []).map(String).filter((id: string) => id !== owner && id !== bot), '好友')}
      {row('groups', 'QQ 群', ((draft.platforms?.qq?.allow || draft.allow)?.groups || []).map(String), '群')}
    </Card>
  )
}

function NoticeWorkspaces({ toast }: { toast: ToastFn }) {
  const [info, setInfo] = useState<{ ok?: boolean; workspaces?: NoticeWorkspaceItem[] } | null>(null)
  const load = async () => {
    try { setInfo(await get<{ workspaces?: NoticeWorkspaceItem[] }>('/notice/state')) } catch { setInfo({ ok: false, workspaces: [] }) }
  }
  useEffect(() => { void load() }, [])
  const toggle = async (kind: string, workspace: string, value: boolean) => {
    try {
      const r = await post('/notice/toggle', { kind, workspace, value })
      if (r && r.ok === false) toast(r.message, 'err')
      await load()
    } catch (e: unknown) { toast(errMsg(e), 'err') }
  }
  const list = info?.workspaces || []
  return (
    <div className="ab-mt-2">
      <div className="ab-small ab-muted ab-my-2">按工作区分开管（点了立刻生效）：</div>
      {list.length === 0
        ? <div className="ab-muted ab-small">{info ? '这个 DSH 里还没有工作区。' : '读取中…'}</div>
        : list.map((w) => (
          <Row key={w.path} label={w.name} hint={w.path + (w.sessions ? ` · ${w.sessions} 个会话` : '')}>
            <div className="ab-flex ab-gap-3">
              <span className="ab-small ab-muted">授权</span>
              <Switch on={w.approval} onChange={(v) => toggle('approval', w.path, v)} />
              <span className="ab-small ab-muted">提问</span>
              <Switch on={w.question} onChange={(v) => toggle('question', w.path, v)} />
            </div>
          </Row>
        ))}
    </div>
  )
}

function HostToolPermissions({ draft, setDraft }: { draft: KithConfig; setDraft: DraftSetter }) {
  const f = useField(draft, setDraft)
  return (
    <Card fold="qq-host-tools" title="本机工具与发文件">
      <div className="ab-grid">
        <Card title="发文件" right={f.sw('files.enabled')} desc="打开后，你可以让ta把本机文件发到 QQ：图片会直接显示成图，其它当文件发。私聊里随时能发，群里只在你自己开口那一轮能发；也能按你说的发给白名单里的人或群。ta只能发 QQ 工作区和下面目录里的文件；单个文件有大小上限；发过什么会记在日志里。">
          <Row label="单个文件最大">{f.num('files.maxMB', { min: 1, max: 2048 })}<span className="ab-muted"> MB</span></Row>
          <Row label="额外允许的目录" hint="一行一个完整路径。QQ 工作区里的文件一直允许，不用写；留空 = 只能发工作区里的">{f.list('files.dirs', { placeholder: exPath('Desktop') })}</Row>
          <Row label="图片和文件按路径直发" hint="网关和插件在同一台机器或共享挂载时，直接把路径交给网关，省掉读盘和 base64 膨胀。Mac 上网关在 Docker / OrbStack 里读不到本机路径，默认关，建议保持关；关着时图片和文件都直接走 base64 / 下载口。">{f.sw('files.imageByPath')}</Row>
          <Row label="大文件下载口" hint="网关跑在 Docker / 虚拟机里看不到本机文件时，超过 30 MB 的文件会临时开一个只对本机开放的下载地址让网关来取（随机口令，15 分钟作废）。关掉后这种情况下大文件发不出去">{f.sw('files.relay')}</Row>
          {draft.files.relay !== false ? <Row label="网关访问本机用的地址" hint="OrbStack、Docker Desktop 都是 host.docker.internal；网关在别的电脑上时这招不管用">{f.text('files.relayHost', { placeholder: 'host.docker.internal' })}</Row> : null}
        </Card>
        <Card
          title="群里的本机工具"
          right={f.choices('group.ownerTools', [{ value: 'off', label: '谁都不行' }, { value: 'owner', label: '只有管理员' }])}
          desc="默认关：群里ta只能聊天，没有任何电脑操作能力。「只有管理员」＝管理员在群里说话的那一轮ta才拿得到命令和文件工具，别人说话时照旧收走。没有「谁问都行」这一档：群里任何人都能远程驱动这台机器，权限面太大。"
        >
          {draft.group.ownerTools && draft.group.ownerTools !== 'off' ? (
            <Row label="只在这些群生效" hint="一行一个群号；留空 = 白名单里所有群都生效">{f.list('group.ownerToolsGroups', { placeholder: '100200300' })}</Row>
          ) : null}
        </Card>
        <Card title="工具与任务">
          <Row label="QQ 接口" hint="让她用 QQ 的其他能力：别人只能查当前群的公告、精华这些；撤回、设精华、改群名片等只听你的。取 Cookie、发原始包、删好友、退群这些不开放。">{f.sw('qqApi.enabled')}</Row>
          <Row label="长任务模式" hint="只在「完整」权限下生效。打开后ta能把命令放到后台跑、跑完自动回来告诉你，也能设定时任务；工具多一点，回话会稍慢。切换后同样换新会话。">
            <Choices
              value={draft.longTasks ? 'on' : 'off'}
              onChange={(v) => setDraft(setPath(draft, 'longTasks', v === 'on'))}
              options={[{ value: 'off', label: '关', desc: '工具少一点，回话快一点' }, { value: 'on', label: '开', desc: '干长活时能接着聊（默认）' }]}
            />
          </Row>
          <Row label="后台子智能体" hint="默认关。关着时只有你本人最近 5 分钟内说过话，模块才被允许派子智能体（拿本机命令/文件能力干活动）；打开后，定时任务这类没人应答的后台流程也能派——等于把这份能力也交给后台。">
            <Choices
              value={draft.subagentBackground ? 'on' : 'off'}
              onChange={(v) => setDraft(setPath(draft, 'subagentBackground', v === 'on'))}
              options={[{ value: 'off', label: '关', desc: '后台任务不派子智能体（默认）' }, { value: 'on', label: '开', desc: '后台任务也可以派子智能体' }]}
            />
          </Row>
        </Card>
      </div>
    </Card>
  )
}

function ProfilePerms({ draft, setDraft }: { st?: PanelState; draft: KithConfig; setDraft: DraftSetter }) {
  const perms = draft.profilePerms
  const opts = [
    { value: 'off', label: '关', desc: '谁说都不改' },
    { value: 'owner', label: '仅管理员私聊', desc: '只有你私聊让ta改才改（默认）' },
    { value: 'all', label: '所有人', desc: '白名单里的人、群里的人都能让ta改' },
  ]
  const ownerOpts = [...opts.slice(0, 2), { value: 'all', label: '管理员私聊或群聊', desc: '这一轮只有管理员发言时可用' }]
  const row = (key: ProfilePermKey, label: string, hint: string, options = opts) => (
    <Row label={label} hint={hint}>
      <Choices value={perms[key] || 'owner'} onChange={(v) => setDraft(setPath(draft, 'profilePerms.' + key, v))} options={options} />
    </Row>
  )
  return (
    <Card fold="qq-profile" title="改资料与名单" desc="ta能不能听人的话改自己的 QQ 昵称、签名、头像，处理好友申请和改白名单；外部模块的权限在各自模块面板里设置。改 QQ 资料要 SnowLuma 支持。各项默认仅管理员。">
      {row('qqNickname', 'QQ 昵称', '', ownerOpts)}
      {row('qqSignature', 'QQ 个性签名', '', ownerOpts)}
      {row('qqAvatar', 'QQ 头像', '只用网址图片，或「刚才发的那张图」。', ownerOpts)}
      {row('qqFriendRequest', '处理好友申请', '让ta通过或拒绝好友申请。处理加群申请须在管理员私聊。', ownerOpts)}
      {row('whitelist', '改白名单', '让ta把 QQ 号或群号加进或移出白名单。管理员会保留在白名单中。', ownerOpts)}
    </Card>
  )
}

function GroupRoles() {
  const [result, setResult] = useState<{ ok?: boolean; message?: string; list?: GroupRoleEntry[] } | null>(null)
  const load = () => { setResult(null); void get<{ list?: GroupRoleEntry[] }>('/groups/roles').then(setResult) }
  const list = result?.list || []
  useEffect(load, [])
  return (
    <Card fold="qq-group-admin" title="群管权限" desc="ta在群里是群主或群管理员时，管理员才能让ta禁言、踢人、发公告；改专属头衔要群主。按已保存的群白名单查。" right={<Btn small={true} kind="ghost" onClick={load}>刷新</Btn>}>
      {!result ? <div className="ab-muted ab-small"><i className="ab-spin" /> 查询中…</div>
        : !result.ok ? <div className="ab-muted ab-small" role="status">{result.message || '暂时查不到群管权限。'}</div>
        : list.length === 0 ? <div className="ab-muted ab-small">群白名单是空的。</div>
        : (
          <div className="ab-scroll-table">
            <table className="ab-table">
              <thead><tr>{['群', 'ta的身份', '群管'].map((x) => <th key={x}>{x}</th>)}</tr></thead>
              <tbody>
                {list.map((g) => (
                  <tr key={g.groupId}>
                    <td>{(g.name && g.name !== g.groupId ? g.name + ' ' : '') + '(' + g.groupId + ')'}</td>
                    <td>{g.label}</td>
                    <td>{g.canManage ? <span className="ab-badge">可以</span> : <span className="ab-muted ab-small">不行</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </Card>
  )
}

function CommandList() {
  const [list, setList] = useState<CommandItem[]>([])
  useEffect(() => { void get<{ list?: CommandItem[] }>('/commands').then((r) => setList(r.list || [])) }, [])
  return (
    <Card fold="qq-commands" title="QQ 命令" desc="管理员在 QQ 里（私聊或白名单群）直接发这些命令就能管ta，别人发了不算。总开关关着时也能用。">
      <div className="ab-scroll-table">
        <table className="ab-table">
          <tbody>
            {list.map((c) => (
              <tr key={c.name}>
                <td className="ab-nowrap">
                  <code>{'/' + c.name}</code>
                  {c.aliases.length ? <div className="ab-muted ab-small">{c.aliases.map((a: string) => '/' + a).join(' ')}</div> : null}
                </td>
                <td>{c.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

export function Access({ st, draft, setDraft, toast, go }: { st: PanelState; draft: KithConfig; setDraft: DraftSetter; toast: ToastFn; go?: GoFn }) {
  const f = useField(draft, setDraft)
  return (
    <div className="ab-grid">
      <Card section="qq-allowlist" className="ab-allowlist" title="私聊与群白名单" desc="只有名单里的人和群，ta才会理。一行一个号码。">
        <Row label="私聊白名单" hint="管理员默认就在里面。">{f.list('platforms.qq.allow.private', { placeholder: '每行一个 QQ 号', numbers: true })}</Row>
        <Row label="群白名单" hint="把机器人拉进群后，把群号加到这里。">{f.list('platforms.qq.allow.groups', { placeholder: '每行一个群号', numbers: true })}</Row>
      </Card>
      <DrawChatPermissions st={st} draft={draft} setDraft={setDraft} />
      <Card fold="qq-owner" title="管理员与私聊权限" desc="管理员的 QQ 号。群管、点歌、电脑上的操作只听管理员的。">
        <Row label="管理员 QQ 号">{f.text('platforms.qq.ownerQQ')}</Row>
        <Row label="对你的称呼" hint="已收口到「人格与自我 → 自我与性格」统一管理（支持她自行换称呼、查看记录与版本退回）。">
          {go ? <Btn small={true} kind="ghost" onClick={() => go('selfmind')}>前往人格与自我 →</Btn> : <span className="ab-muted ab-small">{draft.ownerName || '管理员'}</span>}
        </Row>
        <Row label="管理员私聊的权限" hint="群聊永远没有电脑操作权限，这里管不到群。">
          <div className="ab-w-full">
            <Choices
              value={draft.ownerLevel}
              onChange={(v) => setDraft(setPath(draft, 'ownerLevel', v))}
              options={[
                { value: 'full', label: '完整', desc: '私聊里让ta用电脑做事（查文件、跑命令、上网查）也能做' },
                { value: 'social', label: '受限', desc: '可用 QQ 和心智工具，例如查关系、回忆经历、看待办。无本机读写权限。' },
                { value: 'chat', label: '纯聊天', desc: '什么工具都没有，只聊天' },
              ]}
            />
            <div className="ab-muted ab-small ab-mt-2">切换后会给管理员私聊换一个新的 DSH 会话（旧的还在侧栏里）。</div>
          </div>
        </Row>
        <Row label="给她自由" hint="开启后，她可以自行决定怎么聊天和创作。修改 QQ 资料、管理好友或群、读写本机文件等操作仍需通过当前会话的管理员权限检查。">
          {f.sw('freedom')}
        </Row>
      </Card>
      <Card fold="qq-notices" title="DSH 授权与通知">
        <Row label="DSH 卡住时在 QQ 里说一声" hint="有会话在等授权、等你选东西时，她用自己的话跟你说一句（不是固定通知）。人不在电脑前也知道。">{f.sw('notice.enabled')}</Row>
        {draft.notice?.enabled === false ? null : [
          <Row key="a" label="要授权时" hint="工具卡住、等你点批准的时候">{f.sw('notice.approval')}</Row>,
          <Row key="q" label="要选选项时" hint="有会话在等你选东西的时候">{f.sw('notice.question')}</Row>,
          <NoticeWorkspaces key="w" toast={toast} />,
        ]}
        <Row label="在 QQ 里批准" hint="和你私聊时要授权，回复「确认」批准这一次、回复「取消」拒绝，5 分钟没回就不批。只认你本人的私聊回复，DSH 里也能同时点。QQ 号被盗的话，对方也能批，介意就关掉">{f.sw('approvalViaQQ')}</Row>
      </Card>
      <HostToolPermissions draft={draft} setDraft={setDraft} />
      <ProfilePerms st={st} draft={draft} setDraft={setDraft} />
      {modOn(st, 'group-admin') ? <GroupRoles /> : null}
      <CommandList />
    </div>
  )
}
