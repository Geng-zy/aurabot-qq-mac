import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createKeyPool, maskKey, parseKeyList, withPooledKey } from '../src/voice/key-pool.js'
import { DOUBAO_PRESET_VOICES, doubaoSynth, resolveDoubaoResource } from '../src/voice/doubao.js'
import { fishBalance, fishSynth } from '../src/voice/fish.js'
import { textToSpeech } from '../src/voice/tts.js'
import { normalize, publicConfig } from '../src/core/config.js'

test('key-pool：轮询调度、连续失败冷却退避、脱敏状态与自动重试切换', async () => {
  let now = 1000
  const pool = createKeyPool({
    keys: 'sk-key-one-aaaa\nsk-key-two-bbbb, sk-key-three-cccc',
    failThreshold: 2,
    cooldownMs: 10_000,
    now: () => now,
  })
  assert.equal(pool.nextKey(), 'sk-key-one-aaaa')
  assert.equal(pool.nextKey(), 'sk-key-two-bbbb')
  assert.equal(pool.nextKey(), 'sk-key-three-cccc')

  // key-one 连续失败两次进入冷却
  pool.markFailure('sk-key-one-aaaa')
  assert.equal(pool.status().cooling, 0)
  pool.markFailure('sk-key-one-aaaa')
  assert.equal(pool.status().cooling, 1)
  assert.equal(pool.status().available, 2)
  assert.ok(pool.status().items.every((it) => !it.mask.includes('key-one')))

  // 轮询会跳过冷却中的 key-one
  const picks = [pool.nextKey(), pool.nextKey(), pool.nextKey()]
  assert.equal(picks.includes('sk-key-one-aaaa'), false)

  // 超过冷却时间恢复
  now += 15_000
  assert.equal(pool.status().cooling, 0)

  // withPooledKey：首 key 429 自动切下一个可用 key
  const out = await withPooledKey(pool, async (key) => {
    if (key === 'sk-key-two-bbbb') {
      const err = Object.assign(new Error('rate limit'), { status: 429, retryable: true })
      throw err
    }
    return `ok:${maskKey(key)}`
  })
  assert.match(out, /^ok:sk-/)
})

test('parseKeyList 自动去重、过滤空行与掩码', () => {
  assert.deepEqual(parseKeyList(' k1 \n\nk2, k1\r\nk3 '), ['k1', 'k2', 'k3'])
  assert.equal(maskKey('sk-1234567890'), 'sk-1***7890')
  assert.equal(maskKey('abc'), 'a***')
})

test('豆包 TTS：1.0/2.0 模型自动匹配、NDJSON 流式音频拼装与 AppId/ApiKey 请求头', async () => {
  assert.equal(resolveDoubaoResource('zh_female_vv_uranus_bigtts', 'auto'), 'seed-tts-2.0')
  assert.equal(resolveDoubaoResource('zh_female_tianmeiyuexuan_moon_bigtts', 'auto'), 'seed-tts-1.0')
  assert.ok(DOUBAO_PRESET_VOICES.length >= 6)

  const dir = mkdtempSync(join(tmpdir(), 'aurabot-doubao-'))
  try {
    /** @type {Array<{ url: string, headers: Record<string, string>, body: Record<string, unknown> }>} */
    const reqs = []
    const chunkA = Buffer.from('ID3' + 'A'.repeat(240)).toString('base64')
    const chunkB = Buffer.from('B'.repeat(240)).toString('base64')
    const ndjson = `${JSON.stringify({ code: 0, data: chunkA })}\n${JSON.stringify({ code: 0, data: chunkB })}\n{"code":20000000,"message":"OK"}\n`

    const file = await doubaoSynth('晚上好呀', {
      apiKey: 'volc-api-key-123',
      voiceType: 'zh_female_vv_uranus_bigtts',
      modelVersion: 'auto',
      speedRatio: 1.1,
    }, {
      saveAudio: (buf) => {
        const p = join(dir, 'out.mp3')
        writeFileSync(p, buf)
        return p
      },
      checkPublicUrl: async () => {},
      fetchImpl: async (url, init = {}) => {
        reqs.push({
          url: String(url),
          headers: /** @type {Record<string, string>} */ (init.headers || {}),
          body: JSON.parse(String(init.body || '{}')),
        })
        return new Response(ndjson, { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })

    assert.equal(existsSync(file), true)
    assert.ok(readFileSync(file).length >= 480)
    assert.equal(reqs[0].url, 'https://openspeech.bytedance.com/api/v3/tts/unidirectional')
    assert.equal(reqs[0].headers['X-Api-Key'], 'volc-api-key-123')
    assert.equal(reqs[0].headers['X-Api-Resource-Id'], 'seed-tts-2.0')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Fish Audio TTS：多 Key 池失败切换、model 请求头与余额查询', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-fish-'))
  try {
    /** @type {string[]} */
    const seenKeys = []
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(600, 0x55)])

    const file = await fishSynth('你好世界', {
      keys: 'fish-bad-1111\nfish-good-2222',
      referenceId: 'ref-voice-9',
      model: 's2.1-pro',
    }, {
      saveAudio: (buf) => {
        const p = join(dir, 'fish.mp3')
        writeFileSync(p, buf)
        return p
      },
      checkPublicUrl: async () => {},
      fetchImpl: async (_url, init = {}) => {
        const hdrs = /** @type {Record<string, string>} */ (init.headers || {})
        seenKeys.push(String(hdrs.authorization || ''))
        assert.equal(hdrs.model, 's2.1-pro')
        if (String(hdrs.authorization).includes('fish-bad-1111')) {
          return new Response('rate limit', { status: 429 })
        }
        return new Response(mp3, { status: 200, headers: { 'content-type': 'audio/mpeg' } })
      },
    })
    assert.equal(seenKeys.length, 2)
    assert.equal(existsSync(file), true)

    const bal = await fishBalance({ keys: 'fish-good-2222', userId: 'self' }, {
      checkPublicUrl: async () => {},
      fetchImpl: async (url) => {
        assert.match(String(url), /\/wallet\/self\/api-credit$/)
        return new Response(JSON.stringify({ credit: '12.50', user_id: 'self' }), { status: 200 })
      },
    })
    assert.equal(bal.ok, true)
    assert.equal(bal.credit, '12.50')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('配置归一化与 publicConfig 保护 doubao 与 fish 密钥，且 tts 识别新引擎', async () => {
  const cfg = normalize({
    voice: {
      engine: 'fish',
      doubao: { apiKey: 'db-secret', accessToken: 'db-tok', appId: 'app1', voiceType: 'zh_female_vv_uranus_bigtts' },
      fish: { apiKey: 'fa-single', keys: 'fa-k1\nfa-k2', model: 's2.1-pro', referenceId: 'ref1' },
    },
  })
  assert.equal(cfg.voice.engine, 'fish')
  assert.equal(cfg.voice.doubao.appId, 'app1')
  const pub = publicConfig(cfg)
  assert.equal(pub.voice.doubao.apiKey, '')
  assert.equal(pub.voice.doubao.apiKeySet, true)
  assert.equal(pub.voice.doubao.accessToken, '')
  assert.equal(pub.voice.doubao.accessTokenSet, true)
  assert.equal(pub.voice.fish.apiKey, '')
  assert.equal(pub.voice.fish.apiKeySet, true)
  assert.equal(pub.voice.fish.keys, '')
  assert.equal(pub.voice.fish.keysSet, true)
  assert.equal(typeof textToSpeech, 'function')

  // 短密钥不能在 7-10 字符区段完整泄露前后位；lastError 应被脱敏
  assert.equal(maskKey('12345678'), '12***')
  const p = createKeyPool({ keys: 'sk-1234567890abcdef' })
  p.markFailure('sk-1234567890abcdef', 'bad auth sk-1234567890abcdef')
  assert.equal(p.status().items[0].lastError.includes('1234567890abcdef'), false)

  // fishBalance 也通过 key 池在 429 时自动故障转移到下一把可用 Key
  const failover = await fishBalance({ keys: 'fish-bad-bal\nfish-ok-bal', userId: 'self' }, {
    checkPublicUrl: async () => {},
    fetchImpl: async (_u, init = {}) => {
      const auth = String(/** @type {Record<string, string>} */ (init.headers || {}).authorization || '')
      if (auth.includes('fish-bad-bal')) return new Response('rate', { status: 429 })
      return new Response(JSON.stringify({ credit: '9.90' }), { status: 200 })
    },
  })
  assert.equal(failover.ok, true)
  assert.equal(failover.credit, '9.90')
})
