import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseSubtitleText, extractFrames } from '../src/modules/video-understand/frames.js'
import { createVideoUnderstandPipeline } from '../src/modules/video-understand/pipeline.js'
import videoUnderstandMod from '../src/modules/video-understand/index.js'

test('parseSubtitleText：剥离 SRT / VTT 时间轴与 HTML 标签', () => {
  const srt = [
    '1',
    '00:00:01,000 --> 00:00:03,200',
    '<i>你好</i>，今天来看海底视频。',
    '',
    '2',
    '00:00:04,000 --> 00:00:06,500',
    '这里有一条蓝色小鱼。',
  ].join('\n')
  const parsed = parseSubtitleText(srt)
  assert.equal(parsed, '你好，今天来看海底视频。\n这里有一条蓝色小鱼。')
})

test('三级渐进管线（1 字幕直读）命中同名外挂字幕并写入内容哈希缓存', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-vu-sub-'))
  try {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from('fake-mp4-binary-payload-1'))
    writeFileSync(join(dir, 'clip.srt'), '1\n00:00:00,000 --> 00:00:02,000\n今天在海边喂海鸥，阳光很好。\n')
    let askCalls = 0
    const pipeline = createVideoUnderstandPipeline({
      cacheFile: join(dir, 'cache.json'),
      getConfig: () => ({ model: { vision: 'auto', visionModel: { provider: '', model: '' } }, voice: {} }),
      ffmpegPath: () => '',
      ask: async ({ text }) => {
        askCalls++
        assert.match(text, /海边喂海鸥/)
        return '视频讲述了白天在海边喂海鸥的轻松画面。'
      },
    })

    const first = await pipeline.understand(mp4)
    assert.equal(first.ok, true)
    assert.equal(first.source, 'subtitle')
    assert.equal(first.cached, false)
    assert.match(first.summary, /喂海鸥/)
    assert.equal(askCalls, 1)

    const second = await pipeline.understand(mp4)
    assert.equal(second.ok, true)
    assert.equal(second.source, 'subtitle')
    assert.equal(second.cached, true)
    assert.equal(second.summary, first.summary)
    assert.equal(askCalls, 1)

    const cleared = pipeline.clearCache()
    assert.equal(cleared.cleared, 1)
    assert.equal(pipeline.stats().entries, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('资源与成本护栏：拦截超大文件，不会触发 ASR 或 VLM', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-vu-guard-'))
  try {
    const big = join(dir, 'huge.mp4')
    writeFileSync(big, Buffer.alloc(1024 * 128, 1))
    let called = false
    const pipeline = createVideoUnderstandPipeline({
      cacheFile: join(dir, 'cache.json'),
      getConfig: () => ({ model: { vision: 'on' }, voice: {} }),
      ffmpegPath: () => '/usr/bin/ffmpeg',
      ask: async () => { called = true; return 'x' },
    })
    const res = await pipeline.understand(big, { maxFileMB: 0.05 })
    assert.equal(res.ok, false)
    assert.match(String(res.error || ''), /上限|太大/)
    assert.equal(called, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('三级渐进管线（2 音轨 ASR）：无字幕时抽取音频并复用 transcribeAudio', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-vu-asr-'))
  try {
    const mp4 = join(dir, 'speech.mp4')
    writeFileSync(mp4, Buffer.from('fake-mp4-audio-only'))
    let asrUsed = 0
    const pipeline = createVideoUnderstandPipeline({
      cacheFile: join(dir, 'cache.json'),
      getConfig: () => ({
        model: { vision: 'off' },
        voice: { asrApi: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'whisper-1', apiKey: 'k' } },
      }),
      ffmpegPath: () => '/usr/bin/ffmpeg',
      probeDuration: async () => 12,
      extractSubtitle: async () => '',
      extractAudio: async () => Buffer.from('RIFF0000WAVEfmt '),
      transcribe: async (wav) => {
        asrUsed++
        assert.ok(Buffer.isBuffer(wav))
        return '大家好，欢迎来到今天的模型评测节目。'
      },
      ask: async ({ text }) => {
        assert.match(text, /模型评测节目/)
        return '这是一段围绕模型评测展开的口播视频。'
      },
    })
    const res = await pipeline.understand(mp4)
    assert.equal(res.ok, true)
    assert.equal(res.source, 'asr')
    assert.equal(asrUsed, 1)
    assert.match(String(res.transcript || ''), /模型评测/)
    assert.match(res.summary, /评测/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('三级渐进管线（3 抽帧 VLM）复用 visionModel 并在不可用时优雅降级', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-vu-vlm-'))
  try {
    const mp4 = join(dir, 'silent.mp4')
    writeFileSync(mp4, Buffer.from('fake-mp4-silent-visual'))
    /** @type {Array<{ model?: unknown, images?: unknown[] }>} */
    const calls = []
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
    const pipeline = createVideoUnderstandPipeline({
      cacheFile: join(dir, 'cache.json'),
      getConfig: () => ({
        model: { vision: 'auto', visionModel: { provider: 'vision-p', model: 'vlm-1' } },
        voice: {},
      }),
      ffmpegPath: () => '/usr/bin/ffmpeg',
      probeDuration: async () => 8,
      extractSubtitle: async () => '',
      extractFramesImpl: async (_path, opts) => ({
        ok: true,
        durationSec: 8,
        frames: Array.from({ length: Math.min(4, opts?.maxFrames || 4) }, (_, idx) => ({
          data: fakeJpg.toString('base64'),
          mediaType: 'image/jpeg',
          timestampSec: idx * 2,
        })),
      }),
      ask: async (opts) => {
        calls.push({ model: opts.model, images: opts.images })
        return '画面中一条蓝鱼在阳光穿透的海水中游动，画质清晰无明显畸变。'
      },
    })

    const okRes = await pipeline.understand(mp4, { maxFrames: 4 })
    assert.equal(okRes.ok, true)
    assert.equal(okRes.source, 'vlm')
    assert.equal(okRes.framesCount, 4)
    assert.deepEqual(calls[0].model, { provider: 'vision-p', model: 'vlm-1' })
    assert.equal(calls[0].images?.length, 4)

    // 无 ffmpeg 且无视觉模型时优雅降级
    const degraded = createVideoUnderstandPipeline({
      cacheFile: join(dir, 'cache2.json'),
      getConfig: () => ({ model: { vision: 'off' }, voice: {} }),
      ffmpegPath: () => '',
      ask: async () => 'should not reach',
    })
    const failRes = await degraded.understand(mp4)
    assert.equal(failRes.ok, false)
    assert.match(String(failRes.error || ''), /ffmpeg|无法读取/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('extractFrames 限制最大帧数（上限 12）与缺失 ffmpeg 处理', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-vu-frames-'))
  try {
    const mp4 = join(dir, 'a.mp4')
    writeFileSync(mp4, Buffer.from('fake-mp4'))
    const noFfmpeg = await extractFrames(mp4, { ffmpegPath: '' })
    assert.equal(noFfmpeg.ok, false)
    assert.match(String(noFfmpeg.error || ''), /ffmpeg/)

    let requestedCount = 0
    const res = await extractFrames(mp4, {
      ffmpegPath: '/usr/bin/ffmpeg',
      maxFrames: 99,
      probeDuration: async () => 24,
      grabFrame: async (t) => {
        requestedCount++
        return { data: Buffer.from(`f-${t}`).toString('base64'), mediaType: 'image/jpeg', timestampSec: t }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(requestedCount, 12)
    assert.equal(res.frames.length, 12)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('模块注册通过 api.use("video-understand") 暴露可复用接口', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-vu-mod-'))
  try {
    const routes = new Map()
    /** @type {Parameters<typeof videoUnderstandMod.setup>[0]} */
    const api = /** @type {unknown} */ ({
      id: 'video-understand',
      log: { debug() {}, info() {}, warn() {}, error() {} },
      config: () => ({ model: {}, voice: {} }),
      dataDir: (...p) => join(dir, ...p),
      ask: async () => '',
      route: (path, handler) => { routes.set(path, handler); return () => routes.delete(path) },
      core: {
        media: { ffmpegPath: () => '' },
        http: { send() {} },
      },
    })
    const exported = videoUnderstandMod.setup(/** @type {Parameters<typeof videoUnderstandMod.setup>[0]} */ (api))
    assert.equal(typeof exported.understand, 'function')
    assert.equal(typeof exported.extractFrames, 'function')
    assert.equal(typeof exported.clearCache, 'function')
    assert.equal(typeof exported.stats, 'function')
    assert.ok(routes.has('/video/understand/status'))
    assert.ok(routes.has('/video/understand/cache/clear'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
