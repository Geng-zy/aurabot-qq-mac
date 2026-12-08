// 自我：她自己决定的变化和她的自我故事（设计文档「她自己决定的变化」「自我故事」）。
// - 什么时候都可以改：人格卡原文、价值观、爱好、名字和小名、外貌描写、自我故事；也可以写「我想变成……」的目标。
// - 每次改都存一个版本（改了什么、为什么），她改的时候能看到以前改过什么。
// - 年龄、生日和「专一」由管理员在面板里设，她写不进去。
// - 自我故事（McAdams 的叙事身份）：她用自己的话写「我是怎么变成现在这样的」，重要的经历成为其中的章节；睡觉时更新。

import { parseJson } from '../memory/index.js'
import { TRAIT, TRAITS } from '../personality/traits.js'
import { MAX_PERSONA_CHARS } from '../../core/persona-limits.js'

const DAY = 86400000
/** @type {Record<string, string>} */
const WHAT = {
  persona: '人格卡', name: '名字', nickname: '小名', values: '价值观', hobbies: '爱好', looks: '外貌', story: '自我故事', goal: '想变成的样子', ownerCall: '对管理员的称呼',
}
export const SELF_FIELDS = Object.keys(WHAT)

const ROMANCE = /(喜欢上|爱上|暗恋|心动|恋人|恋爱|男朋友|女朋友|男友|女友|对象|老公|老婆|伴侣|结婚|嫁给|娶)/
const NEGATED = /(不想|不会|没有|才不|不要|拒绝|不谈|不喜欢)/
/** @param {unknown} t */
const sentences = (t) => String(t || '').split(/[。！？!?\n；;]/).map((x) => x.trim()).filter(Boolean)
/**
 * 新写进去的句子里，有没提管理员、却有恋爱说法的（「我不想谈恋爱」这种否定的不算）：「专一」开着时她写不进去。
 * 原来就有的句子不管（人格卡里本来写着的，由管理员负责）。
 * @param {string} text
 * @param {string} [before]
 * @param {string[]} [ownerWords]
 */
export function romanceElsewhere(text, before = '', ownerWords = ['管理员']) {
  const old = new Set(sentences(before))
  const words = ['管理员', ...ownerWords].map((w) => String(w || '').trim()).filter(Boolean)
  return sentences(text).some((s) => !old.has(s) && ROMANCE.test(s) && !words.some((w) => s.includes(w)) && !NEGATED.test(s))
}
/** 新文字里出现了旧文字里没有的年龄、生日说法。 @param {string} before @param {string} after */
export function touchesAge(before, after) {
  /** @param {string} t */
  const pick = (t) => new Set([...String(t || '').matchAll(/(\d{1,3})\s*(岁|周岁)|生日[^，。,\n]{0,12}|(\d{1,2})\s*月\s*(\d{1,2})\s*(日|号)\s*(出生|生)/g)].map((m) => m[0].replace(/\s+/g, '')))
  const old = pick(before)
  return [...pick(after)].some((x) => !old.has(x))
}

/**
 * @typedef {{ text: string, summary?: string, at: number, chapters: Array<{ at: number, title: string }>, shareable?: boolean, from?: string[], rebuild?: boolean }} SelfStory
 * @typedef {{ values: string, hobbies: string, looks: string, ownerCall?: string, goals: Array<{ text: string, trait: string, dir: number, at: number }>, story: SelfStory } & Record<string, unknown>} SelfProfile
 * @typedef {{ id: number, at: number, by: string, reason: string, kind?: string, data: Record<string, unknown> }} SelfVersionRow
 * @param {{
 *   store: import('../../../types/aurabot-mind.d.ts').MindStoreHandle,
 *   now: () => number,
 *   setting: (k: string) => unknown,
 *   log?: import('../../../types/aurabot-mind.d.ts').MindLog,
 *   identity: () => { name?: string, nickname?: string, exclusive?: boolean, age?: number | null, birthday?: string | null },
 *   ownerName?: () => string,
 *   onOwnerCall?: (call: string) => void,
 *   dayKey?: (at: number) => string,
 *   personaCard: () => string,
 *   setPersonaCard: (text: string, meta?: { by?: string, reason?: string, name?: string, nickname?: string }) => number,
 *   addVersion: (kind: string, data: Record<string, unknown>, meta: { by?: string, reason?: string }) => number,
 *   listVersions: (kind: string, limit?: number) => SelfVersionRow[],
 *   getVersion: (id: number) => SelfVersionRow | null,
 * }} deps
 */
export function createSelf(deps) {
  const { store, now } = deps
  /** @param {string} k */
  const setting = (k) => deps.setting?.(k)
  const log = deps.log || { debug() {}, info() {}, warn() {}, error() {} }

  /** @returns {SelfProfile} */
  function profile() {
    const p = store.get('self.profile', /** @type {Partial<SelfProfile> | null} */ (null))
    return p && typeof p === 'object' ? { values: '', hobbies: '', looks: '', goals: [], story: { text: '', summary: '', chapters: [], at: 0 }, ...p } : { values: '', hobbies: '', looks: '', goals: [], story: { text: '', chapters: [], at: 0 } }
  }
  /** @param {SelfProfile} p */
  function saveProfile(p) { store.set('self.profile', p) }
  /** 改一个自我字段时，把人格卡里同一个旧说法一起换掉；找不到旧说法就只改自我字段。 @param {unknown} before @param {unknown} after */
  function syncCard(before, after) {
    const old = String(before || '')
    const card = String(deps.personaCard() || '')
    if (!old || old === after) return card
    // 单字名字（「鱼」「猫」）做全卡替换会改坏「吃鱼/摸鱼」等内容；只同步结构化字段，不猜子串。
    if ([...old].length < 2) return card
    return card.split(old).join(String(after || ''))
  }

  // ---------- 对管理员的称呼 ----------
  /** 她现在怎么叫管理员：她自己改过就用她的，没改过用管理员一开始设的。 */
  function ownerCall() {
    return String(profile().ownerCall || deps.ownerName?.() || '管理员')
  }
  /**
   * 她现在能不能自己改对管理员的称呼：只看管理员开没开这个开关（什么时候改由她自己）。
   * @returns {true|string} 能改返回 true，不能返回原因
   */
  function canChangeOwnerCall() {
    if (setting('identity.ownerCallChange') === false) return '管理员没开「她可以自己改对你的称呼」'
    return true
  }

  /** 她以前改过什么（最近几次），改的时候给她看。 */
  function history(limit = 10) {
    return deps.listVersions('self', limit).map((v) => ({ id: v.id, at: v.at, by: v.by, what: v.data.what, reason: v.reason, after: v.data.after }))
  }

  /**
   * 改自己。by：'self' 她自己；'owner' 管理员在面板里改。
   * @param {{ what: string, content: unknown, why?: string, trait?: string, dir?: number }} c
   * @param {{ by?: string }} [opts]
   * @returns {{ ok: boolean, message: string, change?: { what: string, label: string, why: string, before: string, after: string } }}
   */
  function change(c, { by = 'self' } = {}) {
    const what = String(c?.what || '')
    if (!WHAT[what]) return { ok: false, message: '能改的是：' + Object.values(WHAT).join('、') }
    const content = String(c?.content ?? '').trim()
    const why = String(c?.why || '').trim().slice(0, 200)
    if (by === 'self' && !why) return { ok: false, message: '改自己要有理由：为什么想改？' }
    const id = deps.identity()
    const p = profile()
    const beforeSources = what === 'story' ? p.story.from || [] : []
    const before = what === 'persona' ? deps.personaCard() : what === 'name' ? id.name : what === 'nickname' ? id.nickname : what === 'story' ? p.story.text : what === 'goal' ? '' : what === 'ownerCall' ? ownerCall() : p[what] || ''
    if (what !== 'goal' && content === before) return { ok: false, message: '和现在一样，不用改' }
    if (what === 'ownerCall') {
      if (!content) return { ok: false, message: '想怎么叫他？' }
      if ([...content].length > 12) return { ok: false, message: '称呼太长了（12 个字以内）' }
      if (by === 'self') {
        const ok = canChangeOwnerCall()
        if (ok !== true) return { ok: false, message: '现在还不能改称呼：' + ok }
      }
    }
    if (by === 'self' && what !== 'ownerCall') {
      if (id.exclusive && romanceElsewhere(content, String(before || ''), [ownerCall(), deps.ownerName?.() || ''])) return { ok: false, message: '「专一」是管理员设定的：你的喜欢只给管理员，写不进喜欢别人' }
      if (touchesAge(String(before || ''), content)) return { ok: false, message: '年龄和生日只有管理员能在面板里改' }
    }
    if (what === 'name' && !content) return { ok: false, message: '名字不能是空的' }
    if ((what === 'name' || what === 'nickname') && [...content].length > 20) return { ok: false, message: '名字太长了' }
    if (what === 'persona' && [...content].length < 20) return { ok: false, message: '人格卡要写完整的（整段新的人格卡原文）' }
    const limit = what === 'persona' ? MAX_PERSONA_CHARS : what === 'story' ? 3000 : what === 'ownerCall' ? 12 : 600
    if ([...content].length > limit) return { ok: false, message: `${WHAT[what]}最多 ${limit} 字，超出的部分没有保存；请先压缩或删减。` }
    const after = content
    const reason = (by === 'self' ? '她自己改的：' : by === 'owner' ? '管理员改的：' : '') + (why || WHAT[what])
    if (what === 'persona') deps.setPersonaCard(after, { by, reason })
    else if (what === 'name') {
      const card = syncCard(id.name, after)
      deps.setPersonaCard(card, { by, reason: `改名：${before || '（没有）'} → ${after}。${why}${card !== deps.personaCard() ? '（人格卡里的旧名字已一起改掉）' : ''}`, name: after })
    } else if (what === 'nickname') {
      const card = syncCard(id.nickname, after)
      deps.setPersonaCard(card, { by, reason: `改小名：${before || '（没有）'} → ${after}。${why}${card !== deps.personaCard() ? '（人格卡里的旧小名已一起改掉）' : ''}`, nickname: after })
    } else if (what === 'goal') {
      if (!after) return { ok: false, message: '想变成什么样？' }
      const trait = c.trait && TRAIT.has(c.trait) ? c.trait : ''
      const dir = Number(c.dir) > 0 ? 1 : Number(c.dir) < 0 ? -1 : 0
      p.goals = [{ text: after.slice(0, 120), trait, dir: trait ? dir || 1 : 0, at: now() }, ...p.goals.filter((g) => g.text !== after)].slice(0, 5)
      saveProfile(p)
    } else if (what === 'ownerCall') {
      const card = syncCard(ownerCall(), after)
      p.ownerCall = after
      saveProfile(p)
      if (card !== deps.personaCard()) deps.setPersonaCard(card, { by, reason: `改称呼：${before || '（没有）'} → ${after}。${why}（人格卡里的旧称呼已一起改掉）` })
      try { deps.onOwnerCall?.(after) } catch {}
    } else if (what === 'story') {
      p.story = { ...p.story, text: after, summary: '', at: now(), shareable: by === 'owner', from: [] }
      saveProfile(p)
    } else {
      const card = syncCard(before, after)
      p[what] = after
      saveProfile(p)
      if (card !== deps.personaCard()) deps.setPersonaCard(card, { by, reason: `${WHAT[what]}更新：${String(before).slice(0, 80)} → ${after.slice(0, 80)}。${why}（人格卡里的旧说法已一起改掉）` })
    }
    deps.addVersion('self', { what, before: String(before).slice(0, 20000), after, ...(what === 'story' ? { beforeSources } : {}) }, { by, reason })
    log.info(`${by === 'self' ? '她' : '管理员'}改了${WHAT[what]}：${why.slice(0, 60)}`)
    return { ok: true, message: `改好了（${WHAT[what]}）`, change: { what, label: WHAT[what], why, before: String(before), after } }
  }

  /** 放下一个「想变成……」的目标。 @param {string} text */
  function dropGoal(text) {
    const p = profile()
    const n = p.goals.length
    p.goals = p.goals.filter((g) => g.text !== text && !g.text.includes(String(text || '')))
    saveProfile(p)
    return n !== p.goals.length
  }

  /** 退回某个「自我」版本（只退那一项）。 @param {number} versionId */
  function restore(versionId) {
    const v = deps.getVersion(versionId)
    if (v?.kind !== 'self') throw new Error('没有这个版本')
    const what = String(v.data.what || '')
    const before = v.data.before
    if (v.data.beforeInvalid || (what === 'story' && Array.isArray(v.data.beforeSources) && v.data.beforeSources.length)) return { ok: false, message: '经历生成的旧故事由睡眠整理更新，不能手动恢复' }
    if (what === 'goal') return { ok: false, message: '目标不用退回，直接删掉就行' }
    return change({ what, content: before, why: `退回到版本 ${versionId} 之前` }, { by: 'owner' })
  }

  // ---------- 自我故事 ----------
  /** @param {string | undefined} name */
  const STORY_SYSTEM = (name) => `你是${name || '她'}。你在用自己的话写「我是怎么变成现在这样的」：一条连贯的故事，第一人称，口语，像写给自己看的。
规矩：只用下面给的真实经历，不编没发生过的事；重要的经历可以成为新的一章；保留原来故事里重要的部分，可以改写、压缩；不超过 600 字。
只输出 JSON：{"story":"整段故事","chapter":"如果这次有一件事重要到算新的一章，写章节名（十个字以内），没有就空字符串"}`

  /**
   * 睡觉时：有重要的新经历就更新一次自我故事（一天最多一次）。
   * @param {{ ask: (scene: string, system: string, text: string, maxTokens: number) => Promise<string>, episodes: (opts?: { rebuild?: boolean }) => Array<{ id: string, at: number, gist: string, importance?: number }>, isVisible?: (id: string) => boolean }} o
   */
  async function updateStory({ ask, episodes, isVisible = () => true }) {
    if (typeof ask !== 'function') return null
    const p = profile()
    const rebuild = p.story.rebuild === true
    if (!rebuild && p.story.at && now() - p.story.at < DAY * 0.8) return null
    const fresh = (episodes({ rebuild }) || []).filter((e) => (rebuild || e.at > (p.story.at || 0)) && isVisible(e.id)).slice(-20)
    /** @param {number} at */
    const day = (at) => (deps.dayKey ? deps.dayKey(at) : new Date(at).toISOString().slice(0, 10))
    if (!fresh.length) {
      if (rebuild) saveProfile({ ...p, story: { ...p.story, rebuild: false } })
      return null
    }
    const id = deps.identity()
    const previous = p.story.shareable && (p.story.from || []).every(isVisible) ? p.story.text : ''
    const text = [
      `现在的故事：\n${previous || '（还没写过）'}`,
      `人格卡（你对自己的描述）：\n${deps.personaCard().slice(0, 1500)}`,
      `最近重要的经历：\n${fresh.map((e) => `- ${day(e.at)} ${e.gist}`).join('\n')}`,
    ].join('\n\n')
    const j = parseJson(await ask('selfstory', STORY_SYSTEM(id.name), text, 1500))
    const story = String(j?.story || '').trim()
    const current = profile()
    const from = [...new Set([...(previous ? p.story.from || [] : []), ...fresh.map((e) => e.id)])]
    if (!story || !from.every(isVisible) || JSON.stringify(current.story) !== JSON.stringify(p.story)) return null
    const before = p.story.text
    const chapter = String(j?.chapter || '').trim().slice(0, 20)
    const summary = String(j?.summary || '').trim().slice(0, 300)
    current.story = { text: story.slice(0, 3000), summary, at: now(), chapters: chapter ? [...p.story.chapters, { at: now(), title: chapter }].slice(-40) : p.story.chapters, shareable: true, from }
    saveProfile(current)
    deps.addVersion('self', { what: 'story', before, after: current.story.text, beforeSources: p.story.from || [], sources: from }, { by: 'sleep', reason: chapter ? `自我故事新的一章：${chapter}` : '睡觉时更新了自我故事' })
    return { chapter, length: story.length }
  }

  /** @param {string} id */
  function invalidateStory(id) {
    const p = profile()
    if (p.story.from?.includes(id)) {
      p.story = { text: '', chapters: [], from: [], at: now(), shareable: false, rebuild: true }
      saveProfile(p)
    }
    for (const v of store.prep("SELECT id, json FROM versions WHERE kind = 'self' AND instr(json, ?) > 0").all(JSON.stringify(id))) {
      const data = JSON.parse(String(v.json || '{}'))
      if (data.what !== 'story') continue
      let changed = false
      if (data.beforeSources?.includes(id)) {
        Object.assign(data, { before: '', beforeSources: [], beforeInvalid: true })
        changed = true
      }
      if (data.sources?.includes(id)) {
        Object.assign(data, { after: '', sources: [] })
        changed = true
      }
      if (changed) store.prep("UPDATE versions SET json = ?, reason = ? WHERE id = ?").run(JSON.stringify(data), '删除经历后清除故事内容', v.id)
    }
  }

  /** 放进系统提示词的「她是谁」：人格卡 + 她自己写的价值观、爱好、外貌、目标 + 自我故事摘要。
   * @param {{ isVisible?: (id: string) => boolean, publicPersona?: { card?: string, name?: string } | null }} [opts]
   */
  function prompt({ isVisible = () => true, publicPersona = null } = {}) {
    const id = deps.identity()
    const p = profile()
    if (publicPersona) return [publicPersona.card, publicPersona.name ? `你的名字是「${publicPersona.name}」。` : ''].filter(Boolean).join('\n')
    const parts = [deps.personaCard()]
    const nameLine = [id.name ? `你现在的名字是「${id.name}」` : '', id.nickname ? `小名「${id.nickname}」` : ''].filter(Boolean).join('，')
    if (nameLine) parts.push(`【你的名字】${nameLine}（如果人格卡里已经写了名字，以人格卡为准）。`)
    if (p.ownerCall) parts.push(`【你怎么叫管理员】你现在叫他「${p.ownerCall}」（这是你自己改的，以这里为准）。`)
    if (id.age !== null && id.age !== undefined) parts.push(`【年龄】你 ${id.age} 岁${id.birthday ? `，生日是 ${id.birthday}` : ''}（以这里为准）。`)
    // 人格卡是她现在的底稿；下面这些只作补充。她自己换过人格卡时，新卡优先。
    parts.push('（上面的人格卡是你现在的底稿。下面名字、称呼、年龄、自己写下的内容、习惯和故事都只是补充；和人格卡冲突时以人格卡为准，不要逐条念出来。）')
    const own = [
      p.values ? `价值观：${p.values}` : '',
      p.hobbies ? `爱好：${p.hobbies}` : '',
      p.looks ? `外貌：${p.looks}` : '',
      p.goals.length ? `想变成的样子（是目标，不是现在）：${p.goals.map((g) => g.text).join('；')}` : '',
    ].filter(Boolean)
    if (own.length) parts.push('【你自己写下的】\n' + own.join('\n'))
    const words = store.get('self.habitWords', /** @type {string[]} */ ([]))
    if (Array.isArray(words) && words.length) parts.push(`【你平时不知不觉会用的说法】${words.join('、')}（自然带一点就好，别刻意）`)
    if (p.story.text && p.story.shareable && (p.story.from || []).every(isVisible)) {
      const chars = [...p.story.text]
      const chapters = (p.story.chapters || []).slice(-3).map((x) => x.title).filter(Boolean)
      const summary = String(p.story.summary || '').trim()
      const body = summary || (chars.length > 900 ? chars.slice(-700).join('') : p.story.text)
      const head = summary ? '故事摘要：' : chars.length > 900 ? '（最近一段）' : ''
      parts.push('【你的故事（你自己写的，只作背景）】\n' + (chapters.length ? '最近几章：' + chapters.join('、') + '。\n' : '') + head + body + (summary || chars.length <= 900 ? '' : '……'))
    }
    return parts.filter((x) => String(x || '').trim()).join('\n\n')
  }

  /** 给工具说明用：她以前改过什么。 */
  function historyText(limit = 4, { includeReason = true } = {}) {
    const h = history(limit)
    if (!h.length) return '你还没改过自己。'
    return '你以前改过：' + h.map((x) => {
      const day = deps.dayKey ? deps.dayKey(x.at) : new Date(x.at).toISOString().slice(0, 10)
      const reason = includeReason ? `（${String(x.reason || '').slice(0, 40)}）` : ''
      return `${day} ${WHAT[String(x.what || '')] || x.what}${reason}`
    }).join('；')
  }

  return { profile, ownerCall, canChangeOwnerCall, change, dropGoal, restore, history, historyText, updateStory, invalidateStory, prompt, goals: () => profile().goals, WHAT, TRAITS }
}
