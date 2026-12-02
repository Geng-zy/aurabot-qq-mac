import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchFileWithMirrors } from '../src/song/fetch-file.js'

const sha256Of = (buf) => createHash('sha256').update(buf).digest('hex')
const sha1Prefix = (url) => createHash('sha1').update(url, 'utf8').digest('hex').slice(0, 10)

async function withHttpServer(t, handler) {
  const srv = createServer(handler)
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => srv.close(() => resolve())))
  const addr = srv.address()
  return `http://127.0.0.1:${addr.port}`
}

test('断点续传：HEAD 探测 + Range / If-Range + 206 拼接并通过 sha256 校验', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-fetch-resume-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const payload = Buffer.from('A'.repeat(64 * 1024) + 'B'.repeat(64 * 1024))
  const expectHash = sha256Of(payload)
  const etag = '"v1-etag"'
  const seenRanges = []
  let hits = 0

  const base = await withHttpServer(t, (req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Length': String(payload.length), ETag: etag })
      res.end()
      return
    }
    hits++
    seenRanges.push({ range: req.headers.range || '', ifRange: req.headers['if-range'] || '' })
    if (hits === 1) {
      const firstHalf = payload.subarray(0, 64 * 1024)
      res.writeHead(200, { 'Content-Length': String(payload.length), ETag: etag })
      res.write(firstHalf, () => setTimeout(() => res.destroy(), 10))
      return
    }
    const start = 64 * 1024
    const rest = payload.subarray(start)
    res.writeHead(206, {
      'Content-Length': String(rest.length),
      'Content-Range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
      ETag: etag,
    })
    res.end(rest)
  })

  const dest = join(dir, 'model.bin')
  const retries = []
  const progress = []
  const result = await fetchFileWithMirrors({
    dest,
    urls: [`${base}/model.bin`],
    sha256: expectHash,
    rounds: 3,
    stallMs: 2000,
    progressIntervalMs: 0,
    onProgress: (done, total) => progress.push([done, total]),
    onRetry: (info) => retries.push(info),
  })

  assert.equal(result.bytes, payload.length)
  assert.deepEqual(readFileSync(dest), payload)
  assert.equal(seenRanges.length, 2)
  assert.equal(seenRanges[1].range, `bytes=${64 * 1024}-`)
  assert.equal(seenRanges[1].ifRange, etag)
  assert.equal(retries.length, 1)
  assert.ok(progress.length >= 1)
  const partPrefix = `${dest}.download.${sha1Prefix(`${base}/model.bin`)}`
  assert.equal(existsSync(partPrefix), false)
  assert.equal(existsSync(`${partPrefix}.source`), false)
  assert.equal(existsSync(`${partPrefix}.etag`), false)
})

test('ETag 变更重置：206 返回新 ETag 时清理旧分片并从头重下', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-fetch-etag-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fresh = Buffer.from('NEW-FULL-CONTENT-1234567890')
  const urlPath = '/file.bin'
  let base = ''
  let attempts = 0

  base = await withHttpServer(t, (req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(405)
      res.end()
      return
    }
    attempts++
    if (attempts === 1) {
      res.writeHead(206, {
        'Content-Length': '5',
        'Content-Range': 'bytes 4-8/27',
        ETag: '"etag-new"',
      })
      res.end('12345')
      return
    }
    res.writeHead(200, { 'Content-Length': String(fresh.length), ETag: '"etag-new"' })
    res.end(fresh)
  })

  const url = `${base}${urlPath}`
  const dest = join(dir, 'file.bin')
  const part = `${dest}.download.${sha1Prefix(url)}`
  mkdirSync(dir, { recursive: true })
  writeFileSync(part, Buffer.from('OLD!'))
  writeFileSync(`${part}.source`, url)
  writeFileSync(`${part}.etag`, '"etag-old"')

  await fetchFileWithMirrors({
    dest,
    urls: [url],
    sha256: sha256Of(fresh),
    rounds: 3,
    stallMs: 2000,
  })

  assert.equal(attempts, 2)
  assert.deepEqual(readFileSync(dest), fresh)
})

test('慢源与 SHA-256 校验失败均会自动切换备源完成下载', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-fetch-switch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const good = Buffer.from('GOOD-MIRROR-PAYLOAD-'.repeat(200))
  const corrupt = Buffer.from('BAD--MIRROR-PAYLOAD-'.repeat(200))

  const slowBase = await withHttpServer(t, (req, res) => {
    if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Length': String(good.length) }); res.end(); return }
    res.writeHead(200, { 'Content-Length': String(good.length) })
    res.write(Buffer.from('X'))
    const timer = setInterval(() => { if (!res.destroyed) res.write(Buffer.from('X')) }, 25)
    req.on('close', () => clearInterval(timer))
  })
  const corruptBase = await withHttpServer(t, (req, res) => {
    if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Length': String(corrupt.length) }); res.end(); return }
    res.writeHead(200, { 'Content-Length': String(corrupt.length) })
    res.end(corrupt)
  })
  const goodBase = await withHttpServer(t, (req, res) => {
    if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Length': String(good.length) }); res.end(); return }
    res.writeHead(200, { 'Content-Length': String(good.length) })
    res.end(good)
  })

  const retries = []
  const dest = join(dir, 'asset.bin')
  await fetchFileWithMirrors({
    dest,
    urls: [`${slowBase}/a.bin`, `${corruptBase}/b.bin`, `${goodBase}/c.bin`],
    sha256: sha256Of(good),
    rounds: 2,
    stallMs: 2000,
    slowMs: 60,
    slowBps: 100 * 1024,
    onRetry: (info) => retries.push(info),
  })

  assert.deepEqual(readFileSync(dest), good)
  assert.equal(retries.length, 2)
  assert.match(retries[0].message, /KB\/s|TooSlow|慢/)
  assert.match(retries[1].message, /校验对不上/)
})

test('停滞超时触发中止并在无可用源时抛出明确错误', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-fetch-stall-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const stallBase = await withHttpServer(t, (req, res) => {
    if (req.method === 'HEAD') { res.writeHead(501); res.end(); return }
    res.writeHead(200, { 'Content-Length': '1024' })
    res.write(Buffer.from('PARTIAL'))
    // 故意挂住不发送剩余字节直到客户端超时断开
    const timer = setTimeout(() => { try { res.end() } catch {} }, 5000)
    req.on('close', () => clearTimeout(timer))
  })

  await assert.rejects(
    () => fetchFileWithMirrors({
      dest: join(dir, 'stalled.bin'),
      urls: [`${stallBase}/stalled.bin`],
      rounds: 1,
      stallMs: 80,
      slowMs: 5000,
    }),
    /超时|stalled|abort/i,
  )
})

test('兼容 HTTP_PROXY / NO_PROXY 环境变量代理下载', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-fetch-proxy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const expected = Buffer.from('VIA-PROXY-DATA-12345')
  let proxiedHits = 0

  const proxyBase = await withHttpServer(t, (req, res) => {
    proxiedHits++
    assert.ok(String(req.url).startsWith('http://mirror.invalid/'), 'HTTP 代理应收到完整目标 URL')
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Length': String(expected.length) })
      res.end()
      return
    }
    res.writeHead(200, { 'Content-Length': String(expected.length) })
    res.end(expected)
  })

  const dest = join(dir, 'proxied.bin')
  await fetchFileWithMirrors({
    dest,
    urls: ['http://mirror.invalid/file.bin'],
    sha256: sha256Of(expected),
    rounds: 1,
    stallMs: 2000,
    env: { HTTP_PROXY: proxyBase },
  })
  assert.deepEqual(readFileSync(dest), expected)
  assert.ok(proxiedHits >= 1)
})
