import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLocalInstaller } from '../src/mind-adapter/install.js'

test('createLocalInstaller: 合并 \\r 进度刷新行并统计 downloadedBytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kith-local-inst-'))
  try {
    const modelDir = join(root, 'models', 'Qwen3.5-9B-mlx4')
    mkdirSync(modelDir, { recursive: true })
    writeFileSync(join(modelDir, 'weights.bin'), Buffer.alloc(2048))

    const fakeSpawn = () => {
      const ee = new EventEmitter()
      ee.stdout = new EventEmitter()
      ee.stderr = new EventEmitter()
      queueMicrotask(() => {
        ee.stderr.emit('data', 'Fetching 10 files: 10%\rFetching 10 files: 50%\r')
        ee.stderr.emit('data', 'model.safetensors: 42% 1.20GB/2.80GB [00:10<00:12, 120MB/s]\r')
        ee.emit('close', 0)
      })
      return ee
    }

    const inst = createLocalInstaller({
      root,
      trashDir: join(root, 'trash'),
      runImpl: async (_cmd, _args, { onLine }) => {
        const p = fakeSpawn()
        p.stderr.on('data', (d) => {
          for (const line of String(d).split(/[\r\n]+/)) if (line.trim()) onLine?.(line.trim())
        })
        await new Promise((r) => p.on('close', r))
        return ''
      },
      ensureUv: async () => '/usr/bin/true',
      cnCheck: async () => false,
    })

    const st0 = inst.status()
    assert.equal(st0.downloadedBytes, 0)
    assert.equal(st0.progressDetail, '')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
