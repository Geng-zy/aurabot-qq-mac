// 跨平台身份关联与交接服务（面向 QQ / Telegram 及后续新渠道）：
// 1. 高熵短时效一次性绑定码签发/核销，内置防暴力破解限流与防管理员越权接管；
// 2. 人格记忆继承（memoryInherit）：聚合已关联账号的关系与可见跨平台记忆；
// 3. 首次跨平台私聊交接摘要（takeHandoverContext）：在新渠道首次私聊时提供一次连续上下文。

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const DEFAULT_BIND_TTL_MS = 10 * 60_000
const MAX_ACTIVE_CODES = 16
const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_MS = 15 * 60_000
const KV_HANDOVER_KEY = 'identity.handoverSeen'

/** @param {unknown} code */
const normCode = (code) => String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')

/** @param {string} code */
const hashCode = (code) => createHash('sha256').update(normCode(code)).digest('hex')

/**
 * @typedef {{
 *   codeHash: string,
 *   targetPersonId: string,
 *   isOwnerTarget: boolean,
 *   ownerApproved: boolean,
 *   createdAt: number,
 *   expiresAt: number,
 * }} BindCodeRecord
 * @param {{
 *   mind: ReturnType<typeof import('../mind/index.js').createMind>,
 *   mem: ReturnType<typeof import('../mind/index.js').createMind>['memory'],
 *   now: () => number,
 *   parsePerson: (raw: unknown) => { platform: string, id: string } | null,
 *   privateChatOf: (personId: string) => string,
 * }} deps
 */
export function createCrossIdentity({ mind, mem, now, parsePerson, privateChatOf }) {
  /** @type {Map<string, BindCodeRecord>} */
  const codes = new Map()
  /** @type {Map<string, { count: number, lockedUntil: number }>} */
  const failures = new Map()

  function prune() {
    const t = now()
    for (const [k, v] of codes) {
      if (t >= v.expiresAt) codes.delete(k)
    }
    for (const [k, v] of failures) {
      if (v.lockedUntil && t >= v.lockedUntil) failures.delete(k)
    }
  }

  /**
   * 签发高熵一次性绑定码（9 字节随机熵 = 72 bit，抗暴力枚举）。
   * 仅在 `ownerApproved: true`（由管理员私聊或面板签发）时允许用于关联管理员身份。
   * @param {{ personId: string, ownerApproved?: boolean, ttlMs?: number }} input
   */
  function issueBindCode({ personId, ownerApproved = false, ttlMs = DEFAULT_BIND_TTL_MS }) {
    prune()
    const rawId = String(personId || '').trim()
    const parsed = parsePerson(rawId)
    if (!parsed) return { ok: false, code: '', expiresAt: 0, message: '身份格式需要为 平台:账号（例如 qq:123 或 telegram:456）' }
    const canonId = mind.canon(`${parsed.platform}:${parsed.id}`)
    const isOwnerTarget = mind.isOwner(canonId)
    while (codes.size >= MAX_ACTIVE_CODES) {
      const oldest = codes.keys().next().value
      if (!oldest) break
      codes.delete(oldest)
    }
    const token = randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)
    const code = token.length >= 12 ? `${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}` : randomBytes(6).toString('hex').toUpperCase()
    const createdAt = now()
    const expiresAt = createdAt + Math.max(5000, Math.min(3600_000, Number(ttlMs) || DEFAULT_BIND_TTL_MS))
    const codeHash = hashCode(code)
    codes.set(codeHash, {
      codeHash,
      targetPersonId: canonId,
      isOwnerTarget,
      ownerApproved: Boolean(ownerApproved),
      createdAt,
      expiresAt,
    })
    return { ok: true, code, targetPersonId: canonId, expiresAt }
  }

  /** @param {string} actorKey */
  function checkLockout(actorKey) {
    const rec = failures.get(actorKey)
    if (!rec) return null
    if (rec.lockedUntil && now() < rec.lockedUntil) {
      const mins = Math.max(1, Math.ceil((rec.lockedUntil - now()) / 60_000))
      return `验证尝试过于频繁，已暂时锁定，请 ${mins} 分钟后再试`
    }
    return null
  }

  /** @param {string} actorKey */
  function noteFailure(actorKey) {
    const rec = failures.get(actorKey) || { count: 0, lockedUntil: 0 }
    rec.count += 1
    if (rec.count >= MAX_FAILED_ATTEMPTS) rec.lockedUntil = now() + LOCKOUT_MS
    failures.set(actorKey, rec)
  }

  /**
   * 核销绑定码并将兑换者身份（otherId）安全并入目标主身份。
   * 严格校验：过期、单次消费、暴力尝试锁定、禁止将非管理员绑定到未授权的管理员身份上。
   * @param {{ code: string, redeemerPersonId: string }} input
   */
  function redeemBindCode({ code, redeemerPersonId }) {
    prune()
    const actor = String(redeemerPersonId || '').trim()
    const parsed = parsePerson(actor)
    if (!parsed) return { ok: false, message: '兑换方账号格式无效（需要 平台:账号）' }
    const otherId = `${parsed.platform}:${parsed.id}`
    const lockMsg = checkLockout(otherId)
    if (lockMsg) return { ok: false, message: lockMsg }

    const candidate = normCode(code)
    if (!candidate) {
      noteFailure(otherId)
      return { ok: false, message: '绑定码不能为空' }
    }
    const candBuf = Buffer.from(hashCode(candidate), 'utf8')
    /** @type {BindCodeRecord | null} */
    let hit = null
    for (const rec of codes.values()) {
      const recBuf = Buffer.from(rec.codeHash, 'utf8')
      if (recBuf.length === candBuf.length && timingSafeEqual(recBuf, candBuf)) {
        hit = rec
        break
      }
    }
    if (!hit) {
      noteFailure(otherId)
      return { ok: false, message: '绑定码无效或已过期' }
    }
    if (now() >= hit.expiresAt) {
      codes.delete(hit.codeHash)
      return { ok: false, message: '绑定码已过期，请重新生成' }
    }
    if ((hit.isOwnerTarget || mind.isOwner(hit.targetPersonId)) && !hit.ownerApproved) {
      codes.delete(hit.codeHash)
      return { ok: false, message: '管理员身份关联必须由管理员本人或面板签发批准' }
    }
    if (mind.isOwner(otherId) && !mind.isOwner(hit.targetPersonId)) {
      return { ok: false, message: '管理员账号不能反向并入普通联系人' }
    }

    codes.delete(hit.codeHash)
    failures.delete(otherId)
    const res = mind.linkPerson(otherId, hit.targetPersonId)
    return res.ok ? { ...res, message: `已将 ${otherId} 关联到 ${res.main}` } : res
  }

  /**
   * 判定同主体跨平台私聊交接是否允许读取指定经历：严格继承 needsRecompute / secret / audienceOnly / publicSource / provenance 隔离。
   * @param {ReturnType<typeof mem.row>} ep
   * @param {string} targetWindow
   * @param {string[]} linkedWindows
   * @param {boolean} targetIsOwnPrivate
   * @param {Set<string>} [path]
   * @returns {boolean}
   */
  function canInheritEpisode(ep, targetWindow, linkedWindows, targetIsOwnPrivate, path = new Set()) {
    if (!ep || ep.data.needsRecompute || ep.data.shareRevoked) return false
    if (!targetWindow || mem.visibleForAudience(ep, targetWindow)) return true
    if (!targetIsOwnPrivate) return false
    if (path.has(ep.id)) return false
    const { data } = ep
    if (data.privateOnly || data.secret || data.audienceOnly || data.publicSource) return false
    if ((data.kind === 'dream' && !Array.isArray(data.from)) || (!ep.window && data.kind === 'belief' && data.speaker === 'self')) return false
    const epWin = String(ep.window || '')
    if (!linkedWindows.includes(epWin)) return false
    const sources = [
      ...(Array.isArray(data.audienceShares) ? data.audienceShares.map(String) : []),
      ...(Array.isArray(data.derivedFrom) ? data.derivedFrom.map(String) : []),
      ...(Array.isArray(data.from) ? data.from.map(String) : []),
      ...(Array.isArray(data.promptSources) ? data.promptSources.map(String) : []),
      data.outdated?.by ? String(data.outdated.by) : '',
      data.rewrittenWith ? String(data.rewrittenWith) : '',
    ].filter(Boolean)
    if (!sources.length) return true
    path.add(ep.id)
    const ok = sources.every((sid) => canInheritEpisode(mem.row(sid), targetWindow, linkedWindows, targetIsOwnPrivate, path))
    path.delete(ep.id)
    return ok
  }

  /**
   * 人格记忆继承视图：汇聚跨平台关联身份、关系评价与目标窗口可见记忆摘要。
   * @param {string} personId
   * @param {{ targetWindow?: string, limit?: number }} [opts]
   */
  function memoryInherit(personId, { targetWindow = '', limit = 6 } = {}) {
    const canonId = mind.canon(personId)
    const linkedIds = mind.idsOf(canonId)
    const linkedWindows = linkedIds.map((id) => privateChatOf(id))
    const targetIsOwnPrivate = Boolean(targetWindow && linkedWindows.includes(targetWindow))
    const p = mind.person(canonId)
    const rows = mem.list({ status: 'live', limit: 120 })
    /** @type {Array<{ id: string, gist: string, at: number }>} */
    const memories = []
    for (const item of rows) {
      if (memories.length >= limit) break
      const ep = mem.row(item.id)
      if (!ep) continue
      const about = String(ep.data.about || '')
      const epWin = String(ep.window || '')
      const whoList = Array.isArray(ep.data.who) ? ep.data.who.map(String) : []
      const involves = linkedIds.includes(about)
        || linkedIds.some((id) => whoList.includes(id))
        || linkedWindows.includes(epWin)
      if (!involves) continue
      if (!canInheritEpisode(ep, targetWindow, linkedWindows, targetIsOwnPrivate)) continue
      memories.push({ id: ep.id, gist: ep.gist, at: ep.at })
    }
    return {
      canonId,
      name: p?.name || '',
      aliases: p?.aliases || [],
      linkedIds,
      rel: p?.rel || null,
      tom: p?.tom || null,
      memories,
    }
  }

  /**
   * 首次跨平台私聊交接摘要：同一关联主体在新平台私聊首次出现时返回交接说明，后续轮次不再重复注入。
   * @param {{ chatId: string, personId: string }} args
   * @returns {string}
   */
  function takeHandoverContext({ chatId, personId }) {
    if (!chatId || !personId) return ''
    const linked = mind.idsOf(personId)
    if (linked.length <= 1) return ''

    const seenMap = /** @type {Record<string, number>} */ (mind._store?.get?.(KV_HANDOVER_KEY, {}) || {})
    if (seenMap[chatId]) return ''

    const info = memoryInherit(personId, { targetWindow: chatId, limit: 4 })
    if (!info.name && !info.memories.length && !info.rel) return ''

    seenMap[chatId] = now()
    mind._store?.set?.(KV_HANDOVER_KEY, seenMap)

    const lines = [
      `【跨平台初次交接】对方首次在这个平台窗口（${chatId}）与你私聊，已识别为同一位熟人「${info.name || info.canonId}」（关联账号：${info.linkedIds.join('、')}）。`,
    ]
    if (info.rel?.call) lines.push(`- 平时你叫对方「${info.rel.call}」`)
    for (const m of info.memories) lines.push(`- 已继承的过往印象：${m.gist}`)
    lines.push('请像延续之前的熟悉感一样自然接话，不用生硬重复解释后台切换。')
    return lines.join('\n')
  }

  return {
    issueBindCode,
    redeemBindCode,
    memoryInherit,
    takeHandoverContext,
  }
}
