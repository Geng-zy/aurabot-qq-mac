// 内置模块：好友 / 加群申请与白名单。
//  · qq_handle_friend_request：通过 / 拒绝别人加她为好友的申请（SnowLuma：set_friend_add_request；被 QQ 过滤的「可能认识的人」走 set_doubt_friends_add_request）。
//  · qq_whitelist：听管理员的话把 QQ 号 / 群号加进、移出白名单（allow.private / allow.groups），写进配置并保存。
// 「她主动加别人为好友」没做：SnowLuma（v2.2.0）没有这个接口，维护者明确说公开版不会加（SnowLuma#480）。
// 两个工具各一档权限（面板「权限」页）：off 关 / owner 仅管理员私聊（默认）/ all 所有人。

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { defineTool, str, bool } from '../../../../tools/tools.js'
import { profileToolVisible, profilePermits, ownerOrFree } from '../../../../core/access.js'

const PENDING_MAX = 50
const ID_RE = /^\d{5,12}$/

/**
 * @typedef {import('../../../../../types/aurabot-core.d.ts').ConfigObject} ConfigObject
 * @typedef {{ flag: string, userId: string, comment: string, at: number }} FriendPendingItem
 * @typedef {{ flag: string, subType: string, userId: string, groupId: string, invitedId: string, comment: string, at: number }} GroupPendingItem
 * @typedef {{ kind: 'private' | 'group' | 'system', chatId: string, userId?: string, groupId?: string }} ContactsChat
 * @typedef {{
 *   dataDir: (...parts: string[]) => string,
 *   log: { warn: (...a: unknown[]) => void },
 *   config: () => ConfigObject,
 *   setConfig: (fn: (cur: ConfigObject) => ConfigObject) => void,
 *   sendText: (chatId: string, text: string) => Promise<unknown>,
 *   on: (event: string, fn: (ev: Record<string, unknown>) => void) => void,
 *   tool: (fn: (where: { chat: ContactsChat, sessionId: string }) => ReturnType<typeof defineTool>[]) => void,
 *   core: {
 *     hub: { turnSendersAllOwner: (sessionId: string) => boolean },
 *     onebot: { call: (action: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<unknown> },
 *     herVoice?: { tell: (o: { facts: string, fallback: string }) => Promise<unknown> | unknown },
 *   },
 * }} ContactsApi
 */

/** @param {unknown} e */
const errMsg = (e) => (e instanceof Error ? e.message : String(e))

/** 取纯数字号码；不像 QQ 号 / 群号的返回空串。
 * @param {unknown} v
 * @returns {string}
 */
export function cleanId(v) {
  const s = String(v ?? '').replace(/\D/g, '')
  return ID_RE.test(s) ? s : ''
}

/** 白名单增删的纯逻辑：返回 { ok, message, next? }。next = 改完后的这张表（没变化时不给）。
 * @param {Partial<ConfigObject>} cfg
 */
const ownerOf = (cfg) => {
  const qq = /** @type {{ ownerQQ?: string } | undefined} */ (cfg?.platforms?.qq)
  return String(qq?.ownerQQ || cfg?.ownerQQ || '')
}

/**
 * @param {Partial<ConfigObject>} cfg
 * @param {{ action?: unknown, kind?: unknown, id?: unknown }} opts
 * @returns {{ ok: boolean, changed?: boolean, message: string, next?: string[] }}
 */
export function planWhitelist(cfg, { action, kind, id }) {
  const act = String(action || '').trim().toLowerCase()
  if (!['add', 'remove'].includes(act)) return { ok: false, message: 'action 只能是 add 或 remove' }
  const k = String(kind || '').trim().toLowerCase()
  if (!['private', 'group'].includes(k)) return { ok: false, message: 'kind 只能是 private（私聊的人）或 group（群）' }
  const n = cleanId(id)
  if (!n) return { ok: false, message: '号码不对：要 5~12 位数字的 QQ 号 / 群号' }
  const label = k === 'private' ? 'QQ' : '群'
  const qqCfg = /** @type {{ ownerQQ?: string, botQQ?: string, allow?: { private?: string[], groups?: string[] } }} */ (cfg.platforms?.qq || {})
  const ownerQQ = String(qqCfg.ownerQQ || cfg.ownerQQ || '')
  const botQQ = String(qqCfg.botQQ || cfg.botQQ || '')
  const allow = qqCfg.allow || cfg.allow || {}
  const listName = k === 'private' ? '私聊白名单' : '群白名单'
  if (k === 'private' && n === ownerQQ) {
    return act === 'remove'
      ? { ok: false, message: '管理员不能被移出私聊白名单' }
      : { ok: true, message: '管理员本来就能私聊，不用加白名单' }
  }
  if (k === 'private' && act === 'add' && n === botQQ) return { ok: false, message: '这是我自己的号，不用加' }
  const list = (k === 'private' ? allow.private : allow.groups) || []
  const has = list.map(String).includes(n)
  if (act === 'add') {
    if (has) return { ok: true, message: `${label} ${n} 已经在${listName}里了` }
    return { ok: true, changed: true, message: `${label} ${n} 加进${listName}了`, next: [...list.map(String), n] }
  }
  if (!has) return { ok: true, message: `${label} ${n} 本来就不在${listName}里` }
  return { ok: true, changed: true, message: `${label} ${n} 从${listName}移出了`, next: list.map(String).filter((x) => x !== n) }
}

export default {
  id: 'contacts',
  platforms: ['qq'],
  name: '好友申请与白名单',
  version: '1.0.0',
  description: '处理好友申请、加群申请和邀请，改私聊 / 群白名单；权限在「权限」页',
  /** @param {ContactsApi} api */
  setup(api) {
    const { hub, onebot } = api.core
    const pendingFile = () => api.dataDir('friend-requests.json')
    const groupPendingFile = () => api.dataDir('group-requests.json')

    /** @returns {FriendPendingItem[]} */
    const loadPending = () => {
      try {
        const f = pendingFile()
        if (!existsSync(f)) return []
        const j = JSON.parse(readFileSync(f, 'utf8'))
        return Array.isArray(j) ? j.filter((x) => x && x.flag && x.userId) : []
      } catch { return [] }
    }
    /** @param {FriendPendingItem[]} list */
    const savePending = (list) => {
      try { writeFileSync(pendingFile(), JSON.stringify(list.slice(-PENDING_MAX))) } catch (error) { api.log.warn('存好友申请出错：', errMsg(error)) }
    }

    /** @returns {GroupPendingItem[]} */
    const loadGroupPending = () => {
      try {
        const f = groupPendingFile()
        if (!existsSync(f)) return []
        const j = JSON.parse(readFileSync(f, 'utf8'))
        return Array.isArray(j) ? j.filter((x) => x && x.flag && ['add', 'invite'].includes(x.subType)) : []
      } catch { return [] }
    }
    /** @param {GroupPendingItem[]} list */
    const saveGroupPending = (list) => {
      try { writeFileSync(groupPendingFile(), JSON.stringify(list.slice(-PENDING_MAX))) } catch (error) { api.log.warn('存加群申请出错：', errMsg(error)) }
    }
    /** @param {GroupPendingItem} r @param {string} botQQ */
    const groupRequestText = (r, botQQ) => {
      const user = r.userId ? `QQ ${r.userId}` : '未知用户'
      const group = r.groupId ? `群 ${r.groupId}` : '未知群'
      if (r.subType === 'add') return `${user} 申请加入${group}`
      const invited = r.invitedId ? (r.invitedId === String(botQQ) ? '我' : `QQ ${r.invitedId}`) : '成员'
      return `${user} 邀请${invited}加入${group}`
    }
    /** @type {Set<string>} */
    const groupInFlight = new Set()

    // 要管理员拿主意的事（加好友、进群申请）：由她用自己的话跟管理员说，说不出来才发固定文字
    /** @param {string} facts @param {string} plain */
    const tellOwner = (facts, plain) => {
      const cfg = api.config()
      const qq = /** @type {{ ownerQQ?: string } | undefined} */ (cfg.platforms?.qq)
      const voice = api.core.herVoice
      const send = () => api.sendText(`private:${qq?.ownerQQ || cfg.ownerQQ}`, plain).catch(() => {})
      if (!voice) return send()
      Promise.resolve(voice.tell({ facts, fallback: plain })).then((r) => { if (!r) send() }).catch(() => send())
    }

    /** @param {Record<string, unknown>} ev */
    const onGroupRequest = (ev) => {
      const subType = String(ev.sub_type || '')
      if (!ev.flag || !['add', 'invite'].includes(subType)) return
      const userId = String(ev.user_id || '')
      const groupId = String(ev.group_id || '')
      const list = loadGroupPending()
      if (list.some((x) => x.flag === String(ev.flag))) return
      const req = { flag: String(ev.flag), subType, userId, groupId, invitedId: String(ev.invited_id || ''), comment: String(ev.comment || '').slice(0, 80), at: Date.now() }
      list.push(req)
      saveGroupPending(list)
      const cfg = api.config()
      const qq = /** @type {{ botQQ?: string } | undefined} */ (cfg.platforms?.qq)
      if (ownerOf(cfg) && String(cfg.profilePerms?.qqFriendRequest || 'owner') !== 'off') {
        const note = req.comment ? `，验证消息：「${req.comment}」` : ''
        const botQQ = String(qq?.botQQ || cfg.botQQ || '')
        const plain = `${groupRequestText(req, botQQ)}${note}。可以让我列出待处理的加群申请并通过或拒绝。`
        tellOwner(`${groupRequestText(req, botQQ)}${note}。这要他拿主意：他让你通过或拒绝，你就去办（能列出待处理的加群申请）。`, plain)
      }
    }

    // 好友申请事件：只记下来（flag 必须原样用，不能自己拼），再给管理员提一句
    api.on('onebot', (ev) => {
      if (!ev || ev.post_type !== 'request') return
      if (ev.request_type === 'group') return onGroupRequest(ev)
      if (ev.request_type !== 'friend' || !ev.flag) return
      const userId = String(ev.user_id || '')
      if (!userId) return
      const list = loadPending()
      const isNew = !list.some((x) => x.flag === String(ev.flag))
      if (isNew) {
        list.push({ flag: String(ev.flag), userId, comment: String(ev.comment || '').slice(0, 80), at: Date.now() })
        savePending(list)
      }
      const cfg = api.config()
      if (isNew && cfg.ownerQQ && String(cfg.profilePerms?.qqFriendRequest || 'owner') !== 'off') {
        const note = ev.comment ? `，验证消息：「${String(ev.comment).slice(0, 80)}」` : ''
        const plain = `有人想加我好友：QQ ${userId}${note}。要通过就跟我说「通过 ${userId}」，不想加说「拒绝 ${userId}」。`
        tellOwner(`有人想加你 QQ 好友：QQ ${userId}${note}。这要他拿主意：他说通过就加，说拒绝就不加。`, plain)
      }
    })

    /**
     * @param {string} key
     * @param {ContactsChat} chat
     * @param {string} sessionId
     * @param {(args: Record<string, unknown>, cfg: ConfigObject) => Promise<unknown>} run
     */
    const guarded = (key, chat, sessionId, run) => async (/** @type {Record<string, unknown>} */ args) => {
      const cfg = api.config()
      const p = profilePermits(cfg, key, chat, hub.turnSendersAllOwner(sessionId))
      if (!p.ok) return p
      return run(args, cfg)
    }

    /** @param {ContactsChat} chat */
    const groupOwner = (chat) => chat.kind === 'private' && Boolean(ownerOf(api.config())) && String(chat.userId) === ownerOf(api.config())
    /**
     * @param {ContactsChat} chat
     * @param {string} sessionId
     * @param {(args: Record<string, unknown>, cfg: ConfigObject) => Promise<unknown>} run
     */
    const guardedGroup = (chat, sessionId, run) => guarded('qqFriendRequest', chat, sessionId, async (args, cfg) => {
      if (!groupOwner(chat) || !ownerOrFree(api.config(), hub.turnSendersAllOwner(sessionId))) return { ok: false, message: '只有管理员私聊才能处理加群申请' }
      return run(args, cfg)
    })

    /** 找要处理的那条申请：先看收到过的事件，再看 QQ 过滤掉的「可能认识的人」。
     * @param {string} qq
     * @returns {Promise<{ ok: true, via: 'event' | 'doubt', flag: string, userId: string } | { ok: false, message: string }>}
     */
    async function findRequest(qq) {
      const pending = loadPending()
      const hit = qq ? pending.find((x) => x.userId === qq) : (pending.length === 1 ? pending[0] : null)
      if (hit) return { ok: true, via: 'event', flag: hit.flag, userId: hit.userId }
      if (!qq && pending.length > 1) {
        return { ok: false, message: `有 ${pending.length} 个待处理的申请：${pending.map((x) => x.userId).join('、')}。说清楚是哪个 QQ 号` }
      }
      /** @type {Array<{ user_id?: string | number, uid?: string }>} */
      let doubt = []
      try {
        const res = await onebot.call('get_doubt_friends_add_request', { count: 50 }, { timeoutMs: 15000 })
        doubt = Array.isArray(res) ? res : []
      } catch { doubt = [] }
      const d = qq ? doubt.find((x) => String(x.user_id) === qq) : (doubt.length === 1 ? doubt[0] : null)
      if (d && d.uid) return { ok: true, via: 'doubt', flag: String(d.uid), userId: String(d.user_id || qq || '') }
      if (!qq && doubt.length > 1) return { ok: false, message: `有 ${doubt.length} 个被 QQ 过滤的申请：${doubt.map((x) => x.user_id).join('、')}。说清楚是哪个 QQ 号` }
      return { ok: false, message: qq ? `没找到 QQ ${qq} 的好友申请（没收到过，QQ 过滤的列表里也没有）` : '现在没有待处理的好友申请' }
    }

    api.tool(({ chat, sessionId }) => {
      if (chat.kind !== 'private' && chat.kind !== 'group') return []
      const cfg = api.config()
      /** @type {ReturnType<typeof defineTool>[]} */
      const tools = []
      if (profileToolVisible(cfg, 'qqFriendRequest', chat)) tools.push(defineTool({
        name: 'qq_handle_friend_request',
        description: '通过或拒绝别人加你为好友的申请。qq 填申请人的 QQ 号（只有一个待处理申请时可不填）；approve 填 true 通过、false 拒绝。你不能主动加别人为好友。',
        properties: { qq: str('申请人的 QQ 号，可不填'), approve: bool('true 通过，false 拒绝') },
        required: ['approve'],
        execute: guarded('qqFriendRequest', chat, sessionId, async ({ qq, approve }, c) => {
          if (typeof approve !== 'boolean') return { ok: false, message: 'approve 要写 true（通过）或 false（拒绝）' }
          const want = String(qq ?? '').trim() ? cleanId(qq) : ''
          if (String(qq ?? '').trim() && !want) return { ok: false, message: 'QQ 号不对：要 5~12 位数字' }
          const req = await findRequest(want)
          if (!req.ok) return req
          const verb = approve ? '通过' : '拒绝'
          if (c.dryRun) return { ok: true, message: `试运行：本来要${verb} QQ ${req.userId} 的好友申请` }
          try {
            if (req.via === 'event') await onebot.call('set_friend_add_request', { flag: req.flag, approve }, { timeoutMs: 15000 })
            else await onebot.call('set_doubt_friends_add_request', { flag: req.flag, approve }, { timeoutMs: 15000 })
          } catch (error) {
            return { ok: false, message: `${verb} QQ ${req.userId} 的好友申请没成功：${errMsg(error)}` }
          }
          savePending(loadPending().filter((x) => x.flag !== req.flag && x.userId !== req.userId))
          return { ok: true, message: `已${verb} QQ ${req.userId} 的好友申请` }
        }),
      }))
      if (groupOwner(chat) && profileToolVisible(cfg, 'qqFriendRequest', chat)) {
        tools.push(defineTool({
          name: 'qq_list_group_requests',
          description: '列出收到过、尚未处理的加群申请和邀请，处理时使用列表中的 flag。',
          execute: guardedGroup(chat, sessionId, async (_args, c) => {
            const list = loadGroupPending()
            return { ok: true, message: list.length ? list.map((r) => `${groupRequestText(r, c.botQQ)}${r.comment ? `，验证消息：「${r.comment}」` : ''}（flag: ${r.flag}）`).join('\n') : '现在没有待处理的加群申请或邀请' }
          }),
        }))
        tools.push(defineTool({
          name: 'qq_handle_group_request',
          description: '通过或拒绝收到过的加群申请或邀请。flag 从待处理列表原样取得，只有一条时可不填；approve 填 true 或 false，拒绝时可填 reason。',
          properties: { flag: str('待处理列表里的 flag，可不填'), approve: bool('true 通过，false 拒绝'), reason: str('拒绝原因，可不填') },
          required: ['approve'],
          execute: guardedGroup(chat, sessionId, async ({ flag, approve, reason }, c) => {
            if (typeof approve !== 'boolean') return { ok: false, message: 'approve 要写 true（通过）或 false（拒绝）' }
            const list = loadGroupPending()
            const wanted = String(flag ?? '')
            if (!wanted && list.length > 1) return { ok: false, message: '有多条待处理的加群申请，请先列出并指定 flag' }
            const req = wanted ? list.find((x) => x.flag === wanted) : list[0]
            if (!req) return { ok: false, message: '没找到这条待处理的加群申请或邀请' }
            const verb = approve ? '通过' : '拒绝'
            const label = groupRequestText(req, c.botQQ)
            if (c.dryRun) return { ok: true, message: `试运行：本来要${verb}「${label}」` }
            if (groupInFlight.has(req.flag)) return { ok: false, message: '这条申请正在处理' }
            groupInFlight.add(req.flag)
            try {
              await onebot.call('set_group_add_request', { flag: req.flag, sub_type: req.subType, approve, ...(reason && !approve ? { reason: String(reason) } : {}) }, { timeoutMs: 15000 })
              saveGroupPending(loadGroupPending().filter((x) => x.flag !== req.flag))
              return { ok: true, message: `已${verb}「${label}」` }
            } catch (error) {
              return { ok: false, message: `${verb}「${label}」没成功：${errMsg(error)}` }
            } finally { groupInFlight.delete(req.flag) }
          }),
        }))
      }
      if (profileToolVisible(cfg, 'whitelist', chat)) tools.push(defineTool({
        name: 'qq_whitelist',
        description: '改白名单：action 填 add（加进）或 remove（移出），kind 填 private（某个 QQ 号可以私聊你）或 group（某个群你会理），id 填 QQ 号或群号。管理员不能被移出。',
        properties: { action: str('add 加进 / remove 移出'), kind: str('private 私聊的人 / group 群'), id: str('QQ 号或群号（数字）') },
        required: ['action', 'kind', 'id'],
        execute: guarded('whitelist', chat, sessionId, async (args, c) => {
          const plan = planWhitelist(c, args)
          if (!plan.ok || !plan.changed) return plan
          if (c.dryRun) return { ok: true, message: `试运行：本来要${plan.message}` }
          const key = String(args.kind).trim().toLowerCase() === 'private' ? 'private' : 'groups'
          // 用保存那一刻最新的配置再算一遍，免得盖掉面板刚改的
          let result = plan
          api.setConfig((cur) => {
            result = planWhitelist(cur, args)
            if (!result.ok || !result.changed) return cur
            return { ...cur, allow: { ...cur.allow, [key]: result.next } }
          })
          return { ok: result.ok, message: result.message }
        }),
      }))
      return tools
    })
    return {}
  },
}
