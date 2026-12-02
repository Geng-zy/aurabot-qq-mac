// @ts-check
// 出站投递与消息装配管线：文本、语音、语音文件、文件（含中继）、表情包、图片与轮次多气泡投递。

import { dataDir } from '../core/store.js'
import { fetchImage } from '../core/net.js'
import { createFileRelay } from './file-relay.js'
import { localImageBlocked } from './file-policy.js'
import { createFileSender } from './send-file.js'
import { createImageSender } from './send-image.js'
import { createStickerSender } from './send-sticker.js'
import { createTextSender } from './send-text.js'
import { createVoiceSender } from './send-voice.js'
import { audioDurationSec, createVoiceFileSender } from './voice-file.js'
import { createOnDelivered } from './on-delivered.js'
import { createSendSegments } from './send-segments.js'
import { createReplyJournal } from './reply-journal.js'
import { createDeliverTurn } from './deliver-turn.js'
import { createTurnHelpers } from './turn-helpers.js'
import { parseChat, normChat } from '../channels/index.js'
import {
  bubbleDelay,
  cleanOutboundSegments,
  cleanOutboundText,
  deliveredItems,
  itemsToLine,
  parseReply,
} from './reply.js'
import { polishChatProse } from './reply-style.js'
import { guardReply } from './output-guard.js'
import { expandMentions, hasMention } from './mentions.js'
import { stripFaceTags } from './tags.js'
import { currentPromptSources } from '../security/leak-guard.js'

/**
 * @typedef {Record<string, unknown>} DynamicRecord
 */

/**
 * 装配消息中枢的出站投递能力与回复日志。
 * @param {object} deps
 * @param {ReturnType<typeof import('./hub-runtime.js').createHubRuntime>} deps.runtime
 * @param {() => DynamicRecord} deps.getConfig
 * @param {() => unknown} deps.getMind
 * @param {DynamicRecord | undefined} deps.hooks
 * @param {unknown} deps.stickers
 * @param {unknown} deps.tts
 * @param {unknown} deps.mood
 * @param {((ev: DynamicRecord) => void) | undefined} deps.onActivity
 * @param {{ info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, debug: (...a: unknown[]) => void }} deps.log
 * @param {(chatId: string) => unknown} deps.cleaningFor
 * @param {(chatId: string) => string} deps.audienceRevision
 * @param {typeof import('../security/outbound-clean.js').capOutboundText} deps.capOutboundText
 * @param {(cfg: DynamicRecord | undefined, platform?: string) => string} deps.workspaceDirOf
 * @param {number} deps.MAX_IMAGE_BYTES
 * @param {(chatId: string, who: string, text: string) => void} deps.logChat
 * @param {(chatId: string) => DynamicRecord} deps.chatInfo
 * @param {(chatId: string) => string} deps.groupKey
 * @param {(chatId: string, key: string) => void} deps.blockSessionPrivacy
 */
export function createHubDelivery({
  runtime,
  getConfig,
  getMind,
  hooks,
  stickers,
  tts,
  mood,
  onActivity,
  log,
  cleaningFor,
  audienceRevision,
  capOutboundText,
  workspaceDirOf,
  MAX_IMAGE_BYTES,
  logChat,
  chatInfo,
  groupKey,
  blockSessionPrivacy,
}) {
  const fileRelay = createFileRelay({ host: () => String(/** @type {DynamicRecord | undefined} */ (getConfig().files)?.relayHost || ''), log })
  /** @param {unknown} chatId */
  const targetOf = (chatId) => parseChat(chatId)
  /** @param {unknown} replyId */
  const quote = (replyId) => (replyId ? [{ type: 'reply', data: { id: String(replyId) } }] : [])
  /**
   * @param {unknown} userId
   * @param {{ type: string, data?: { qq?: unknown } }[]} [segs]
   */
  const mention = (userId, segs = []) => (
    userId && !segs.some((s) => s.type === 'at' && String(s.data?.qq) === String(userId))
      ? [{ type: 'at', data: { qq: String(userId) } }, { type: 'text', data: { text: ' ' } }]
      : []
  )

  const onDelivered = createOnDelivered({
    isDisposed: runtime.isDisposed,
    parseChat,
    sentIds: runtime.sentIds,
    mind: getMind(),
    log,
    recordReply: (...args) => recordReply(...args),
    deliveredItems,
    bump: runtime.bump,
  })

  const sendSegments = createSendSegments({
    isDisposed: runtime.isDisposed,
    targetOf,
    cleaningFor,
    cleanOutboundSegments,
    hooks,
    log,
    outputScope: runtime.outputScope,
    audienceRevision,
    getMind,
    capOutboundText,
    captureStore: runtime.captureStore,
    getConfig,
    channelOf: runtime.channelOf,
    privateSources: runtime.privateSources,
    normChat,
    deliveredItems,
    onDelivered,
    bump: runtime.bump,
    failStore: runtime.failStore,
  })

  const sendText = createTextSender({
    cleanOutboundText,
    cleaningFor,
    channelOf: runtime.channelOf,
    getConfig,
    stripFaceTags,
    chatInfo,
    hasMention,
    membersOf: runtime.membersOf,
    expandMentions,
    quote,
    mention,
    sendSegments,
    definiteFailure: runtime.definiteFailure,
    log,
  })

  const sendVoice = createVoiceSender({
    cleanOutboundText,
    cleaningFor,
    channelOf: runtime.channelOf,
    getConfig,
    audienceRevision,
    outputScope: runtime.outputScope,
    mind: getMind(),
    tts,
    sendText,
    sendSegments,
    log,
    failStore: runtime.failStore,
    definiteFailure: runtime.definiteFailure,
  })

  const sendVoiceFile = createVoiceFileSender({
    isDisposed: runtime.isDisposed,
    channelOf: runtime.channelOf,
    getConfig,
    sendSegments,
    durationOf: (/** @type {string} */ file) => audioDurationSec(file, getConfig),
  })

  const sendFile = createFileSender({
    isDisposed: runtime.isDisposed,
    getConfig,
    targetOf,
    channelOf: runtime.channelOf,
    definiteFailure: runtime.definiteFailure,
    cleanOutboundText,
    cleaningFor,
    captureStore: runtime.captureStore,
    fileRelay,
    bump: runtime.bump,
    log,
    workspaceDirOf,
  })

  const sendSticker = createStickerSender({
    channelOf: runtime.channelOf,
    getConfig,
    stickers,
    sendSegments,
    quote,
    mention,
    bump: runtime.bump,
  })

  const sendImage = createImageSender({
    isDisposed: runtime.isDisposed,
    getConfig,
    quote,
    mention,
    sendSegments,
    log,
    definiteFailure: runtime.definiteFailure,
    fetchImage,
    maxBytes: MAX_IMAGE_BYTES,
  })

  const recordReply = createReplyJournal({
    chatInfo,
    groupKey,
    groupSaid: runtime.groupSaid,
    groupEngaged: runtime.groupEngaged,
    engageMs: runtime.ENGAGE_MS,
    logChat,
    saidElsewhere: runtime.saidElsewhere,
    getConfig,
    itemsToLine,
    onActivity,
    touchLastChat: () => { runtime.setLastChatAt(Date.now()) },
    touchPrivate: (/** @type {string} */ id) => runtime.lastPrivateAt.set(id, Date.now()),
    setLastBotToOwner: runtime.setLastBotToOwner,
  })

  const deliverTurn = createDeliverTurn({
    audienceRevision,
    blockSessionPrivacy,
    bubbleDelay,
    capOutboundText,
    chatInfo,
    cleanOutboundSegments,
    cleanOutboundText,
    cleaningFor,
    dataDir,
    failStore: runtime.failStore,
    getConfig,
    groupKey,
    groupRefs: runtime.groupRefs,
    guardReply,
    hooks,
    isDisposed: runtime.isDisposed,
    localImageBlocked,
    log,
    mood,
    outputScope: runtime.outputScope,
    parseReply,
    pause: runtime.pause,
    polishChatProse,
    sendImage: (...a) => sendImage(...a),
    sendSticker: (...a) => sendSticker(...a),
    sendText: (...a) => sendText(...a),
    sendVoice: (...a) => sendVoice(...a),
    silenceTurn: (...a) => silenceTurn(...a),
    stickers,
    turnSendLocks: runtime.turnSendLocks,
    workspaceDirOf,
    getMind,
    recordReply: (...a) => recordReply(...a),
    pokeBack: (...a) => pokeBack(...a),
  })

  const { pokeBack, silenceTurn, deliver, whenTurnIdle, sendBackground } = createTurnHelpers({
    getConfig,
    channelOf: runtime.channelOf,
    chatInfo,
    lastPoker: runtime.lastPoker,
    lastSpeaker: runtime.lastSpeaker,
    captureStore: runtime.captureStore,
    log,
    groupEngaged: runtime.groupEngaged,
    groupEngagedRun: runtime.groupEngagedRun,
    groupKey,
    currentPromptSources,
    outputSources: runtime.outputSources,
    outputScope: runtime.outputScope,
    deliverTurn,
    turnSendLocks: runtime.turnSendLocks,
    sendSegments,
  })

  return {
    fileRelay,
    onDelivered,
    sendSegments,
    sendText,
    sendVoice,
    sendVoiceFile,
    sendFile,
    sendSticker,
    sendImage,
    deliver,
    whenTurnIdle,
    sendBackground,
  }
}
