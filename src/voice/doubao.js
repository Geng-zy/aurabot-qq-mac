// 火山引擎 / 豆包（Doubao）TTS v3 单向流式 HTTP 合成引擎（零运行时依赖）。
// 官方端点：POST https://openspeech.bytedance.com/api/v3/tts/unidirectional
// 鉴权支持 X-Api-Key 或 X-Api-App-Id + X-Api-Access-Key，根据音色特征自动匹配 seed-tts-2.0 / seed-tts-1.0。

import { randomUUID } from 'node:crypto'
import { assertPublicUrl } from '../core/net.js'

export const DOUBAO_DEFAULT_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional'

/** 精选经过官方接口核验的豆包预置音色列表，面板可直接筛选/试听。 @type {Array<{ id: string, name: string, version: '2.0' | '1.0', resourceId: string, gender: 'female' | 'male', desc: string }>} */
export const DOUBAO_PRESET_VOICES = [
  { id: 'zh_female_vv_uranus_bigtts', name: 'Vivi 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'female', desc: '温和自然女声（通用推荐）' },
  { id: 'zh_female_xiaohe_uranus_bigtts', name: '小何 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'female', desc: '清脆利落助手女声' },
  { id: 'zh_female_qingxinnvsheng_uranus_bigtts', name: '清新女声 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'female', desc: '轻松治愈日常女声' },
  { id: 'zh_female_cancan_uranus_bigtts', name: '灿灿 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'female', desc: '知性温柔对话女声' },
  { id: 'zh_female_sajiaoxuemei_uranus_bigtts', name: '撒娇学妹 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'female', desc: '偏俏皮撒娇女声' },
  { id: 'zh_male_m191_uranus_bigtts', name: '云舟 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'male', desc: '成熟稳重男声' },
  { id: 'zh_male_taocheng_uranus_bigtts', name: '小天 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'male', desc: '阳光青年男声' },
  { id: 'en_female_dacey_uranus_bigtts', name: 'Dacey 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'female', desc: '英文自然女声' },
  { id: 'en_male_tim_uranus_bigtts', name: 'Tim 2.0', version: '2.0', resourceId: 'seed-tts-2.0', gender: 'male', desc: '英文自然男声' },
  { id: 'zh_female_tianmeiyuexuan_moon_bigtts', name: '甜美悦萱 1.0', version: '1.0', resourceId: 'seed-tts-1.0', gender: 'female', desc: '甜美明亮 1.0 音色' },
  { id: 'zh_female_vv_fast_bigtts', name: 'Vivi Fast 1.0', version: '1.0', resourceId: 'seed-tts-1.0', gender: 'female', desc: '低延迟 1.0 音色' },
]

/** @param {unknown} e */
const errMsg = (e) => (e instanceof Error ? e.message : String(e))

/**
 * 根据音色 ID 与配置自动解析所需的 X-Api-Resource-Id（避免 1.0/2.0 不匹配报错 55000000）。
 * @param {string} voiceType
 * @param {string} [modelVersion]
 * @param {string} [explicitResourceId]
 * @returns {string}
 */
export function resolveDoubaoResource(voiceType, modelVersion = 'auto', explicitResourceId = '') {
  const customRes = String(explicitResourceId || '').trim()
  if (customRes) return customRes
  if (modelVersion === '1.0') return 'seed-tts-1.0'
  if (modelVersion === '2.0') return 'seed-tts-2.0'
  const v = String(voiceType || '').trim()
  if (/_uranus_bigtts$/i.test(v)) return 'seed-tts-2.0'
  if (/_(?:moon|mars|fast)_bigtts$/i.test(v)) return 'seed-tts-1.0'
  return 'seed-tts-2.0'
}

/**
 * 解析豆包 v3 单向流式 HTTP 响应（支持 NDJSON chunk base64 拼接、单 JSON 与原生二进制音频）。
 * @param {Response} r
 * @returns {Promise<Buffer>}
 */
async function parseDoubaoAudioResponse(r) {
  const ctype = String(r.headers.get('content-type') || '').toLowerCase()
  if (ctype.startsWith('audio/') || ctype === 'application/octet-stream') {
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length < 400) throw new Error(`豆包返回音频过短：${buf.length} 字节`)
    return buf
  }

  const raw = await r.text()
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('豆包语音服务返回空响应')

  /** @type {Buffer[]} */
  const chunks = []
  for (const line of trimmed.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    /** @type {Record<string, unknown> | null} */
    let obj = null
    try { obj = JSON.parse(s) } catch { continue }
    if (!obj || typeof obj !== 'object') continue
    const code = Number(obj.code ?? 0)
    if (code !== 0 && code !== 20000000) {
      throw new Error(`豆包错误（${code}）：${String(obj.message || obj.error || '合成失败')}`)
    }
    if (typeof obj.data === 'string' && obj.data) {
      chunks.push(Buffer.from(obj.data, 'base64'))
    } else if (obj.audio && typeof obj.audio === 'object' && typeof /** @type {Record<string, unknown>} */ (obj.audio).data === 'string') {
      chunks.push(Buffer.from(String(/** @type {Record<string, unknown>} */ (obj.audio).data), 'base64'))
    }
  }
  const combined = Buffer.concat(chunks)
  if (combined.length < 200) throw new Error('豆包未返回有效音频数据')
  return combined
}

/**
 * @typedef {{
 *   url?: string,
 *   apiKey?: string,
 *   appId?: string,
 *   accessToken?: string,
 *   voiceType?: string,
 *   modelVersion?: 'auto' | '1.0' | '2.0' | string,
 *   resourceId?: string,
 *   encoding?: 'mp3' | 'ogg_opus' | 'pcm' | string,
 *   speedRatio?: number,
 *   volumeRatio?: number,
 *   pitchRatio?: number,
 *   sampleRate?: number,
 *   timeoutMs?: number,
 * }} DoubaoConfig
 * @param {string} text
 * @param {DoubaoConfig} c
 * @param {{ saveAudio: (buf: Buffer, rate: number) => string, fetchImpl?: typeof fetch, checkPublicUrl?: (url: string) => Promise<void> }} deps
 * @returns {Promise<string>}
 */
export async function doubaoSynth(text, c, deps) {
  const url = String(c.url || DOUBAO_DEFAULT_URL).trim().replace(/\/+$/, '')
  const apiKey = String(c.apiKey || '').trim()
  const appId = String(c.appId || '').trim()
  const accessToken = String(c.accessToken || '').trim()
  if (!apiKey && !(appId && accessToken)) {
    throw new Error('豆包 TTS 未配置鉴权（请填写 API Key 或 App ID + Access Token）')
  }
  const voiceType = String(c.voiceType || 'zh_female_vv_uranus_bigtts').trim()
  const resourceId = resolveDoubaoResource(voiceType, c.modelVersion || 'auto', c.resourceId || '')
  const encoding = ['mp3', 'ogg_opus', 'pcm'].includes(String(c.encoding)) ? String(c.encoding) : 'mp3'
  const rate = Number(c.sampleRate) || 24000
  const checkPublic = deps.checkPublicUrl || assertPublicUrl
  await checkPublic(url)

  const reqId = randomUUID()
  /** @type {Record<string, string>} */
  const headers = {
    'content-type': 'application/json',
    'X-Api-Resource-Id': resourceId,
    'X-Api-Request-Id': reqId,
  }
  if (apiKey) headers['X-Api-Key'] = apiKey
  else {
    headers['X-Api-App-Id'] = appId
    headers['X-Api-Access-Key'] = accessToken
  }

  const speed = Math.max(0.5, Math.min(2.0, Number(c.speedRatio) || 1.0))
  const volume = Math.max(0.1, Math.min(3.0, Number(c.volumeRatio) || 1.0))
  const pitch = Math.max(0.5, Math.min(2.0, Number(c.pitchRatio) || 1.0))

  const payload = {
    user: { uid: 'aurabot-mac' },
    req_params: {
      text,
      speaker: voiceType,
      audio_params: {
        format: encoding,
        sample_rate: rate,
        speech_rate: Math.round((speed - 1) * 100),
        loudness_rate: Math.round((volume - 1) * 100),
      },
    },
    audio: {
      voice_type: voiceType,
      encoding,
      rate,
      speed_ratio: speed,
      volume_ratio: volume,
      pitch_ratio: pitch,
    },
    request: {
      reqid: reqId,
      text,
      text_type: 'plain',
      operation: 'query',
    },
  }

  const fetchImpl = deps.fetchImpl || globalThis.fetch
  const timeoutMs = Math.max(3000, Math.min(180_000, Number(c.timeoutMs) || 30_000))
  let r
  try {
    r = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    })
  } catch (error) {
    throw new Error(`豆包 TTS 请求失败：${errMsg(error)}`)
  }
  if (!r.ok) {
    const detail = (await r.text().catch(() => '')).slice(0, 160)
    throw new Error(`豆包 TTS HTTP ${r.status}${detail ? '：' + detail : ''}`)
  }
  const buf = await parseDoubaoAudioResponse(r)
  return deps.saveAudio(buf, rate)
}
