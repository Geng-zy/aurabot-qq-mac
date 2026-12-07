import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { sharedCacheRoot, sharedHfHome, sharedUvCacheDir, uvBaseEnv } from '../src/core/python.js'
import { filterApplioRequirements } from '../src/song/stack.js'
import { createInstaller } from '../src/song/installer.js'
import { createLocalImage } from '../src/features/local-image.js'
import { edgeInstalled, edgeSynth, installEdge, resolveEdgePython } from '../src/voice/edge.js'

/** @param {string} p */
function touch(p, body = '') {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, body)
}

test('Task 3.1: setupFfmpeg 优先复用 findFfmpeg 结果，仅全缺失时托管或 imageio 提取', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c3-ffmpeg-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const rvcRoot = join(dir, 'rvc')
  const makeState = () => ({ value: { running: false, step: '', log: [], ok: null, message: '' } })
  const silentLog = { info() {}, warn() {}, debug() {}, error() {} }

  // 1) findFfmpeg 命中现有路径 -> 不复制 bin/ffmpeg，也不触发托管/imageio
  let managedCalled = 0
  let runCalled = 0
  const inst1 = createInstaller({
    getConfig: () => ({ song: { root: rvcRoot }, local: { ffmpegPath: '/opt/homebrew/bin/ffmpeg' } }),
    log: silentLog,
    installRef: makeState(),
    findFfmpeg: (cfg) => cfg || '/opt/homebrew/bin/ffmpeg',
    installManagedFfmpegImpl: async () => { managedCalled++; return { ok: true, path: '/managed/ffmpeg', message: '' } },
    runImpl: async () => { runCalled++; return '' },
  })
  await inst1.setupFfmpeg()
  assert.equal(managedCalled, 0)
  assert.equal(runCalled, 0)
  assert.equal(existsSync(join(rvcRoot, 'bin', 'ffmpeg')), false)

  // 2) findFfmpeg 未命中 -> 优先尝试托管安装 ~/Aurabot/bin/ffmpeg
  let managedCalled2 = 0
  let runCalled2 = 0
  const inst2 = createInstaller({
    getConfig: () => ({ song: { root: rvcRoot } }),
    log: silentLog,
    installRef: makeState(),
    findFfmpeg: () => '',
    installManagedFfmpegImpl: async () => { managedCalled2++; return { ok: true, path: join(dir, 'Aurabot/bin/ffmpeg'), message: 'ok' } },
    runImpl: async () => { runCalled2++; return '' },
  })
  await inst2.setupFfmpeg()
  assert.equal(managedCalled2, 1)
  assert.equal(runCalled2, 0)

  // 3) 托管失败（如非 arm64）-> 回退 imageio-ffmpeg 复制到 bin/ffmpeg
  const fakeFfmpeg = join(dir, 'fake-imageio-ffmpeg')
  touch(fakeFfmpeg, 'FAKEFFMPEG')
  const inst3 = createInstaller({
    getConfig: () => ({ song: { root: rvcRoot } }),
    log: silentLog,
    installRef: makeState(),
    findFfmpeg: () => '',
    installManagedFfmpegImpl: async () => ({ ok: false, path: '', message: 'unsupported' }),
    runImpl: async () => `${fakeFfmpeg}\n`,
  })
  await inst3.setupFfmpeg()
  assert.equal(existsSync(join(rvcRoot, 'bin', 'ffmpeg')), true)
})

test('Task 3.2: 统一 UV_CACHE_DIR / HF_HOME 到 ~/Aurabot/cache 并覆盖 local-image 与 edge', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c3-cache-'))
  const prevCacheRoot = process.env.AURABOT_CACHE_ROOT
  const prevUv = process.env.AURABOT_UV_CACHE_DIR
  const prevHf = process.env.AURABOT_HF_HOME
  t.after(() => {
    if (prevCacheRoot === undefined) delete process.env.AURABOT_CACHE_ROOT
    else process.env.AURABOT_CACHE_ROOT = prevCacheRoot
    if (prevUv === undefined) delete process.env.AURABOT_UV_CACHE_DIR
    else process.env.AURABOT_UV_CACHE_DIR = prevUv
    if (prevHf === undefined) delete process.env.AURABOT_HF_HOME
    else process.env.AURABOT_HF_HOME = prevHf
    rmSync(dir, { recursive: true, force: true })
  })

  delete process.env.AURABOT_UV_CACHE_DIR
  delete process.env.AURABOT_HF_HOME
  process.env.AURABOT_CACHE_ROOT = join(dir, 'cache')
  assert.equal(sharedCacheRoot(), join(dir, 'cache'))
  assert.equal(sharedUvCacheDir(), join(dir, 'cache', 'uv'))
  assert.equal(sharedHfHome(), join(dir, 'cache', 'hf'))
  assert.equal(uvBaseEnv().UV_CACHE_DIR, join(dir, 'cache', 'uv'))

  // local-image 统一使用共享 cache/uv 与 cache/hf（而非 imagegen/uv-cache 和 imagegen/hf-home）
  const envs = []
  const imgRoot = join(dir, 'imagegen')
  const backend = createLocalImage({
    root: imgRoot,
    legacy: join(dir, 'legacy'),
    supported: true,
    mirror: () => 'off',
    uv: async () => 'test-uv',
    runImpl: async (cmd, args, { env } = {}) => {
      envs.push({ cmd, args, env })
      if (args[0] === 'venv') touch(join(imgRoot, 'env/bin/python'))
      if (args[0] === 'pip') touch(join(imgRoot, 'env/bin/mflux-generate-qwen-2.1-edit'))
      if (args[1]?.includes('snapshot_download')) throw new Error('stop')
      return ''
    },
  })
  t.after(backend.dispose)
  await backend.install()
  const pipEnv = envs.find((c) => c.args[0] === 'pip')?.env
  const dlEnv = envs.find((c) => c.args[1]?.includes('snapshot_download'))?.env
  assert.equal(pipEnv?.UV_CACHE_DIR, join(dir, 'cache', 'uv'))
  assert.equal(dlEnv?.HF_HOME, join(dir, 'cache', 'hf'))
})

test('Task 3.3: filterApplioRequirements 剔除 WebUI/监控依赖并保留全部推理核心依赖', () => {
  const sample = [
    '# core',
    'torch==2.11.0',
    'faiss-cpu==1.9.0 ; platform_system == "Darwin"',
    'librosa==0.11.0',
    'gradio==4.44.1',
    'gradio_client==1.3.0',
    'tensorboard>=2.16.0',
    'pypresence==4.3.0',
    'uvicorn[standard]==0.32.0',
    'fastapi>=0.115.0',
    'sounddevice==0.5.1',
    'webrtcvad_wheels==2.0.14 ; python_version >= "3.10"',
    'numpy==1.26.4 # keep comment',
    '-e .',
  ].join('\n')

  const filtered = filterApplioRequirements(sample)
  assert.match(filtered, /torch==2\.11\.0/)
  assert.match(filtered, /faiss-cpu==1\.9\.0/)
  assert.match(filtered, /librosa==0\.11\.0/)
  assert.match(filtered, /numpy==1\.26\.4/)
  assert.match(filtered, /^-e \.$/m)
  for (const dropped of ['gradio', 'gradio_client', 'tensorboard', 'pypresence', 'uvicorn', 'fastapi', 'sounddevice', 'webrtcvad_wheels']) {
    assert.equal(filtered.includes(dropped), false, `should prune ${dropped}`)
  }
})

test('Task 3.4: edge-tts 解耦 rvc/ 优先复用 Applio/.venv，缺失时仅建轻量 pyenv 并用统一缓存', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'p2c3-edge-'))
  const prevCache = process.env.AURABOT_CACHE_ROOT
  process.env.AURABOT_CACHE_ROOT = join(dir, 'cache')
  t.after(() => {
    if (prevCache === undefined) delete process.env.AURABOT_CACHE_ROOT
    else process.env.AURABOT_CACHE_ROOT = prevCache
    rmSync(dir, { recursive: true, force: true })
  })

  // 验证 edge.js 不耦合 song/studio.js
  const edgeSrc = readFileSync(new URL('../src/voice/edge.js', import.meta.url), 'utf8')
  assert.equal(edgeSrc.includes('song/studio.js'), false)

  const pyenvDir = join(dir, 'pyenv')
  const rvcRoot = join(dir, 'rvc')
  assert.equal(edgeInstalled({ pyenvDir, rvcRoot }), false)

  // 1) 已有 Applio/.venv 且含 edge_tts -> 直接复用，零安装调用
  const applioPy = join(rvcRoot, 'Applio', '.venv', 'bin', 'python')
  touch(applioPy)
  touch(join(rvcRoot, 'Applio', '.venv', 'lib', 'python3.13', 'site-packages', 'edge_tts', '__init__.py'))
  assert.equal(edgeInstalled({ pyenvDir, rvcRoot }), true)
  assert.deepEqual(resolveEdgePython({ pyenvDir, rvcRoot }), { python: applioPy, source: 'applio' })

  let installCalls = 0
  const reuseRes = await installEdge(undefined, {
    root: rvcRoot,
    pyenvDir,
    run: async () => { installCalls++; return { code: 0, out: '', err: '' } },
    uvImpl: async () => 'uv',
    cn: false,
  })
  assert.equal(reuseRes.ok, true)
  assert.match(reuseRes.message, /复用/)
  assert.equal(installCalls, 0)

  // Synth 也用复用的 Applio/.venv Python
  let synthCmd = ''
  const outMp3 = await edgeSynth('你好', 'zh-CN-XiaoxiaoNeural', undefined, undefined, {
    pyenvDir,
    rvcRoot,
    outDir: () => dir,
    run: async (cmd, args) => {
      synthCmd = cmd
      const outFile = args[args.indexOf('--write-media') + 1]
      writeFileSync(outFile, Buffer.alloc(600, 1))
      return { code: 0, out: '', err: '' }
    },
  })
  assert.equal(synthCmd, applioPy)
  assert.equal(existsSync(outMp3), true)

  // 2) Applio/.venv 不含 edge_tts -> 在 pyenv 创建轻量环境并使用统一 ~/Aurabot/cache/uv
  rmSync(join(rvcRoot, 'Applio'), { recursive: true, force: true })
  const legacyVoiceCache = join(rvcRoot, 'uv-cache-voice')
  touch(join(legacyVoiceCache, 'dummy'))
  const calls = []
  const freshRes = await installEdge(undefined, {
    root: rvcRoot,
    pyenvDir,
    uvImpl: async () => 'uv-bin',
    cn: false,
    run: async (cmd, args, opts) => {
      calls.push({ cmd, args, env: opts?.env })
      if (args[0] === 'venv') touch(join(pyenvDir, 'bin', 'python'))
      return { code: 0, out: '', err: '' }
    },
  })
  assert.equal(freshRes.ok, true)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].args[2], pyenvDir)
  assert.equal(calls[0].env.UV_CACHE_DIR, join(dir, 'cache', 'uv'))
  assert.equal(calls[1].env.UV_CACHE_DIR, join(dir, 'cache', 'uv'))
  assert.equal(existsSync(legacyVoiceCache), false)

  // Synth 失败时也要清理临时 .txt
  const outWork = join(dir, 'synth-fail')
  mkdirSync(outWork, { recursive: true })
  await assert.rejects(() => edgeSynth('失败文本', 'zh-CN-XiaoxiaoNeural', undefined, undefined, {
    pyenvDir,
    rvcRoot,
    outDir: () => outWork,
    run: async () => { throw new Error('spawn failed') },
  }))
  assert.equal(readdirSync(outWork).filter((f) => f.endsWith('.txt')).length, 0)
})
