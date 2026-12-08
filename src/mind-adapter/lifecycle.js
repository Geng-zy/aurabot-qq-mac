// 心智适配器启动/关闭：迁移旧数据、同步人格、快照、定时器、资源回收。
/** @param {unknown} error */
const errMsg = (error) => (error instanceof Error ? error.message : String(error))

/**
 * @param {{
 *   opts: { legacyDir?: string, heavyBusy?: () => boolean },
 *   log: import('../../types/aurabot-mind.d.ts').MindLog,
 *   mind: ReturnType<typeof import('../mind/index.js').createMind>,
 *   local: { idleCheck: () => void, stop: () => void },
 *   localEmbedding: { close?: () => void },
 *   migrateLegacy: (mind: ReturnType<typeof import('../mind/index.js').createMind>, dir: string, log: import('../../types/aurabot-mind.d.ts').MindLog) => Promise<unknown>,
 *   replayDeletionsAfterRestore: () => Promise<unknown>,
 *   outreach: { noteContact: (at: number) => void, lastContact: () => number },
 *   resolveOwnerAbsence: (at: number) => unknown,
 *   syncPersona: (reason: string) => unknown,
 *   importLegacySocial: () => unknown,
 *   inferTraits: () => Promise<unknown>,
 *   dailySnapshot: () => unknown,
 *   encodeTick: () => unknown,
 *   bodyTick: () => Promise<unknown>,
 *   innerTick: () => Promise<unknown>,
 *   inner: { abort: () => void },
 *   drain: () => unknown,
 *   isClosed: () => boolean,
 *   setClosed: () => void,
 * }} deps
 */
export function createLifecycle({ opts, log, mind, local, localEmbedding, migrateLegacy, replayDeletionsAfterRestore, outreach, resolveOwnerAbsence, syncPersona, importLegacySocial, inferTraits, dailySnapshot, encodeTick, bodyTick, innerTick, inner, drain, isClosed, setClosed }) {
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let encodeTimer = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let sleepTimer = null
  /** @type {ReturnType<typeof setInterval> | null} */
  let innerTimer = null

  async function start() {
    if (opts.legacyDir) {
      try {
        await migrateLegacy(mind, opts.legacyDir, log)
      } catch (error) {
        log.warn('旧数据迁移失败（下次启动再试）：', errMsg(error))
      }
    }
    if (isClosed()) return
    await replayDeletionsAfterRestore()
    if (isClosed()) return
    outreach.noteContact(mind.lastOwnerMessageAt())
    resolveOwnerAbsence(outreach.lastContact())
    syncPersona('migration')
    try { importLegacySocial() } catch (error) { log.warn('旧的人物印象没并进关系：', errMsg(error)) }
    inferTraits().catch((error) => log.warn('从人格卡推特质失败（下次启动再试）：', errMsg(error)))
    dailySnapshot()
    timer = setInterval(dailySnapshot, 3600000)
    timer.unref?.()
    encodeTimer = setInterval(() => { Promise.resolve(encodeTick()).catch((error) => log.warn('记忆编码出错：', errMsg(error))) }, 60000)
    encodeTimer.unref?.()
    sleepTimer = setInterval(() => { bodyTick().catch((error) => log.warn('身体推进出错：', errMsg(error))) }, 60000)
    sleepTimer.unref?.()
    innerTimer = setInterval(() => {
      innerTick().catch((error) => log.warn('内心活动出错：', errMsg(error)))
      local.idleCheck()
      if (opts.heavyBusy?.()) local.stop()
    }, 30000)
    innerTimer.unref?.()
  }

  let closing = false
  async function close() {
    if (closing) return
    closing = true
    setClosed()
    inner.abort()
    for (const t of [timer, encodeTimer, sleepTimer, innerTimer]) if (t) clearInterval(t)
    timer = encodeTimer = sleepTimer = innerTimer = null
    try { await Promise.race([Promise.resolve(drain?.()).catch(() => {}), new Promise((r) => setTimeout(r, 5000))]) } catch {}
    try { local.stop() } catch {}
    localEmbedding.close?.()
    mind.close()
  }

  return { start, close }
}
