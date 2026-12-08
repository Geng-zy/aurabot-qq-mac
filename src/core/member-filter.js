// 群消息成员触发限制：纯配置判断，不联网、不创建计时器。
/** @typedef {{ userId: string, scope: 'all' | 'groups', groups: string[], mode?: 'ignore' | 'observe' }} MemberFilterRule */
/** @param {unknown} value @returns {value is string} */
const id = (value) => typeof value === 'string' && /^[1-9]\d{4,11}$/.test(value)

/** @param {unknown} value */
export function validMemberFilter(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obj = /** @type {Record<string, unknown>} */ (value)
  if (!Object.keys(obj).every((k) => ['enabled', 'rules'].includes(k)) || typeof obj.enabled !== 'boolean') return false
  if (!Array.isArray(obj.rules) || obj.rules.length > 100) return false
  const rules = /** @type {Array<Record<string, unknown>>} */ (obj.rules)
  return new Set(rules.map((r) => r?.userId)).size === rules.length &&
    rules.every((r) => Boolean(r) && typeof r === 'object' && !Array.isArray(r) &&
      Object.keys(r).every((k) => ['userId', 'scope', 'groups', 'mode'].includes(k)) && id(r.userId) &&
      (!Object.hasOwn(r, 'mode') || ['ignore', 'observe'].includes(String(r.mode))) &&
      ['all', 'groups'].includes(String(r.scope)) && Array.isArray(r.groups) && r.groups.length <= 100 && r.groups.every(id))
}

/** @param {unknown} value @returns {{ enabled: boolean, rules: MemberFilterRule[] }} */
export function normalizeMemberFilter(value) {
  const obj = value && typeof value === 'object' ? /** @type {Record<string, unknown>} */ (value) : null
  const seen = new Set()
  /** @type {MemberFilterRule[]} */
  const rules = []
  for (const rawRule of Array.isArray(obj?.rules) ? obj.rules : []) {
    const r = rawRule && typeof rawRule === 'object' ? /** @type {Record<string, unknown>} */ (rawRule) : null
    if (!r || !id(r.userId) || seen.has(r.userId) || !['all', 'groups'].includes(String(r.scope)) || !Array.isArray(r.groups) || !r.groups.every(id)) continue
    seen.add(r.userId)
    rules.push({
      userId: r.userId,
      scope: r.scope === 'groups' ? 'groups' : 'all',
      groups: [...new Set(r.groups)].slice(0, 100),
      ...(Object.hasOwn(r, 'mode') ? { mode: r.mode === 'observe' ? 'observe' : 'ignore' } : {}),
    })
    if (rules.length === 100) break
  }
  return { enabled: obj?.enabled !== false, rules }
}

/**
 * @param {{ ownerQQ?: unknown, platforms?: { qq?: { ownerQQ?: unknown } }, memberFilter?: { enabled?: boolean, rules?: MemberFilterRule[] } } | null | undefined} cfg
 * @param {{ kind?: string, userId?: unknown, groupId?: unknown } | null | undefined} msg
 */
export function groupMemberRestriction(cfg, msg) {
  if (msg?.kind !== 'group' || cfg?.memberFilter?.enabled !== true) return null
  const user = String(msg.userId || '')
  const group = String(msg.groupId || '')
  const owner = String(cfg.platforms?.qq?.ownerQQ || cfg.ownerQQ || '')
  if (!id(user) || !id(group) || user === owner) return null
  const rule = (cfg.memberFilter.rules || []).find((r) => r.userId === user &&
    (r.scope === 'all' || (r.scope === 'groups' && r.groups.includes(group))))
  // 旧名单未指定模式时保持完全忽略，不能在升级时静默放入上下文。
  return rule ? (rule.mode === 'observe' ? 'observe' : 'ignore') : null
}

/** @param {Parameters<typeof groupMemberRestriction>[0]} cfg @param {Parameters<typeof groupMemberRestriction>[1]} msg */
export function ignoredGroupMember(cfg, msg) {
  return groupMemberRestriction(cfg, msg) === 'ignore'
}

/** @param {Parameters<typeof groupMemberRestriction>[0]} cfg @param {Parameters<typeof groupMemberRestriction>[1]} msg */
export function blockedGroupTrigger(cfg, msg) {
  return groupMemberRestriction(cfg, msg) !== null
}
