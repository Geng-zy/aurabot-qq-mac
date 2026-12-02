// 三级渐进视频理解管线：字幕直读 → 音轨 ASR → FFmpeg 抽帧 + 独立 VLM 理解。
// 内置体积 / 时长 / 帧数 / 超时护栏，并以内容哈希缓存分析结果，失败时优雅降级。

import { createHash } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { asrConfigured, transcribeAudio } from '../../voice/asr.js'
import { visionModelOf } from '../../core/llm.js'
import { extractAudioWav, extractFrames, extractSubtitleText, probeDurationSec } from './frames.js'

const MAX_CACHE_ENTRIES = 64
const DEFAULT_MAX_FILE_MB = 100
const DEFAULT_MAX_DURATION_SEC = 300
const DEFAULT_MAX_FRAMES = 6
const DEFAULT_TIMEOUT_MS = 45_000
const MIN_MEANINGFUL_TEXT = 8

/** @param {unknown} error */
const errMsg = (error) => (error instanceof Error ? error.message : String(error))

/**
 * 流式计算视频文件 SHA-256 摘要，避免大文件同步一次性读入阻塞事件循环。
 * @param {string} filePath
 * @returns {Promise<string>}
 */
function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

/** @param {string} text @returns {boolean} */
const hasMeaningfulText = (text) => text.replace(/\s+/g, '').length >= MIN_MEANINGFUL_TEXT

/** @param {number} timeoutMs @param {AbortSignal} [signal] */
function combinedSignal(timeoutMs, signal) {
  const timer = AbortSignal.timeout(Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS))
  return signal ? AbortSignal.any([signal, timer]) : timer
}

/**
 * @typedef {{
 *   ok: boolean,
 *   source: 'subtitle' | 'asr' | 'vlm' | 'cache' | 'none',
 *   summary: string,
 *   cached: boolean,
 *   transcript?: string,
 *   framesCount?: number,
 *   durationSec?: number | null,
 *   error?: string,
 * }} UnderstandResult
 * @typedef {{
 *   cacheFile?: string,
 *   getConfig?: () => Record<string, unknown>,
 *   ffmpegPath?: () => string,
 *   ask?: (opts: { system?: string, text: string, maxTokens?: number, images?: Array<{ data: string, mediaType: string }>, model?: { provider: string, model: string } }) => Promise<string>,
 *   log?: import('../../../types/aurabot-core.d.ts').Logger | { debug?: (...a: unknown[]) => void, info?: (...a: unknown[]) => void, warn?: (...a: unknown[]) => void, error?: (...a: unknown[]) => void },
 *   probeDuration?: typeof probeDurationSec,
 *   extractSubtitle?: typeof extractSubtitleText,
 *   extractAudio?: typeof extractAudioWav,
 *   extractFramesImpl?: typeof extractFrames,
 *   transcribe?: typeof transcribeAudio,
 * }} PipelineDeps
 * @param {PipelineDeps} deps
 */
export function createVideoUnderstandPipeline(deps) {
  const {
    cacheFile = '',
    getConfig = () => ({}),
    ffmpegPath = () => '',
    ask,
    log,
    probeDuration = probeDurationSec,
    extractSubtitle = extractSubtitleText,
    extractAudio = extractAudioWav,
    extractFramesImpl = extractFrames,
    transcribe,
  } = deps

  /** @type {Map<string, Omit<UnderstandResult, 'cached'>>} */
  const memoryCache = new Map()
  let cacheLoaded = false

  function loadCache() {
    if (cacheLoaded) return
    cacheLoaded = true
    if (!cacheFile || !existsSync(cacheFile)) return
    try {
      const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'))
      const items = Array.isArray(parsed?.entries) ? parsed.entries : []
      for (const item of items.slice(-MAX_CACHE_ENTRIES)) {
        if (item && typeof item.key === 'string' && item.result && typeof item.result === 'object') {
          memoryCache.set(item.key, item.result)
        }
      }
    } catch {}
  }

  function flushCache() {
    if (!cacheFile) return
    try {
      mkdirSync(dirname(cacheFile), { recursive: true })
      const entries = [...memoryCache.entries()].slice(-MAX_CACHE_ENTRIES).map(([key, result]) => ({ key, result }))
      writeFileSync(cacheFile, JSON.stringify({ version: 1, entries }, null, 2))
    } catch {}
  }

  /** @param {string} key @param {Omit<UnderstandResult, 'cached'>} result */
  function writeCache(key, result) {
    loadCache()
    if (memoryCache.has(key)) memoryCache.delete(key)
    memoryCache.set(key, result)
    while (memoryCache.size > MAX_CACHE_ENTRIES) {
      const oldest = memoryCache.keys().next().value
      if (!oldest) break
      memoryCache.delete(oldest)
    }
    flushCache()
  }

  /**
   * @param {string} kind
   * @param {string} rawText
   * @param {string} prompt
   * @param {boolean} summarize
   */
  async function summarizeTranscript(kind, rawText, prompt, summarize) {
    const trimmed = rawText.trim().slice(0, 6000)
    if (!summarize || typeof ask !== 'function') return trimmed
    try {
      const reply = await ask({
        system: '你是严谨的视频内容分析助手。根据提供的文本准确概括主题、关键画面/内容事件和结论，简明扼要，不要编造不存在的情节。',
        text: `${prompt || '请概括这段视频的主要内容：'}\n\n【${kind}内容】\n${trimmed}`,
        maxTokens: 400,
      })
      return String(reply || '').trim() || trimmed
    } catch (error) {
      log?.warn?.(`视频${kind}总结退回原文：`, errMsg(error))
      return trimmed
    }
  }

  /**
   * 理解本地视频文件：按「字幕直读 → 音轨 ASR → FFmpeg 抽帧 VLM」三级递进，带护栏与缓存。
   * @param {string} videoPath
   * @param {{
   *   subtitles?: string,
   *   prompt?: string,
   *   mode?: 'auto' | 'subtitle' | 'asr' | 'vlm',
   *   maxFrames?: number,
   *   maxDurationSec?: number,
   *   maxFileMB?: number,
   *   timeoutMs?: number,
   *   summarize?: boolean,
   *   skipCache?: boolean,
   *   signal?: AbortSignal,
   * }} [opts]
   * @returns {Promise<UnderstandResult>}
   */
  async function understand(videoPath, opts = {}) {
    const filePath = String(videoPath || '').trim()
    if (!filePath || !existsSync(filePath)) {
      return { ok: false, source: 'none', summary: '', cached: false, error: '视频文件不存在' }
    }
    let sizeBytes = 0
    try {
      const st = statSync(filePath)
      if (!st.isFile()) return { ok: false, source: 'none', summary: '', cached: false, error: '目标不是可读的视频文件' }
      sizeBytes = st.size
    } catch (error) {
      return { ok: false, source: 'none', summary: '', cached: false, error: `无法读取视频属性：${errMsg(error)}` }
    }

    const maxFileMB = Math.max(0.01, Number(opts.maxFileMB) || DEFAULT_MAX_FILE_MB)
    if (sizeBytes <= 0) return { ok: false, source: 'none', summary: '', cached: false, error: '视频文件为空' }
    if (sizeBytes > maxFileMB * 1024 * 1024) {
      return { ok: false, source: 'none', summary: '', cached: false, error: `视频体积超过上限（${maxFileMB} MB）` }
    }

    const maxDurationSec = Math.max(5, Number(opts.maxDurationSec) || DEFAULT_MAX_DURATION_SEC)
    const maxFrames = Math.max(1, Math.min(12, Math.round(Number(opts.maxFrames) || DEFAULT_MAX_FRAMES)))
    const timeoutMs = Math.max(1000, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS)
    const mode = opts.mode || 'auto'
    const summarize = opts.summarize !== false
    const prompt = String(opts.prompt || '').trim()

    let fileHash = ''
    try {
      fileHash = await hashFileSha256(filePath)
    } catch (error) {
      return { ok: false, source: 'none', summary: '', cached: false, error: `读取视频内容失败：${errMsg(error)}` }
    }

    const cacheKey = createHash('sha256')
      .update(JSON.stringify({ fileHash, mode, maxFrames, maxDurationSec, summarize, prompt, subtitles: opts.subtitles || '' }))
      .digest('hex')

    if (!opts.skipCache) {
      loadCache()
      const hit = memoryCache.get(cacheKey)
      if (hit) return { ...hit, cached: true }
    }

    const signal = combinedSignal(timeoutMs, opts.signal)
    const ffmpeg = String(ffmpegPath() || '').trim()
    const cfg = /** @type {Record<string, unknown>} */ (getConfig() || {})
    const durationSec = ffmpeg ? await probeDuration(filePath, { ffmpegPath: ffmpeg, signal }).catch(() => null) : null
    if (durationSec !== null && durationSec > maxDurationSec && mode !== 'subtitle') {
      return { ok: false, source: 'none', summary: '', cached: false, durationSec, error: `视频时长 ${Math.round(durationSec)}s 超过上限（${maxDurationSec}s）` }
    }

    // 第 1 级：字幕直读（同名 .srt/.vtt/.ass 或内嵌字幕轨）
    if (mode === 'auto' || mode === 'subtitle') {
      const subText = await extractSubtitle(filePath, { ffmpegPath: ffmpeg, subtitles: opts.subtitles, signal }).catch(() => '')
      if (hasMeaningfulText(subText)) {
        const summary = await summarizeTranscript('字幕', subText, prompt, summarize)
        /** @type {Omit<UnderstandResult, 'cached'>} */
        const res = { ok: true, source: 'subtitle', summary, transcript: subText, durationSec }
        writeCache(cacheKey, res)
        return { ...res, cached: false }
      }
      if (mode === 'subtitle') {
        return { ok: false, source: 'subtitle', summary: '', cached: false, durationSec, error: '未检测到可用字幕' }
      }
    }

    // 第 2 级：音轨提取 + ASR（复用 src/voice/asr.js）
    const voiceCfg = /** @type {{ asrApi?: Record<string, unknown> }} */ (cfg.voice && typeof cfg.voice === 'object' ? cfg.voice : {})
    const canAsr = typeof transcribe === 'function' || asrConfigured(voiceCfg)
    if ((mode === 'auto' || mode === 'asr') && ffmpeg && canAsr) {
      const wav = await extractAudio(filePath, { ffmpegPath: ffmpeg, maxDurationSec, timeoutMs, signal }).catch(() => null)
      if (wav && wav.length) {
        try {
          const runAsr = transcribe || transcribeAudio
          /** @type {import('../../../types/aurabot-core.d.ts').Logger} */
          const noopLogger = { debug() {}, info() {}, warn() {}, error() {}, child: () => noopLogger }
          /** @type {import('../../../types/aurabot-core.d.ts').Logger | undefined} */
          const asrLogger = log ? {
            debug: (...a) => log.debug?.(...a),
            info: (...a) => ('info' in log && typeof log.info === 'function' ? log.info(...a) : undefined),
            warn: (...a) => log.warn?.(...a),
            error: (...a) => ('error' in log && typeof log.error === 'function' ? log.error(...a) : undefined),
            child: () => asrLogger || noopLogger,
          } : undefined
          const transcript = await runAsr(wav, voiceCfg, asrLogger, { timeoutMs })
          if (hasMeaningfulText(transcript)) {
            const summary = await summarizeTranscript('语音转写', transcript, prompt, summarize)
            /** @type {Omit<UnderstandResult, 'cached'>} */
            const res = { ok: true, source: 'asr', summary, transcript, durationSec }
            writeCache(cacheKey, res)
            return { ...res, cached: false }
          }
        } catch (error) {
          log?.warn?.('视频音轨 ASR 失败，降级至关键帧 VLM：', errMsg(error))
        }
      }
      if (mode === 'asr') {
        return { ok: false, source: 'asr', summary: '', cached: false, durationSec, error: '音轨识别未得到有效语音文本' }
      }
    }

    // 第 3 级：FFmpeg 抽帧 + 独立 VLM 理解（复用 visionModel 配置）
    const frameResult = await extractFramesImpl(filePath, {
      ffmpegPath: ffmpeg,
      maxFrames,
      maxDurationSec,
      timeoutMs,
      signal,
      probeDuration: async () => durationSec,
    })
    if (!frameResult.ok || !frameResult.frames.length) {
      return {
        ok: false,
        source: 'vlm',
        summary: '',
        cached: false,
        durationSec,
        error: frameResult.error || '无法读取视频画面或缺少 ffmpeg',
      }
    }

    const visionTarget = visionModelOf(/** @type {import('../../core/llm.js').LlmCfg} */ (cfg))
    const modelCfg = cfg.model && typeof cfg.model === 'object' ? /** @type {{ vision?: string }} */ (cfg.model) : {}
    if (modelCfg.vision === 'off' && !visionTarget) {
      return {
        ok: false,
        source: 'vlm',
        summary: '',
        cached: false,
        framesCount: frameResult.frames.length,
        durationSec,
        error: '视觉理解已关闭且未配置独立 visionModel',
      }
    }
    if (typeof ask !== 'function') {
      return {
        ok: false,
        source: 'vlm',
        summary: '',
        cached: false,
        framesCount: frameResult.frames.length,
        durationSec,
        error: '当前运行环境不支持模型调用',
      }
    }

    try {
      const images = frameResult.frames.map((f) => ({ data: f.data, mediaType: f.mediaType }))
      const timeHint = frameResult.frames.map((f, i) => `#${i + 1}@${f.timestampSec}s`).join(', ')
      const reply = await ask({
        system: '你是客观的视频画面分析助手。根据按时间顺序抽取的关键帧，描述画面主体、动作变化、文字信息与画面质量，不臆测未出现的内容。',
        text: `${prompt || '请分析这段视频关键帧展示的画面内容与整体表现：'}\n（共 ${images.length} 帧，采样时间点：${timeHint}）`,
        maxTokens: 600,
        images,
        ...(visionTarget ? { model: visionTarget } : {}),
      })
      const summary = String(reply || '').trim()
      if (!summary) {
        return {
          ok: false,
          source: 'vlm',
          summary: '',
          cached: false,
          framesCount: images.length,
          durationSec,
          error: '视觉模型未返回有效描述',
        }
      }
      /** @type {Omit<UnderstandResult, 'cached'>} */
      const res = { ok: true, source: 'vlm', summary, framesCount: images.length, durationSec }
      writeCache(cacheKey, res)
      return { ...res, cached: false }
    } catch (error) {
      return {
        ok: false,
        source: 'vlm',
        summary: '',
        cached: false,
        framesCount: frameResult.frames.length,
        durationSec,
        error: `视觉模型理解失败：${errMsg(error)}`,
      }
    }
  }

  function stats() {
    loadCache()
    let bytes = 0
    if (cacheFile && existsSync(cacheFile)) {
      try { bytes = statSync(cacheFile).size } catch {}
    }
    return { entries: memoryCache.size, maxEntries: MAX_CACHE_ENTRIES, cacheBytes: bytes }
  }

  function clearCache() {
    loadCache()
    const cleared = memoryCache.size
    memoryCache.clear()
    flushCache()
    return { cleared }
  }

  return {
    understand,
    /** @param {string} videoPath @param {Parameters<typeof extractFrames>[1]} [o] */
    extractFrames: (videoPath, o = {}) => extractFramesImpl(videoPath, { ffmpegPath: ffmpegPath(), ...o }),
    stats,
    clearCache,
  }
}
