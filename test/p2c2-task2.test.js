import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tightenFileMode, writeJson } from '../src/core/store.js'
import { loadConfig, saveConfig } from '../src/core/config.js'
import { breezeSession } from '../src/voice/breeze.js'
import { redact, registerSecret } from '../src/core/redact.js'
import { registerConfigSecrets } from '../src/host/config-reactions.js'
import { createHttpKit } from '../src/host/http.js'
import { fetchWithMirrorFallback } from '../src/core/github-mirror.js'
import { checkPluginUpdate } from '../src/core/update.js'

test('2.1 writeJson(mode: 0o600) 与 tightenFileMode 自动收紧 config / breeze-session 权限', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-p2c2-t2-mode-'))
  const prevDataDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (prevDataDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prevDataDir
    rmSync(dir, { recursive: true, force: true })
  })

  const customFile = join(dir, 'secret.json')
  writeJson(customFile, { token: 'abc' }, { mode: 0o600 })
  assert.equal(statSync(customFile).mode & 0o777, 0o600)

  chmodSync(customFile, 0o644)
  assert.equal(statSync(customFile).mode & 0o777, 0o644)
  tightenFileMode(customFile, 0o600)
  assert.equal(statSync(customFile).mode & 0o777, 0o600)

  saveConfig({ botQQ: '10001', ownerQQ: '10002' }, {})
  const cfgPath = join(dir, 'config.json')
  assert.equal(statSync(cfgPath).mode & 0o777, 0o600)

  chmodSync(cfgPath, 0o644)
  const loaded = loadConfig()
  assert.equal(loaded.botQQ, '10001')
  assert.equal(statSync(cfgPath).mode & 0o777, 0o600)

  const sessionPath = join(dir, 'breeze-session.json')
  writeFileSync(sessionPath, JSON.stringify({ cookie: 'sid=secret', email: 'a@b.c' }), { mode: 0o644 })
  chmodSync(sessionPath, 0o644)
  const sess = breezeSession()
  assert.equal(sess?.email, 'a@b.c')
  assert.equal(statSync(sessionPath).mode & 0o777, 0o600)
})

test('2.2 redact 覆盖 Telegram /bot<token>/、多键值 Cookie 头、敏感查询参数与有界 known 集合', () => {
  assert.equal(
    redact('https://api.telegram.org/bot123456789:ABCdef_ghi-123/getUpdates'),
    'https://api.telegram.org/bot***/getUpdates',
  )
  assert.equal(
    redact('https://api.telegram.org/file/bot987654321:XYZ_token_12345/voice.ogg'),
    'https://api.telegram.org/file/bot***/voice.ogg',
  )
  assert.equal(
    redact('Cookie: session=abc123; MUSIC_U=xyz789; csrf_token=def456'),
    'Cookie: ***',
  )
  assert.equal(
    redact('Set-Cookie: sid=topsecret123; Path=/; HttpOnly; SameSite=Lax'),
    'Set-Cookie: ***',
  )
  assert.equal(
    redact('{"cookie":"a=1; b=2; c=secret9"}'),
    '{"cookie":"***"}',
  )
  assert.equal(
    redact('{"set-cookie":["sid=abc; HttpOnly","other=123"]}'),
    '{"set-cookie":["***"]}',
  )
  assert.equal(
    redact('https://example.com/cb?ticket=t_123456&secret=sec999&sig=abc123&code=oauthtok&access_token=at999&keep=ok'),
    'https://example.com/cb?ticket=***&secret=***&sig=***&code=***&access_token=***&keep=ok',
  )

  const oldest = 'P2C2_OLDEST_SECRET_0000'
  registerSecret(oldest)
  for (let i = 0; i < 500; i++) {
    registerSecret(`P2C2_SECRET_ITEM_${String(i).padStart(4, '0')}`)
  }
  assert.equal(redact(`leak ${oldest} end`), `leak ${oldest} end`)
  assert.equal(redact('leak P2C2_SECRET_ITEM_0499 end'), 'leak *** end')
})

test('2.3 registerConfigSecrets 注册 song.neteaseCookie、alerts.disconnect.webhookSecret 与 snowluma 密钥', () => {
  registerConfigSecrets({
    song: { neteaseCookie: 'MUSIC_U=netease_cookie_secret_val' },
    alerts: { disconnect: { webhookSecret: 'webhook_hmac_secret_val' } },
    snowluma: { httpToken: 'snow_http_secret_val', wsToken: 'snow_ws_secret_val' },
  })
  assert.equal(redact('ck=MUSIC_U=netease_cookie_secret_val'), 'ck=***')
  assert.equal(redact('wh=webhook_hmac_secret_val'), 'wh=***')
  assert.equal(redact('ht=snow_http_secret_val ws=snow_ws_secret_val'), 'ht=*** ws=***')
})

test('2.4 http panelBlocked 移除 /asset/ 豁免，同时保留 /ext/ 与 /open/', () => {
  const logs = []
  const kit = createHttpKit({
    getConfig: () => ({ security: { panelRemoteAccess: false } }),
    log: { warn: (m) => logs.push(String(m)) },
    prefix: '/aurabot/api',
  })

  /** @type {(url: string, remoteAddress?: string) => Parameters<typeof kit.panelBlocked>[0]} */
  const makeReq = (url, remoteAddress = '203.0.113.9') => ({
    url,
    method: 'GET',
    headers: {},
    socket: { remoteAddress },
    async *[Symbol.asyncIterator]() {},
  })
  const makeRes = () => {
    const out = { statusCode: 200, headers: /** @type {Record<string, string>} */ ({}), body: '' }
    return {
      out,
      /** @type {Parameters<typeof kit.panelBlocked>[1]} */
      res: {
        set statusCode(v) { out.statusCode = v },
        get statusCode() { return out.statusCode },
        setHeader(k, v) { out.headers[k] = v },
        end(b) { out.body = String(b || '') },
      },
    }
  }

  const assetRes = makeRes()
  assert.equal(kit.panelBlocked(makeReq('/aurabot/api/asset/logo.png'), assetRes.res), true)
  assert.equal(assetRes.out.statusCode, 403)

  const extRes = makeRes()
  assert.equal(kit.panelBlocked(makeReq('/aurabot/api/ext/ping'), extRes.res), false)

  const openRes = makeRes()
  assert.equal(kit.panelBlocked(makeReq('/aurabot/api/open/status'), openRes.res), false)
})

test('2.5 fetchWithMirrorFallback 手动跟随重定向并拦截内网/降级 SSRF；update 拒绝 . 与 .. 仓库段', async () => {
  await assert.rejects(
    () => fetchWithMirrorFallback(
      'https://github.com/Geng-zy/aurabot-qq-mac/releases/download/v1.7.50/a.tgz',
      { mirror: { mode: 'direct' } },
      async () => new Response('', { status: 302, headers: { location: 'http://127.0.0.1:8080/internal' } }),
    ),
    /https:\/\//,
  )

  await assert.rejects(
    () => fetchWithMirrorFallback(
      'https://github.com/Geng-zy/aurabot-qq-mac/releases/download/v1.7.50/a.tgz',
      { mirror: { mode: 'direct' } },
      async () => new Response('', { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } }),
    ),
    /内网地址/,
  )

  await assert.rejects(
    () => fetchWithMirrorFallback(
      'https://github.com/Geng-zy/aurabot-qq-mac/releases/download/v1.7.50/a.tgz',
      { mirror: { mode: 'direct' }, maxRedirects: 2 },
      async () => new Response('', { status: 302, headers: { location: 'https://1.1.1.1/next' } }),
    ),
    /重定向次数太多/,
  )

  for (const badRepo of ['../evil', 'owner/..', './repo', 'owner/.', '../..']) {
    await assert.rejects(
      () => checkPluginUpdate({ root: '/tmp/nonexistent', currentVersion: '1.7.50', repo: badRepo }),
      /仓库格式无效/,
    )
  }

  // 验证 test/pure.test.js 脱敏回归没受影响
  assert.equal(readFileSync(new URL('./pure.test.js', import.meta.url), 'utf8').includes('cookie: ***'), true)
})
