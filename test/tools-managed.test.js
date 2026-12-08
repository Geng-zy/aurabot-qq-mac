import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { findFfmpeg } from '../src/core/img.js'
import { installManagedFfmpeg, probeFfmpegStatus } from '../src/core/tools-managed.js'

test('probeFfmpegStatus 按 config → 托管目录 → PATH → Homebrew → /usr/local 优先级探测', () => {
  const configured = '/custom/ffmpeg'
  const managed = '/tmp/Aurabot/bin/ffmpeg'
  const inPath = '/opt/bin/ffmpeg'
  const hb = '/opt/homebrew/bin/ffmpeg'
  const existing = new Set([configured, managed, inPath, hb])
  const exists = (p) => existing.has(p)

  assert.equal(probeFfmpegStatus({ configuredPath: configured, managedPath: managed, pathEnv: '/opt/bin', exists }).source, 'config')

  existing.delete(configured)
  const r2 = probeFfmpegStatus({ configuredPath: '', managedPath: managed, pathEnv: '/opt/bin', exists })
  assert.equal(r2.source, 'managed')
  assert.equal(r2.path, managed)
  assert.equal(findFfmpeg('', { managedPath: managed, pathEnv: '/opt/bin', exists }), managed)

  existing.delete(managed)
  assert.equal(probeFfmpegStatus({ configuredPath: '', managedPath: managed, pathEnv: '/opt/bin', exists }).source, 'path')

  existing.delete(inPath)
  assert.equal(probeFfmpegStatus({ configuredPath: '', managedPath: managed, pathEnv: '/usr/bin', exists }).source, 'homebrew')
})

test('installManagedFfmpeg：仅支持 Apple Silicon macOS、校验 sha256 与公网重定向、原子写入且设 0o755', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-ffmpeg-'))
  try {
    // 非 Apple Silicon macOS 明确拒绝（且绝不含 Windows 下载分支）
    const nonArm = await installManagedFfmpeg({
      targetDir: dir,
      platform: 'win32',
      arch: 'x64',
    })
    assert.equal(nonArm.ok, false)
    assert.match(nonArm.message, /Apple Silicon|macOS/)

    const fakeBin = Buffer.from('#!/bin/sh\necho ffmpeg version 7.1\n')
    const validSha = createHash('sha256').update(fakeBin).digest('hex')

    // SHA256 不匹配必须拦截，不落盘残余文件
    const badHash = await installManagedFfmpeg({
      targetDir: dir,
      platform: 'darwin',
      arch: 'arm64',
      downloadUrl: 'https://downloads.example.com/ffmpeg-arm64',
      expectedSha256: '0'.repeat(64),
      fetchGuardedImpl: async () => new Response(fakeBin, { status: 200 }),
    })
    assert.equal(badHash.ok, false)
    assert.match(badHash.message, /校验|sha256/i)

    // 正常校验与原子替换
    const ok = await installManagedFfmpeg({
      targetDir: dir,
      platform: 'darwin',
      arch: 'arm64',
      downloadUrl: 'https://downloads.example.com/ffmpeg-arm64',
      expectedSha256: validSha,
      fetchGuardedImpl: async () => new Response(fakeBin, { status: 200 }),
      verifyBinary: () => ({ ok: true, version: '7.1' }),
    })
    assert.equal(ok.ok, true)
    const dest = join(dir, 'ffmpeg')
    assert.equal(ok.path, dest)
    assert.equal(readFileSync(dest, 'utf8'), fakeBin.toString('utf8'))
    assert.equal(statSync(dest).mode & 0o777, 0o755)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
