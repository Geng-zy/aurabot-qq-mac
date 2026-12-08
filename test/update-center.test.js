import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { applyPluginUpdate, checkPluginUpdate } from '../src/core/update.js'

test('checkPluginUpdate: 优先精确匹配 dsh-kith-${version}.tgz 并返回 releaseNotes 与 cliUpgradeCmd', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kith-upd-'))
  try {
    const longBody = 'A'.repeat(4500)
    const mockFetch = async () => new Response(JSON.stringify({
      tag_name: 'v2.2.0',
      html_url: 'https://github.com/Geng-zy/kith-mac/releases/tag/v2.2.0',
      published_at: '2026-12-08T12:00:00Z',
      body: longBody,
      assets: [
        { name: 'dsh-kith-latest.tgz', browser_download_url: 'https://example.com/dsh-kith-latest.tgz' },
        { name: 'dsh-kith-2.2.0.tgz', browser_download_url: 'https://example.com/dsh-kith-2.2.0.tgz', digest: 'sha256:' + 'a'.repeat(64) },
      ],
    }), { status: 200 })

    const res = await checkPluginUpdate({ root: dir, currentVersion: '2.1.1', fetchImpl: mockFetch })
    assert.equal(res.ok, true)
    assert.equal(res.hasUpdate, true)
    assert.equal(res.latestVersion, '2.2.0')
    assert.equal(res.assetUrl, 'https://example.com/dsh-kith-2.2.0.tgz')
    assert.equal(res.publishedAt, '2026-12-08T12:00:00Z')
    assert.equal(res.releaseNotes.length, 4004)
    assert.ok(res.cliUpgradeCmd.includes('dsh-kith-latest.tgz'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkPluginUpdate: 网络异常或限流时优雅返回 ok=false，不抛异常', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kith-upd-err-'))
  try {
    const netFail = async () => { throw new Error('ECONNREFUSED') }
    const res1 = await checkPluginUpdate({ root: dir, currentVersion: '2.1.1', fetchImpl: netFail })
    assert.equal(res1.ok, false)
    assert.equal(res1.hasUpdate, false)
    assert.ok(res1.message.includes('无法连接 GitHub'))

    const rateLimit = async () => new Response('rate limit', { status: 403 })
    const res2 = await checkPluginUpdate({ root: dir, currentVersion: '2.1.1', fetchImpl: rateLimit })
    assert.equal(res2.ok, false)
    assert.ok(res2.message.includes('限流'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('applyPluginUpdate: git 工作区保护返回 cliUpgradeCmd 兜底', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kith-upd-git-'))
  try {
    mkdirSync(join(dir, '.git'))
    const res = await applyPluginUpdate({ root: dir, currentVersion: '2.1.1' })
    assert.equal(res.ok, false)
    assert.equal(res.installKind, 'git')
    assert.ok(res.cliUpgradeCmd.includes('dsh plugin --profile desktop add'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
