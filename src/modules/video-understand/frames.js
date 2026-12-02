// 视频字幕、音轨与关键帧提取辅助（基于本机 ffmpeg，带超时与体积/时长限制）。

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'

const MAX_FRAMES_HARD = 12
const SUBTITLE_EXTS = ['.srt', '.vtt', '.ass']
const TIME_RE = /^\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?.*$/

/**
 * 剥离 SRT / VTT / ASS 时间轴与格式标签，还原可读台词文本。
 * @param {unknown} raw
 * @returns {string}
 */
export function parseSubtitleText(raw) {
  const lines = String(raw || '').replace(/^\uFEFF/, '').split(/\r?\n/)
  /** @type {string[]} */
  const out = []
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line === 'WEBVTT' || /^\d+$/.test(line) || TIME_RE.test(line)) continue
    if (/^(?:NOTE|STYLE|REGION|Kind:|Language:|\[[^\]]+\]|Format:|Style:|Dialogue:\s*\d*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,)/i.test(line)) {
      if (line.startsWith('Dialogue:')) {
        const textPart = line.split(',').slice(9).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/g, ' ').trim()
        if (textPart) out.push(textPart)
      }
      continue
    }
    const clean = line
      .replace(/<[^>]+>/g, '')
      .replace(/\{[^}]+\}/g, '')
      .replace(/\\N/gi, ' ')
      .trim()
    if (clean && out.at(-1) !== clean) out.push(clean)
  }
  return out.join('\n').trim()
}

/**
 * 带超时与输出字节上限地运行一次 ffmpeg 子进程。
 * @param {string} bin
 * @param {string[]} args
 * @param {{ timeoutMs?: number, maxBytes?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<{ code: number | null, stdout: Buffer, stderr: string }>}
 */
export function runFfmpegCapture(bin, args, { timeoutMs = 20000, maxBytes = 16 * 1024 * 1024, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (!bin) return reject(new Error('未找到可用 ffmpeg'))
    if (signal?.aborted) return reject(new Error('操作已取消'))
    const proc = spawn(bin, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    /** @type {Buffer[]} */
    const out = []
    /** @type {Buffer[]} */
    const err = []
    let total = 0
    let done = false
    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL') } catch {}
      finish(new Error('ffmpeg 处理超时'))
    }, Math.max(1000, timeoutMs))
    const onAbort = () => {
      try { proc.kill('SIGKILL') } catch {}
      finish(new Error('操作已取消'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    /** @param {Error | null} [error] @param {{ code: number | null, stdout: Buffer, stderr: string }} [val] */
    function finish(error, val) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(val || { code: null, stdout: Buffer.alloc(0), stderr: '' })
    }

    proc.stdout.on('data', (/** @type {Buffer} */ chunk) => {
      total += chunk.length
      if (total > maxBytes) {
        try { proc.kill('SIGKILL') } catch {}
        return finish(new Error('ffmpeg 输出超过大小上限'))
      }
      out.push(chunk)
    })
    proc.stderr.on('data', (/** @type {Buffer} */ chunk) => {
      if (err.reduce((s, b) => s + b.length, 0) < 64 * 1024) err.push(chunk)
    })
    proc.on('error', (e) => finish(e))
    proc.on('close', (code) => {
      finish(null, { code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString('utf8') })
    })
  })
}

/**
 * 探测视频总时长（秒）；无法读取时返回 null。
 * @param {string} videoPath
 * @param {{ ffmpegPath?: string, timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<number | null>}
 */
export async function probeDurationSec(videoPath, { ffmpegPath = '', timeoutMs = 8000, signal } = {}) {
  if (!ffmpegPath || !videoPath) return null
  try {
    const res = await runFfmpegCapture(ffmpegPath, ['-i', videoPath], { timeoutMs, maxBytes: 1024 * 1024, signal })
    const m = /Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(res.stderr)
    if (!m) return null
    const sec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
    return Number.isFinite(sec) && sec > 0 ? sec : null
  } catch {
    return null
  }
}

/**
 * 尝试读取视频同目录外挂字幕或内嵌字幕流。
 * @param {string} videoPath
 * @param {{ ffmpegPath?: string, subtitles?: string, timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<string>}
 */
export async function extractSubtitleText(videoPath, { ffmpegPath = '', subtitles = '', timeoutMs = 10000, signal } = {}) {
  if (subtitles) {
    const parsed = parseSubtitleText(subtitles)
    if (parsed) return parsed
  }
  const stem = extname(videoPath) ? videoPath.slice(0, -extname(videoPath).length) : videoPath
  for (const ext of SUBTITLE_EXTS) {
    const sidecar = stem + ext
    if (!existsSync(sidecar)) continue
    try {
      const parsed = parseSubtitleText(readFileSync(sidecar, 'utf8'))
      if (parsed) return parsed
    } catch {}
  }
  if (!ffmpegPath) return ''
  try {
    const res = await runFfmpegCapture(ffmpegPath, ['-loglevel', 'error', '-i', videoPath, '-map', '0:s:0', '-f', 'srt', 'pipe:1'], {
      timeoutMs,
      maxBytes: 2 * 1024 * 1024,
      signal,
    })
    return res.code === 0 ? parseSubtitleText(res.stdout.toString('utf8')) : ''
  } catch {
    return ''
  }
}

/**
 * 提取视频音轨为 16kHz 单声道 PCM WAV（供 ASR 复用）。
 * @param {string} videoPath
 * @param {{ ffmpegPath?: string, maxDurationSec?: number, timeoutMs?: number, signal?: AbortSignal }} [opts]
 * @returns {Promise<Buffer | null>}
 */
export async function extractAudioWav(videoPath, { ffmpegPath = '', maxDurationSec = 180, timeoutMs = 20000, signal } = {}) {
  if (!ffmpegPath || !videoPath) return null
  const cap = Math.max(5, Math.min(600, Math.round(Number(maxDurationSec) || 180)))
  try {
    const res = await runFfmpegCapture(ffmpegPath, [
      '-loglevel', 'error', '-i', videoPath,
      '-vn', '-t', String(cap), '-ac', '1', '-ar', '16000', '-f', 'wav', 'pipe:1',
    ], { timeoutMs, maxBytes: 24 * 1024 * 1024, signal })
    return res.code === 0 && res.stdout.length > 44 ? res.stdout : null
  } catch {
    return null
  }
}

/**
 * @typedef {{ data: string, mediaType: 'image/jpeg', timestampSec: number }} ExtractedFrame
 * @typedef {{ ok: boolean, frames: ExtractedFrame[], durationSec?: number | null, error?: string }} ExtractFramesResult
 * @param {string} videoPath
 * @param {{
 *   ffmpegPath?: string,
 *   maxFrames?: number,
 *   maxDurationSec?: number,
 *   maxSide?: number,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   probeDuration?: (p: string, o?: Record<string, unknown>) => Promise<number | null>,
 *   grabFrame?: (timestampSec: number) => Promise<ExtractedFrame | null>,
 * }} [opts]
 * @returns {Promise<ExtractFramesResult>}
 */
export async function extractFrames(videoPath, opts = {}) {
  const ffmpegPath = String(opts.ffmpegPath || '').trim()
  if (!ffmpegPath) return { ok: false, frames: [], error: '缺少 ffmpeg，无法抽取视频关键帧' }
  const count = Math.max(1, Math.min(MAX_FRAMES_HARD, Math.round(Number(opts.maxFrames) || 4)))
  const maxSide = Math.max(256, Math.min(1280, Math.round(Number(opts.maxSide) || 768)))
  const probe = opts.probeDuration || probeDurationSec
  const rawDuration = await probe(videoPath, { ffmpegPath, signal: opts.signal }).catch(() => null)
  const capSec = Math.max(1, Number(opts.maxDurationSec) || 300)
  const span = rawDuration && rawDuration > 0 ? Math.min(rawDuration, capSec) : Math.min(12, capSec)

  /** @type {number[]} */
  const timestamps = []
  if (count === 1) timestamps.push(Number((span * 0.25).toFixed(2)))
  else {
    for (let i = 0; i < count; i++) {
      const ratio = (i + 0.5) / count
      timestamps.push(Number(Math.max(0, span * ratio).toFixed(2)))
    }
  }

  /** @type {(t: number) => Promise<ExtractedFrame | null>} */
  const grab = opts.grabFrame || (async (timestampSec) => {
    const res = await runFfmpegCapture(ffmpegPath, [
      '-loglevel', 'error', '-ss', String(timestampSec), '-i', videoPath,
      '-frames:v', '1', '-vf', `scale='min(${maxSide},iw)':-2`, '-q:v', '4',
      '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1',
    ], { timeoutMs: opts.timeoutMs ?? 15000, maxBytes: 4 * 1024 * 1024, signal: opts.signal })
    if (res.code !== 0 || !res.stdout.length) return null
    return { data: res.stdout.toString('base64'), mediaType: 'image/jpeg', timestampSec }
  })

  /** @type {ExtractedFrame[]} */
  const frames = []
  for (const t of timestamps) {
    if (opts.signal?.aborted) break
    try {
      const f = await grab(t)
      if (f && f.data) frames.push(f)
    } catch {}
  }
  if (!frames.length) return { ok: false, frames: [], durationSec: rawDuration, error: '未能从视频抽取到有效画面帧' }
  return { ok: true, frames, durationSec: rawDuration }
}
