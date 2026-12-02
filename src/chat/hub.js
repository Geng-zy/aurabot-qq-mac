// @ts-check
// 消息中枢组合根：QQ / Telegram 等平台会话 ↔ DSH 会话。
// 装配运行时状态、媒体感知、出站投递、消息摄入、注意力和后台/子智能体轮次，保持完整对外契约。

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { ownerAuthorizationRevision } from '../core/config.js'
import { writeJson } from '../core/store.js'
import { capOutboundText, cleanOutboundSegments, cleanOutboundText, isSilence, wantsVoice } from './reply.js'
import { CHAT_STYLE_INSTRUCTION } from './reply-style.js'
import { decideGroupReply, engagedHint, pickAutoReply, policyFor, sameNameNote, topicRelevance } from './group-policy.js'
import { CODE_INSTRUCTION, DIRECT_REPLY_INSTRUCTION, MARKER_INSTRUCTION, extractReply, guardReply } from './output-guard.js'
import { checkAllowed, isOwner, levelFor, presetFor } from './access.js'
import { askModel, defaultModel, modelContextWindow, pickReasoningEffort } from '../core/llm.js'
import { forwardBody } from '../channels/qq/forward.js'
import { redact } from '../core/redact.js'
import { resolveChatModel } from './chat-model.js'
import { cleanContent, cleanText } from '../core/text.js'
import { createTitleFilter } from './title-filter.js'
import { LEGACY_PLATFORM, normChat, parseChat } from '../channels/index.js'
import { reasoningOf, rescueFromThinking, takeInterim } from './steps.js'
import { currentPromptSources, memoryPromptRanges, normalizeForMatch, withPromptCapture } from '../security/leak-guard.js'
import { checkSendableFile } from './file-policy.js'
import { indentBody, inlineLabel, quoteInline, quoteWho } from './quote-format.js'
import { createSessionEventHandler } from './session-events.js'
import { createUsageAccounting } from './usage-accounting.js'
import { createTurnState } from './turn-state.js'
import { createOnMessageHandler } from './on-message.js'
import { createNotifyEvents } from './notify-events.js'
import { createGroupContext } from './group-context.js'
import { createAttentionQueue, createAttentionRanking } from './attention.js'
import { createSessionRecovery } from './session-recovery.js'
import { createWorkspaceHelpers } from './workspace.js'
import { createSessionCreate } from './session-create.js'
import { IMAGE_SOURCE_PREFIX, WORKSPACE_DIR, WORKSPACE_TITLE, assistantReplyText, keyOf, workspaceDirOf, workspaceTitleOf } from './hub-pure.js'
import { createAgentResolve } from './agent-resolve.js'
import { createModelTarget } from './model-target.js'
import { applyContextNotes } from './context-notes.js'
import { createSessionOwnership } from './session-ownership.js'
import { createReactSticker } from './react-sticker.js'
import { createDebugSay } from './debug-say.js'
import { createMount } from './mount.js'
import { createRunSubagentTurn } from './run-subagent-turn.js'
import { createRunSystemTurn } from './run-system-turn.js'
import { SESSION_BACKOFF, isSessionBackoff } from './session-backoff.js'
import { moduleLabel, moduleOfTool, recordUsage } from '../core/usage.js'
import { createToolScope, isGuestSafeTool } from './tool-scope.js'
import { createChatLog } from './chat-log.js'
import { isPrivilegedQqTool } from './privileged-tools.js'
import { createPrivacyCleaning } from './privacy-cleaning.js'
import { createSessionArchive } from './session-archive.js'
import { createSubagentDelegation } from './subagent-delegation.js'
import { chatInfo, createHubRuntime, groupKey, sessionKey, topicKey } from './hub-runtime.js'
import { createHubMedia } from './hub-media.js'
import { createHubDelivery } from './hub-delivery.js'
import { createPushToSession } from './hub-push.js'
import { createOwnerIntake } from './owner-intake.js'

export { WORKSPACE_DIR, workspaceDirOf, WORKSPACE_TITLE, workspaceTitleOf, assistantReplyText }

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MODEL_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_MESSAGE_IMAGES = 8
const BUSY_MAX_MS = 4 * 60_000
const SESSION_BACKOFF_MS = [1, 5, 15, 30, 60].map((minutes) => minutes * 60_000)
const SYSTEM_STUCK_GRACE_MS = 5 * 60_000
const RANK = { engaged: 1, interject: 2, must: 3 }
const SOURCE_KIND = 'aurabot'
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms))

/** @typedef {Record<string, unknown>} DynamicRecord */

/**
 * 创建消息中枢实例。
 * @param {DynamicRecord} options
 */
export function createHub(options) {
  const {
    dsh, getConfig, log, channels: initialChannels, onebot, outbox, stickers, tts, buildTools,
    contextProviders, onActivity, memoryScore, onCommand, isMuted, dislikes, random = Math.random,
    moodEffects, localApi, hooks, availableModels, toolsGeneration, capabilitiesOf, mind, trashDir,
  } = /** @type {DynamicRecord & { dsh: DynamicRecord, getConfig: () => DynamicRecord, log: { info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, debug: (...a: unknown[]) => void } }} */ (options)

  const toolScope = createToolScope({ log })
  const getMind = () => /** @type {Record<string, unknown> | undefined} */ (mind)
  const ownerLabel = () => {
    try { return /** @type {{ ownerCall?: () => string } | undefined} */ (mind)?.ownerCall?.() || String(getConfig().ownerName || '管理员') } catch { return String(getConfig().ownerName || '管理员') }
  }
  const mood = () => (typeof moodEffects === 'function' ? moodEffects() : null) || { sticker: 1, voice: 1, delay: 1, chatty: 1 }
  const runtime = createHubRuntime({ dsh, getConfig, log, channels: /** @type {DynamicRecord | undefined} */ (initialChannels), onebot, outbox, getMind })
  const saveMap = (/** @type {unknown} */ m) => runtime.saveMap(m, writeJson)

  const maybeReact = createReactSticker({ getConfig, log, mind, mood, channelOf: runtime.channelOf, reactStamps: runtime.reactStamps })
  const titleFilter = createTitleFilter({
    getConfig,
    onebot: {
      call: (/** @type {string} */ a, /** @type {unknown} */ p, /** @type {unknown} */ o) => {
        const q = /** @type {{ call?: (a: string, p: unknown, o: unknown) => Promise<unknown> } | undefined} */ (/** @type {{ get: (k: string) => unknown }} */ (runtime.channels).get('qq'))
        return q?.call ? q.call(a, p, o) : Promise.reject(new Error('没有 QQ 连接'))
      },
    },
    log,
  })
  const { audienceRevision, sourcesFor, cleaningFor, noteUsage, blockSessionPrivacy, discardRejectedInputs } = createPrivacyCleaning({
    getConfig, getMind, parseChat, isOwner, currentPromptSources, outputScope: runtime.outputScope,
    outputSources: runtime.outputSources, normalizeForMatch, log, hooks: /** @type {DynamicRecord | undefined} */ (hooks),
    map: runtime.map, saveMap, sessionKey, chatOfSession: (...a) => chatOfSession(...a), groupBuf: runtime.groupBuf, groupKey, turnState: runtime.turnState,
  })
  const { logChat, chatLogDays, chatLogOf, canReadChatLog, resetPruneForTest } = createChatLog({
    getConfig, log, trashDir: typeof trashDir === 'string' ? trashDir : undefined,
    mind: /** @type {object | null} */ (mind ?? null), hooks: /** @type {object | undefined} */ (hooks), cleaningFor,
  })
  const noteSaid = (/** @type {string} */ chatId, /** @type {string} */ text) => {
    logChat(chatId, 'bot', text)
    runtime.saidElsewhere.set(chatId, [...(runtime.saidElsewhere.get(chatId) || []), { at: Date.now(), text: String(text).slice(0, 300) }].slice(-5))
  }
  const delivery = createHubDelivery({
    runtime, getConfig, getMind, hooks: /** @type {DynamicRecord | undefined} */ (hooks),
    stickers, tts, mood, onActivity: /** @type {((ev: DynamicRecord) => void) | undefined} */ (onActivity), log,
    cleaningFor, audienceRevision, capOutboundText, workspaceDirOf, MAX_IMAGE_BYTES, logChat, chatInfo, groupKey, blockSessionPrivacy,
  })
  const media = createHubMedia({
    runtime, getConfig, getMind, isOwner, localApi, dsh, log, cleaningFor,
    getTargetModel: (/** @type {DynamicRecord} */ c) => targetModel(c), MAX_IMAGE_BYTES, MAX_MESSAGE_IMAGES, MODEL_IMAGE_BYTES,
  })

  const ownerIn = (/** @type {{ senders?: Set<string>, chat?: { chatId: string, kind: string, userId: string } }} */ p) => (
    [...(p?.senders || [])].some((u) => isOwner(getConfig(), u, p.chat?.chatId))
    || (p?.chat?.kind === 'private' && isOwner(getConfig(), p.chat.userId, p.chat.chatId))
  )
  /** @type {{ priority: (id: string, p: unknown) => number, blocked: (id: string, p: unknown) => boolean, drain: () => void } | null} */
  let attentionRanking = null
  const { ownerPrivateChat, turnHasOwner, turnSenders, turnSendersAllOwner, chatOfSession, isOwnedSession } = createSessionOwnership({
    getConfig, isOwner, parseChat, turnState: runtime.turnState, sessionKey, sessionToChat: runtime.sessionToChat, map: runtime.map, mounted: runtime.mounted,
  })
  /** @type {((text: string, opts?: { timeoutMs?: number }) => Promise<unknown>) | null} */
  let debugSayImpl = null
  const debugSay = (/** @type {string} */ text, /** @type {{ timeoutMs?: number } | undefined} */ opts) => {
    debugSayImpl ||= createDebugSay({
      getConfig, ownerLabel, isBusy, log, debugWaiters: runtime.debugWaiters, busy: runtime.busy,
      pushToSession: (/** @type {Parameters<typeof pushToSession>[0]} */ c, /** @type {Parameters<typeof pushToSession>[1]} */ m, /** @type {Parameters<typeof pushToSession>[2]} */ s, /** @type {Parameters<typeof pushToSession>[3]} */ o) => pushToSession(c, m, s, o),
      release: runtime.release,
    })
    return debugSayImpl(text, opts)
  }
  const { archiveOwnedSession, archiveQuietly, resetChat, resetSessions } = createSessionArchive({
    optionalService: runtime.optionalService, log, map: runtime.map, saveMap,
    encodeForHandoff: (/** @type {string} */ chatId) => encodeForHandoff(chatId),
    sessionKey, sessionToChat: runtime.sessionToChat, turnState: runtime.turnState,
    stopTyping: (/** @type {string} */ k) => media.typingIndicator.stopTyping(k),
    clearSlowNotices: runtime.clearSlowNotices, outputSources: runtime.outputSources, release: runtime.release,
  })
  const subagentDelegation = createSubagentDelegation({
    dsh, log, agentFor: (/** @type {DynamicRecord} */ c) => agentFor(c),
    getLastOwner: () => ({ at: runtime.getLastOwnerChatAt(), chatId: runtime.getLastOwnerChatId() }),
    runSubagentTurn: (/** @type {Parameters<typeof runSubagentTurn>} */ ...a) => runSubagentTurn(...a),
  })
  const { turnSessionCurrent, rememberFinished, recoverReply, requestReplyRewrite, markRunning, clearRunning, isBusy, turnCurrent } = createTurnState({
    BUSY_MAX_MS, CHAT_STYLE_INSTRUCTION, MARKER_INSTRUCTION, SOURCE_KIND,
    archiveQuietly: (/** @type {string} */ sid) => archiveQuietly(sid), askModel, audienceRevision, busy: runtime.busy, checkAllowed,
    createSession: (/** @type {DynamicRecord} */ c, /** @type {string} */ l, /** @type {() => void} */ a) => createSession(c, l, a),
    debugWaiters: runtime.debugWaiters, deliver: (/** @type {string} */ id, /** @type {unknown} */ d, /** @type {Record<string, unknown> | undefined} */ o) => delivery.deliver(id, d, o),
    dsh, encodeForHandoff: (/** @type {string} */ chatId) => encodeForHandoff(chatId),
    getConfig, getMind, guardReply, isMuted, isSilence, levelFor, log, map: runtime.map, mounted: runtime.mounted, randomUUID,
    release: runtime.release, running: runtime.running, runningTimers: runtime.runningTimers, sessionKey, sessionToChat: runtime.sessionToChat,
    sourcesFor, stopTyping: media.typingIndicator.stopTyping, turnEpochs: runtime.turnEpochs,
    turnMaxMs: () => {
      const mins = Number(/** @type {{ turnTimeoutMinutes?: unknown } | undefined} */ (getConfig()?.chat)?.turnTimeoutMinutes)
      return !Number.isFinite(mins) ? 30 * 60_000 : mins <= 0 ? 0 : mins * 60_000
    },
    turnSeq: 0, withPromptCapture, isDisposed: runtime.isDisposed,
  })

  const onSessionEvent = createSessionEventHandler({
    sessionKey, sessionToChat: runtime.sessionToChat, chatOfSession, turnState: runtime.turnState, running: runtime.running, turnCurrent, markRunning,
    accountUsage: createUsageAccounting({ recordUsage, moduleLabel, moduleOfTool }), sessionTarget: runtime.sessionTarget, reasoningOf, assistantReplyText,
    cleaningFor, blockSessionPrivacy, log, getConfig, getMind, noteUsage, takeInterim, extractReply, guardReply, chainSend: runtime.chainSend,
    deliver: delivery.deliver, map: runtime.map, audienceRevision, release: runtime.release, rememberFinished, slowNoticeSent: runtime.slowNoticeSent,
    clearSlowNotices: runtime.clearSlowNotices, clearRunning, stopTyping: media.typingIndicator.stopTyping, rescueFromThinking, isSilence,
    requestReplyRewrite, completedTurn: (/** @type {{ reason?: { kind?: string } } | undefined} */ d) => Boolean(d?.reason && d.reason.kind === 'completed'),
    redact, recoverReply, debugWaiters: runtime.debugWaiters, turnSessionCurrent, outputSources: runtime.outputSources, turnEpochs: runtime.turnEpochs, sendChain: runtime.sendChain,
  })
  const onMessage = createOnMessageHandler({
    LEGACY_PLATFORM, addGroupImages: (...a) => addGroupImages(...a), animatedNote: media.animatedNote, bump: runtime.bump, canSeeFor: media.canUnderstandFor,
    channelOf: runtime.channelOf, checkAllowed, decideGroupReply, dislikes, enqueue: (...a) => enqueue(...a), forwardBody, getConfig,
    groupBuf: runtime.groupBuf, groupEngaged: runtime.groupEngaged, groupEngagedRun: runtime.groupEngagedRun, groupInterjects: runtime.groupInterjects,
    groupKey, groupMusts: runtime.groupMusts, groupSaid: runtime.groupSaid, hooks, imagesOf: media.imagesOf, indentBody, inlineLabel, isMuted, isOwner, log,
    logChat, maybeReact, memoryScore, mood, normChat, onActivity, onCommand, ownerAuthorizationRevision, parseChat, pending: runtime.pending,
    policyFor, privateSources: runtime.privateSources, quoteImages: media.quoteImages, quoteInline, quotedInfo: media.quotedInfo, random, recentFiles: runtime.recentFiles,
    recentMedia: runtime.recentMedia, repliedToBot: media.repliedToBot, sendSegments: delivery.sendSegments, senderLabel: media.senderLabel,
    sentIds: runtime.sentIds, sleep, stickerStash: runtime.stickerStash, stickers, titleFilter, lastPrivateAt: runtime.lastPrivateAt, topicRelevance,
    transcribe: media.transcribe, getMind, getSelfId: runtime.getSelfId, setSelfId: runtime.setSelfId, setLastChat: runtime.setLastChatAt,
    setLastOwner: runtime.setLastOwner, isDisposed: runtime.isDisposed, wantsVoice,
  })
  const { onNotice, onPoke } = createNotifyEvents({
    getConfig, channels: runtime.channels, logChat, noticesFor: runtime.noticesFor, sentIds: runtime.sentIds, isDisposed: runtime.isDisposed,
    hooks, titleFilter, channelOf: runtime.channelOf, lastPoker: runtime.lastPoker, pokeAt: runtime.pokeAt, log, onMessage: (...args) => onMessage(...args),
  })
  const resolveSessionAgent = async (/** @type {DynamicRecord} */ chat) => {
    const res = await agentFor(chat)
    if (!res.agent) throw new Error('会话未挂载')
    return {
      agent: /** @type {{ steer?: (msg: unknown) => Promise<void>, followup: (msg: unknown) => Promise<void>, cancel?: (opts: { kind: string }) => Promise<void>, whenIdle?: () => Promise<void>, session: unknown }} */ (/** @type {unknown} */ (res.agent)),
      sessionId: String(res.sessionId),
    }
  }
  const runSubagentTurn = createRunSubagentTurn({
    assertActive: runtime.assertActive, capabilitiesOf, disposeActivation: subagentDelegation.disposeActivation, getConfig,
    optionalService: runtime.optionalService, resolveTarget: (...a) => resolveTarget(...a),
    subagentParent: subagentDelegation.subagentParent, subagentParentChat: subagentDelegation.subagentParentChat, subagentRuns: subagentDelegation.subagentRuns,
  })
  const runSystemTurn = createRunSystemTurn({
    SOURCE_KIND, SYSTEM_STUCK_GRACE_MS, agentFor: resolveSessionAgent, assertActive: runtime.assertActive, cleanText, getMind,
    isDisposed: runtime.isDisposed, randomUUID, replyWaits: runtime.replyWaits, sessionKey, sourcesFor, systemFailures: runtime.systemFailures,
    systemStarting: runtime.systemStarting, systemTurns: runtime.systemTurns, turnState: runtime.turnState, withPromptCapture, log,
    optionalService: runtime.optionalService, archiveOwnedSession, unmount: (...a) => unmount(...a), mounted: runtime.mounted,
    slowNoticeSent: runtime.slowNoticeSent, clearSlowNotices: runtime.clearSlowNotices, sessionToChat: runtime.sessionToChat, map: runtime.map, saveMap,
  })
  const { addGroupImages, groupPrompt } = createGroupContext({
    IMAGE_SOURCE_PREFIX, MAX_MESSAGE_IMAGES, animatedNote: media.animatedNote, canSeeFor: media.canUnderstandFor, engagedHint, groupBuf: runtime.groupBuf,
    groupEngagedRun: runtime.groupEngagedRun, groupKey, groupName: runtime.groupName, groupRefs: runtime.groupRefs, imagesOf: media.imagesOf, indentBody,
    inlineLabel, log, pickAutoReply, quoteImages: media.quoteImages, quoteInline, quoteWho, quotedInfo: media.quotedInfo, sameNameNote,
    senderLabel: media.senderLabel, pending: runtime.pending,
  })
  attentionRanking = createAttentionRanking({
    ownerIn, getMind, attentionQueue: runtime.attentionQueue, busy: runtime.busy, pending: runtime.pending,
    flush: (/** @type {string} */ id) => { flush(id).catch(() => {}) }, isBusy, isDisposed: runtime.isDisposed,
  })
  const { enqueue, flush } = createAttentionQueue({
    MAX_MESSAGE_IMAGES, RANK, askModel, attentionBlocked: (/** @type {string} */ c, /** @type {unknown} */ p) => attentionRanking?.blocked(c, p) ?? false,
    attentionPriority: (/** @type {string} */ c, /** @type {unknown} */ p) => attentionRanking?.priority(c, p) ?? 0,
    attentionQueue: runtime.attentionQueue, attentionRetryTimers: runtime.attentionRetryTimers, bump: runtime.bump, busy: runtime.busy,
    defaultModel, dsh, flushing: runtime.flushing, getConfig, getMind, groupBuf: runtime.groupBuf, groupEngagedRun: runtime.groupEngagedRun,
    groupInterjects: runtime.groupInterjects, groupKey, groupMusts: runtime.groupMusts, groupPrompt, groupRefs: runtime.groupRefs, isBusy,
    isDisposed: runtime.isDisposed, isOwner, isSessionBackoff, lastSpeaker: runtime.lastSpeaker, log, pending: runtime.pending,
    pushToSession: (/** @type {Parameters<typeof pushToSession>[0]} */ c, /** @type {Parameters<typeof pushToSession>[1]} */ m, /** @type {Parameters<typeof pushToSession>[2]} */ s, /** @type {Parameters<typeof pushToSession>[3]} */ o) => pushToSession(c, m, s, o),
    release: runtime.release, running: runtime.running, secretaryLogs: runtime.secretaryLogs, secretaryStats: runtime.secretaryStats,
    secretaryStatsFile: runtime.secretaryStatsFile, stickerStash: runtime.stickerStash, targetModel: (...a) => targetModel(...a), turnEpochs: runtime.turnEpochs, writeJson,
  })
  const { ensureWorkspace, controller, titleFor, workspacePathOf, isCurrentWorkspacePath } = createWorkspaceHelpers({
    channels: runtime.channels, chatInfo, dsh, getConfig, groupKey, groupNames: runtime.groupNames, log, mkdirSync, ownerLabel, parseChat, workspaceDirOf, workspaceTitleOf,
  })
  const { createSession, recordAttachFailure } = createSessionCreate({
    SESSION_BACKOFF_MS, assertActive: runtime.assertActive, audienceRevision, backoffError: (...a) => backoffError(...a),
    cleanOrphan: (...a) => cleanOrphan(...a), controller, ensureWorkspace, getConfig, isDisposed: runtime.isDisposed, log,
    map: runtime.map, parseChat, presetFor, recoverSessionAttach: (...a) => recoverSessionAttach(...a),
    recoveredAttachStillCurrent: (...a) => recoveredAttachStillCurrent(...a), saveMap, sessionCreating: runtime.sessionCreating,
    sessionFailure: (...a) => sessionFailure(...a), sessionFailures: runtime.sessionFailures, titleFor, workspaceDirOf,
  })
  const { targetModel, resolveTarget, applyModel } = createModelTarget({
    availableModels, controller, defaultModel, dsh, getConfig, hooks, log, pickReasoningEffort, resolveChatModel,
  })
  const { encodeForHandoff, waitForHandoff, agentFor } = createAgentResolve({
    applyModel, archiveQuietly: (/** @type {string} */ sid) => archiveQuietly(sid), assertActive: runtime.assertActive, audienceRevision, controller,
    createSession, dsh, getConfig, getMind, keyOf, levelFor, log, map: runtime.map, modelContextWindow, mount: (...a) => mount(...a),
    optionalService: runtime.optionalService, parseChat, presetFor, resolveTarget, running: runtime.running, saveMap, sessionKey,
    sessionTarget: runtime.sessionTarget, sessionToChat: runtime.sessionToChat, targetModel, turnState: runtime.turnState, handoffEncodings: runtime.handoffEncodings,
  })
  const { ensureDebugSession, unmount, mount, applyTurnToolGate } = createMount({
    CHAT_STYLE_INSTRUCTION, CODE_INSTRUCTION, DIRECT_REPLY_INSTRUCTION, MARKER_INSTRUCTION, agentFor,
    assertActive: runtime.assertActive, buildTools, busy: runtime.busy, cleanText, contextProviders, currentPromptSources,
    getConfig, hooks, isBusy, isDisposed: runtime.isDisposed, isGuestSafeTool, isPrivilegedQqTool, levelFor, log, map: runtime.map,
    mounted: runtime.mounted, mounts: runtime.mounts, outputSources: runtime.outputSources, ownerAuthorizationRevision, ownerLabel,
    pushToSession: (/** @type {Parameters<typeof pushToSession>[0]} */ c, /** @type {Parameters<typeof pushToSession>[1]} */ m, /** @type {Parameters<typeof pushToSession>[2]} */ s, /** @type {Parameters<typeof pushToSession>[3]} */ o) => pushToSession(c, m, s, o),
    release: runtime.release, running: runtime.running, saveMap, sendText: delivery.sendText, sessionKey, slowNoticeSent: runtime.slowNoticeSent,
    slowTimers: runtime.slowTimers, sourcesFor, toolDisposers: runtime.toolDisposers, toolScope, toolsGeneration, turnSendersAllOwner, turnState: runtime.turnState,
  })
  const { sessionFailure, backoffError, systemSessionCooldown, recoveredAttachStillCurrent, recoverSessionAttach, cleanOrphan } = createSessionRecovery({
    SESSION_BACKOFF, assertActive: runtime.assertActive, dsh, isCurrentWorkspacePath, log, map: runtime.map,
    sessionFailures: runtime.sessionFailures, sessionKey, sessionToChat: runtime.sessionToChat, systemFailures: runtime.systemFailures,
    workspacePathOf, recordAttachFailure,
  })
  const pushToSession = createPushToSession({
    SOURCE_KIND, BUSY_MAX_MS, assertActive: runtime.assertActive, agentFor: resolveSessionAgent, waitForHandoff, sessionKey, turnState: runtime.turnState,
    sourcesFor, getConfig, hooks: /** @type {DynamicRecord | undefined} */ (hooks), getMind, isOwner, log, dropUnseenImages: media.dropUnseenImages,
    senderLabel: media.senderLabel, running: runtime.running, targetModel, pickReasoningEffort, dsh, applyModel, applyContextNotes, noticesFor: runtime.noticesFor,
    saidElsewhere: runtime.saidElsewhere, cleanContent, sendChain: runtime.sendChain, turnEpochs: runtime.turnEpochs, applyTurnToolGate,
    seedHistoryOnce: media.historySeeding.seedHistoryOnce, admit: media.admit, memoryPromptRanges, startTyping: media.typingIndicator.startTyping,
    outputSources: runtime.outputSources, randomUUID, withPromptCapture, markRunning, ownerPrivateChat, sessionTarget: runtime.sessionTarget,
    recoverReply, release: runtime.release, isSessionBackoff, resolveChatModel,
  })
  const receiveOwnerMessage = createOwnerIntake({
    getConfig, assertActive: runtime.assertActive, map: runtime.map, ownerLabel, checkAllowed,
    isMuted: /** @type {((chatId: string) => boolean) | undefined} */ (isMuted), transcribe: media.transcribe, fitForModel: media.fitForModel,
    getMind, log, logChat, onActivity: /** @type {((ev: DynamicRecord) => void) | undefined} */ (onActivity),
    pushToSession: (c, m, s, o) => pushToSession(c, m, s, o), running: runtime.running, turnEpochs: runtime.turnEpochs,
    touchOwnerActivity: (at, ownerChatId, owner) => {
      runtime.setLastChatAt(at)
      if (ownerChatId) { runtime.setLastOwner(at, ownerChatId); runtime.lastPrivateAt.set(owner, at) }
    },
  })

  runtime.bindHooks({
    stopTyping: media.typingIndicator.stopTyping, clearRunning, rememberFinished, flush,
    drainAttention: () => attentionRanking?.drain(),
    closeSubsystems: () => {
      delivery.fileRelay.close()
      subagentDelegation.dispose(runtime.disposedError())
      media.historySeeding.reset()
      media.typingIndicator.stopAll()
      for (const rec of Array.from(runtime.mounts)) unmount(rec)
      toolScope.closeAll()
    },
  })

  const { fileRelay: _fileRelay, ...deliveryApi } = delivery
  return {
    debugSay, systemSessionCooldown, dispose: runtime.dispose, disposeRecentMedia: () => runtime.recentMedia.dispose(),
    sessionHealth: () => [...runtime.sessionFailures.keys()].map((chatId) => ({ chatId, ...sessionFailure(chatId) })).filter((row) => row.message),
    cleanOutbound: (/** @type {string} */ chatId, /** @type {unknown} */ text) => cleanOutboundText(String(text ?? ''), cleaningFor(chatId)),
    containsProtectedText: (/** @type {string} */ chatId, /** @type {unknown} */ text) => Boolean(/** @type {{ protectedText?: (t: string) => boolean }} */ (cleaningFor(chatId)).protectedText?.(String(text ?? ''))),
    checkOutgoingPrivacy: (/** @type {string} */ chatId, /** @type {unknown} */ text) => /** @type {{ checkOutgoingPrivacy?: (c: string, t: unknown) => unknown } | undefined} */ (mind)?.checkOutgoingPrivacy?.(chatId, text),
    canReplayDelivery: (/** @type {{ chatId: string, privacyRevision?: string, params: { message?: Array<{ type: string, data?: Record<string, unknown> }> } }} */ item) => {
      const revision = audienceRevision(item.chatId)
      if (!revision) return true
      if (item.privacyRevision !== revision) return false
      const message = item.params.message || []
      return message.length > 0 && cleanOutboundSegments(message, cleaningFor(item.chatId)) === message
    },
    modelFor: targetModel, recentMedia: (/** @type {string} */ chatId, /** @type {string} */ userId) => runtime.recentMedia.get(chatId, userId),
    referenceImage: media.referenceImage, recentFiles: (/** @type {string} */ chatId) => runtime.recentFiles.get(chatId) || [], stickerOf: runtime.stickerStash.get,
    capture: runtime.capture, simulateTurn: runtime.simulateTurn, onMessage, onPoke, onSessionEvent, maybeReact,
    ...deliveryApi, pushToSession, receiveOwnerMessage,
    turnRunning: (/** @type {string} */ chatId) => runtime.running.has(String(chatId)),
    foregroundBusy: () => [...runtime.busy.keys(), ...runtime.running.keys()].some((chatId) => !chatId.startsWith('system:') && (isBusy(chatId) || runtime.running.has(chatId))),
    titleFilter, runSystemTurn, runSubagentTurn, subagentFor: subagentDelegation.subagentFor, turnSendersAllOwner,
    onNotice, turnHasOwner, turnSenders, resetChat, discardRejectedInputs,
    joinTopic: (/** @type {string} */ gid) => runtime.groupEngaged.set(topicKey(gid), Date.now() + runtime.ENGAGE_MS),
    leaveTopic: (/** @type {string} */ gid) => runtime.groupEngaged.delete(topicKey(gid)),
    chatOfSession, isOwnedSession, canSeeImages: media.canSeeFor, resetSessions, ensureDebugSession,
    checkSendableFile: (/** @type {unknown} */ cfg, /** @type {unknown} */ file) => checkSendableFile(cfg, file, workspaceDirOf),
    secretaryLog: (/** @type {string} */ chatId) => [...(runtime.secretaryLogs.get(String(chatId)) || [])],
    secretaryStats: (/** @type {string} */ chatId) => chatId ? (runtime.secretaryStats[String(chatId)] || { allowed: 0, blocked: 0, lastAt: 0 }) : { ...runtime.secretaryStats },
    lastTextOf: (/** @type {unknown} */ sessionId) => runtime.turnState.get(sessionKey(sessionId))?.lastText || '',
    quoteIdOf: (/** @type {unknown} */ sessionId) => runtime.turnState.get(sessionKey(sessionId))?.quoteId || '',
    prevTextOf: (/** @type {unknown} */ sessionId) => runtime.turnState.get(sessionKey(sessionId))?.prevText || '',
    speakersOf: (/** @type {unknown} */ sessionId) => runtime.turnState.get(sessionKey(sessionId))?.speakers || [],
    logChat, localTranscribe: media.localTranscribe, ensureWorkspace, chatLogOf, canReadChatLog,
    _resetPruneForTest: () => { resetPruneForTest() }, noteSaid, chatLogDays,
    sessions: () => runtime.map().chats, groupName: runtime.groupName, stats: () => ({ ...runtime.stats }),
    get lastChatAt() { return runtime.getLastChatAt() },
    get lastOwnerChatAt() { return runtime.getLastOwnerChatAt() },
    lastPrivateAt: (/** @type {unknown} */ qq) => runtime.lastPrivateAt.get(String(qq)) || 0,
    get lastBotToOwner() { return runtime.getLastBotToOwner() },
    get selfId() { return runtime.getSelfId() },
    channels: runtime.channels, groupNames: runtime.groupNames,
  }
}
