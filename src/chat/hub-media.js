// @ts-check
// 媒体感知与输入预备管线：引用解析、语音转写、图片缩放/准入、正在输入状态、历史补全与视觉路由。

import { parseChat } from '../channels/index.js'
import { segmentBytes } from '../core/net.js'
import { redact } from '../core/redact.js'
import { askModel, defaultModel, modelVision, visionModelOf } from '../core/llm.js'
import { toMono16k } from '../voice/wav.js'
import { asrConfigured, transcribeAudio } from '../voice/asr.js'
import { createQuoteResolver } from './quote.js'
import { createReferenceTools } from './reference.js'
import { createTranscriber } from './transcribe.js'
import { createImageTools } from './images.js'
import { createImageAdmission } from './image-admission.js'
import { createTypingIndicator } from './typing-indicator.js'
import { createHistorySeeding } from './history-seed.js'
import { createVisionRouting } from './vision-routing.js'
import { IMAGE_SOURCE_PREFIX, withoutImageBlocks } from './hub-pure.js'
import { flatHistory } from './hub-pure.js'

/**
 * @typedef {Record<string, unknown>} DynamicRecord
 */

/**
 * 装配媒体感知与会话前置辅助工具。
 * @param {object} deps
 * @param {ReturnType<typeof import('./hub-runtime.js').createHubRuntime>} deps.runtime
 * @param {() => import('../../types/aurabot-chat.d.ts').HubConfig} deps.getConfig
 * @param {() => Record<string, unknown> | null | undefined} deps.getMind
 * @param {(cfg: DynamicRecord, uid: string, chatId?: string) => boolean} deps.isOwner
 * @param {{ active: (k: string) => boolean, call: (k: string, payload: Record<string, unknown>) => Promise<unknown> } | null | undefined} deps.localApi
 * @param {import('../core/llm.js').DshLlmCtx} deps.dsh
 * @param {import('../../types/aurabot-core.d.ts').Logger} deps.log
 * @param {(chatId: string) => { protectedText?: (text: string) => boolean }} deps.cleaningFor
 * @param {(chat: { chatId: string, kind?: string, userId?: string, groupId?: string }) => { provider: string, model: string, reasoningEffort?: string } | null} deps.getTargetModel
 * @param {number} deps.MAX_IMAGE_BYTES
 * @param {number} deps.MAX_MESSAGE_IMAGES
 * @param {number} deps.MODEL_IMAGE_BYTES
 */
export function createHubMedia({
  runtime,
  getConfig,
  getMind,
  isOwner,
  localApi,
  dsh,
  log,
  cleaningFor,
  getTargetModel,
  MAX_IMAGE_BYTES,
  MAX_MESSAGE_IMAGES,
  MODEL_IMAGE_BYTES,
}) {
  /** @param {unknown} seg @param {unknown} chan @param {{ maxBytes: number, allowLocal: boolean }} opts */
  const readSegmentBytes = (seg, chan, opts) => segmentBytes(
    /** @type {Parameters<typeof segmentBytes>[0]} */ (seg),
    /** @type {Parameters<typeof segmentBytes>[1]} */ (chan),
    opts,
  )
  const { animatedNote, fitForModel, imagesOf } = createImageTools({
    getConfig,
    channelOf: runtime.channelOf,
    segmentBytes: readSegmentBytes,
    log,
    maxImageBytes: MAX_IMAGE_BYTES,
    maxMessageImages: MAX_MESSAGE_IMAGES,
    modelImageBytes: MODEL_IMAGE_BYTES,
  })
  const quotedInfo = createQuoteResolver({
    channelOf: runtime.channelOf,
    getConfig,
    selfId: runtime.getSelfId(),
    log,
  })
  const { senderLabel, quoteImages, referenceImage, repliedToBot } = createReferenceTools({
    isDisposed: runtime.isDisposed,
    disposedError: runtime.disposedError,
    getConfig,
    isOwner,
    quotedInfo,
    quoteCache: quotedInfo.cache,
    imagesOf,
    recentMedia: runtime.recentMedia,
    segmentBytes: readSegmentBytes,
    channelOf: runtime.channelOf,
    maxImageBytes: MAX_IMAGE_BYTES,
    sentIds: runtime.sentIds,
    parseChat,
  })
  const { transcribe, localTranscribe } = createTranscriber({
    getConfig,
    channelOf: runtime.channelOf,
    localApi,
    log,
    dsh,
    toMono16k,
    asrConfigured,
    transcribeAudio,
  })
  const admit = createImageAdmission({
    optionalService: runtime.optionalService,
    withoutImageBlocks,
    log,
    redact,
  })
  const typingIndicator = createTypingIndicator({
    getConfig,
    channelOf: runtime.channelOf,
    isDisposed: runtime.isDisposed,
  })
  const historySeeding = createHistorySeeding({
    sessionKey: (/** @type {unknown} */ id) => (String(id ?? '').startsWith('session-') ? String(id ?? '').slice(8) : String(id ?? '')),
    getConfig,
    cleaningFor,
    mind: getMind(),
    log,
    targetOf: parseChat,
    channelOf: runtime.channelOf,
    flatHistory,
  })
  const { canSeeFor, canUnderstandFor, dropUnseenImages } = createVisionRouting({
    dsh,
    getConfig,
    targetModel: getTargetModel,
    defaultModel,
    modelVision,
    visionModelOf,
    askModel,
    withoutImageBlocks,
    IMAGE_SOURCE_PREFIX,
    log,
  })

  return {
    quotedInfo,
    senderLabel,
    quoteImages,
    referenceImage,
    repliedToBot,
    transcribe,
    localTranscribe,
    animatedNote,
    fitForModel,
    imagesOf,
    admit,
    typingIndicator,
    historySeeding,
    canSeeFor,
    canUnderstandFor,
    dropUnseenImages,
  }
}
