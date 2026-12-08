// 戳回去、静默、一轮投递入口和后台发送的排队辅助。

/**
 * @typedef {import('../security/leak-guard.js').PromptCaptureStore & { chatId?: string, publicOnly?: boolean }} TurnPromptSources
 * @param {{
 *   getConfig: () => { debug?: boolean, enabled?: boolean, dryRun?: boolean },
 *   channelOf: (chatId: string) => { caps?: { poke?: boolean }, poke?: (chatId: string, target: string) => Promise<unknown> } | null | undefined,
 *   chatInfo: (chatId: string) => { kind: string, id: string },
 *   lastPoker: Map<string, string>,
 *   lastSpeaker: Map<string, string>,
 *   captureStore: import('node:async_hooks').AsyncLocalStorage<unknown[]>,
 *   log: { info: (...a: unknown[]) => void, debug: (...a: unknown[]) => void },
 *   groupEngaged: Map<string, number>,
 *   groupEngagedRun: Map<string, number>,
 *   groupKey: (chatId: string) => string,
 *   currentPromptSources: () => TurnPromptSources | null | undefined,
 *   outputSources: Map<string, TurnPromptSources>,
 *   outputScope: import('node:async_hooks').AsyncLocalStorage<Record<string, unknown>>,
 *   deliverTurn: (chatId: string, text: string, opts?: Record<string, unknown>) => Promise<unknown>,
 *   turnSendLocks: Map<string, Promise<unknown>>,
 *   sendSegments: (chatId: string, message: Array<{ type: string, data: Record<string, unknown> }>, note: string, opts?: Record<string, unknown>) => Promise<unknown>,
 * }} deps
 */
export function createTurnHelpers({
  getConfig, channelOf, chatInfo, lastPoker, lastSpeaker, captureStore, log,
  groupEngaged, groupEngagedRun, groupKey, currentPromptSources, outputSources, outputScope,
  deliverTurn, turnSendLocks, sendSegments,
}) {
  /** @param {string} chatId */
  async function pokeBack(chatId) {
    const cfg = getConfig()
    if (channelOf(chatId)?.caps?.poke === false) return
    const info = chatInfo(chatId)
    const group = info.kind === 'group' ? info.id : ''
    const target = group ? lastPoker.get(chatId) || lastSpeaker.get(chatId) : info.id
    if (!target) return
    if (cfg.debug || !cfg.enabled || cfg.dryRun || captureStore.getStore()) return log.info(`试运行（没真戳）→ ${chatId}：戳了戳 ${target}`)
    try {
      await channelOf(chatId)?.poke?.(chatId, target)
      log.info(`${chatId}：她戳了戳 ${target}`)
      return true
    } catch (error) {
      log.debug('戳一戳失败：', error instanceof Error ? error.message : String(error))
    }
  }

  /** @param {string} chatId */
  function silenceTurn(chatId) {
    log.info(`${chatId}：她选择不说话`)
    const info = chatInfo(chatId)
    if (info.kind === 'group') {
      groupEngaged.delete(groupKey(chatId))
      groupEngagedRun.delete(groupKey(chatId))
    }
  }

  /** @param {string} chatId @param {string} text @param {{ sources?: TurnPromptSources, own?: boolean } & Record<string, unknown>} [opts] */
  function deliver(chatId, text, opts = {}) {
    const active = currentPromptSources()
    const current = opts.sources || active || outputSources.get(chatId)
    const sources = current && { ...current, system: new Map(current.system), memory: [...(current.memory || [])] }
    return outputScope.run({ chatId, sources, delivered: [], queued: 0, simulated: 0, journal: opts.own ? 'own' : 'external', blocked: false, allowPromptEcho: false }, () => deliverTurn(chatId, text, opts))
  }

  /** @param {string} chatId */
  async function whenTurnIdle(chatId) {
    const gate = turnSendLocks.get(chatId)
    if (gate) await gate.catch(() => {})
  }

  /** @param {string} chatId @param {Array<{ type: string, data: Record<string, unknown> }>} message @param {string} note @param {Record<string, unknown>} [opts] */
  async function sendBackground(chatId, message, note, opts = {}) {
    const gate = turnSendLocks.get(chatId)
    if (gate) await gate.catch(() => {})
    return sendSegments(chatId, message, note, { ...opts, system: true })
  }

  return { pokeBack, silenceTurn, deliver, whenTurnIdle, sendBackground }
}
