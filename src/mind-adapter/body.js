// 身体 tick：睡眠、醒来补消息、自己吃东西；以及睡着时谁来找过她。
/**
 * @param {{
 *   mind: ReturnType<typeof import('../mind/index.js').createMind>,
 *   mem: ReturnType<typeof import('../mind/index.js').createMind>['memory'],
 *   opts: { ask?: unknown, onWakeReplay?: (list: Array<{ chatId: string, event?: unknown, owner: boolean, at: number }>) => Promise<unknown> },
 *   log: import('../../types/aurabot-mind.d.ts').MindLog,
 *   now?: unknown,
 *   isClosed: () => boolean,
 *   windowOf: (chatId: unknown) => string,
 *   deliveryChat: (chatId: string) => string,
 *   parseChat: (chatId: string) => { kind: string } | null,
 *   checkPromises: () => Promise<unknown>,
 *   dailySnapshot: () => unknown,
 *   missOwner: () => unknown,
 * }} deps
 */
export function createBody({ mind, mem, opts, log, now: _now, isClosed, windowOf, deliveryChat, parseChat, checkPromises, dailySnapshot, missOwner }) {
  let sleeping = false
  /** @type {Map<string, { event?: unknown, owner: boolean, at: number }>} */
  const missed = new Map()

  async function bodyTick() {
    if (isClosed()) return null
    const { events } = mind.body.tick()
    for (const ev of events) await handleBodyEvent(ev)
    if (!mind.body.state().asleep) { try { missOwner() } catch (error) { log.debug('想管理员出错：', error instanceof Error ? error.message : String(error)) } }
    try { await checkPromises() } catch (error) { log.debug('到点的约定出错：', error instanceof Error ? error.message : String(error)) }
    return events
  }

  /** @param {{ kind: string, at?: number, hours?: number, by?: unknown, quality?: number, wokenUp?: boolean, byChat?: unknown } & Record<string, unknown>} ev */
  async function handleBodyEvent(ev) {
    if (ev.kind === 'slept') {
      dailySnapshot()
      log.info('她睡着了')
    }
    if (ev.kind === 'ate') {
      const at = Number(ev.at) || Date.now()
      mind.motivation.satisfyWants('eat', at)
      mem.insert({ at, gist: '饿了，自己吃了点东西', kind: 'event', importance: 0.15, speaker: 'self', attention: 0.6 })
      mind.emotion.feel([{ name: '满足', intensity: 0.3, why: '吃饱了', importance: 0.2 }], { source: 'body' })
    }
    if (ev.kind === 'woke') {
      log.info(`她醒了（睡了 ${(Number(ev.hours) || 0).toFixed(1)} 小时${ev.by ? '，被叫醒' : ''}）`)
      mind.emotion.afterSleep()
      if (opts.ask && !sleeping) {
        sleeping = true
        mind.sleep({ quality: Number(ev.quality) || 0, wokenUp: Boolean(ev.wokenUp) }).catch((error) => log.warn('睡觉整理出错：', error instanceof Error ? error.message : String(error))).finally(() => { sleeping = false })
      }
      const list = [...missed.entries()].filter(([chatId]) => chatId !== windowOf(ev.byChat)).map(([chatId, x]) => ({ chatId: deliveryChat(chatId), ...x }))
      missed.clear()
      /** @param {{ chatId: string }} item */
      const group = (item) => Number(parseChat(item.chatId)?.kind === 'group')
      list.sort((a, b) => Number(b.owner) - Number(a.owner) || group(a) - group(b) || a.at - b.at)
      if (list.length && typeof opts.onWakeReplay === 'function') {
        try { await opts.onWakeReplay(list) } catch (error) { log.warn('醒来补回消息出错：', error instanceof Error ? error.message : String(error)) }
      }
    }
  }

  /** @param {string} chatId @param {{ event?: unknown, owner: boolean, at: number }} item */
  function noteMissed(chatId, item) { missed.set(chatId, item) }

  return { bodyTick, handleBodyEvent, noteMissed }
}
