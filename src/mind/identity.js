// 她是谁：名字、小名、年龄与生日、时区、专一开关、以及「谁是管理员」与唤醒词。
// 从 mind/index.js 抽出来：这一支只读设置与 self，再加 id 归一与记忆的可见性重算。

import { currentAge, isBirthday } from './clock.js'

/**
 * @param {{
 *   store: { get: <T>(k: string, def?: T) => T },
 *   now: () => number,
 *   settings: () => Record<string, import('./params.js').ParamValue>,
 *   canon: (id: unknown) => string,
 *   getOwnerId: () => string,
 *   setOwnerId: (id: string) => void,
 *   getMemory: () => { touchAudience: () => void },
 * }} deps
 */
export function createIdentity({ store, now, settings, canon, getOwnerId, setOwnerId, getMemory }) {
  function identity() {
    const s = settings()
    const t = now()
    const ageVal = s['identity.age'] === null || s['identity.age'] === undefined ? null : Number(s['identity.age'])
    const tz = String(s['identity.timezone'] || 'Asia/Shanghai')
    const birthday = String(s['identity.birthday'] || '')
    const age = currentAge({ age: ageVal, setAt: store.get('identity.ageSetAt', 0), birthday }, t, tz)
    const self = store.get('self', { name: '', nickname: '' })
    return {
      name: self.name || '',
      nickname: self.nickname || '',
      age,
      birthday,
      isBirthdayToday: isBirthday(t, tz, birthday),
      timezone: tz,
      exclusive: s['identity.exclusive'] !== false,
      // 满 18 岁才有性欲；没填年龄按未满处理
      sexualDesire: age !== null && age >= 18,
      get ownerId() { return getOwnerId() },
    }
  }
  /** @param {unknown} id */
  function setOwner(id) {
    const next = canon(id)
    if (next === getOwnerId()) return
    setOwnerId(next)
    getMemory().touchAudience()
  }
  /** @param {unknown} personId */
  function isOwner(personId) {
    return Boolean(getOwnerId()) && canon(personId) === getOwnerId()
  }
  /** 名字和小名（她改名后自动跟着变），加上管理员额外加的昵称。 @param {string[]} [extra] */
  function wakeWords(extra = []) {
    const { name, nickname } = identity()
    return [...new Set([name, nickname, ...extra].map((x) => String(x || '').trim()).filter(Boolean))]
  }


  return { identity, setOwner, isOwner, wakeWords }
}
