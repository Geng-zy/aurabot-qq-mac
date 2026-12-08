import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createHash, createHmac } from 'node:crypto'

import { createChannels } from '../src/channels/index.js'
import { getPlatformCatalog, getPlatformMeta } from '../src/channels/registry.js'
import { createFeishuAdapter } from '../src/channels/feishu/index.js'
import { decodePbbp2Frame, encodePbbp2Frame } from '../src/channels/feishu/pbbp2.js'
import { createQqBotAdapter } from '../src/channels/qqbot/index.js'
import { createDingTalkAdapter } from '../src/channels/dingtalk/index.js'
import { signQqBotEd25519 } from '../src/channels/shared/webhook-crypto.js'
import { normalize, publicConfig } from '../src/core/config.js'
import { redact } from '../src/core/redact.js'
import { registerConfigSecrets } from '../src/host/config-reactions.js'

const noopLog = { info() {}, warn() {}, debug() {}, error() {}, child() { return this } }
const noopCheckPublicUrl = async () => {}

function makeMockWsFactory(created) {
  return (url, opts) => {
    const ws = {
      url,
      headers: opts?.headers || {},
      sent: [],
      readyState: 0,
      closed: false,
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(d) { this.sent.push(d) },
      close() { this.closed = true; this.readyState = 3 },
    }
    created.push(ws)
    return ws
  }
}

test('飞书适配器：PBBP2 长连接收发/Ping-ACK、Token 刷新、去重白名单、加密 Webhook 与密钥脱敏', async () => {
  const cfg = normalize({
    enabled: true,
    platforms: {
      feishu: {
        enabled: true,
        mode: 'ws',
        domain: 'feishu',
        appId: 'cli_a1',
        appSecret: 'fs_sec_secret_123',
        encryptKey: 'fs_enc_key_456',
        verificationToken: 'fs_vtok_789',
        allow: { private: ['ou_ok'], groups: ['oc_grp1'] },
      },
    },
  })
  registerConfigSecrets(cfg)
  const pub = publicConfig(cfg)
  assert.equal(pub.platforms.feishu.appSecret, '')
  assert.equal(pub.platforms.feishu.appSecretSet, true)
  assert.equal(pub.platforms.feishu.encryptKey, '')
  assert.equal(pub.platforms.feishu.encryptKeySet, true)
  assert.equal(redact('err fs_sec_secret_123').includes('fs_sec_secret_123'), false)

  const wsList = []
  /** @type {Record<string, Function>} */
  const hooks = {}
  const apiRequests = []
  let tokenFetches = 0

  const adapter = createFeishuAdapter({
    getConfig: () => cfg,
    log: noopLog,
    now: () => 1_700_000_000_000,
    checkPublicUrl: noopCheckPublicUrl,
    wsFactory: makeMockWsFactory(wsList),
    registerWebhook: (p, fn) => { hooks[p] = fn; return () => delete hooks[p] },
    fetchImpl: async (url, init) => {
      const u = String(url)
      apiRequests.push({ url: u, method: init?.method, body: init?.body })
      if (u.includes('/tenant_access_token/internal')) {
        tokenFetches += 1
        return new Response(JSON.stringify({ code: 0, tenant_access_token: `t-${tokenFetches}`, expire: 7200 }), { status: 200 })
      }
      if (u.includes('/bot/v3/info/')) {
        return new Response(JSON.stringify({ code: 0, data: { bot: { open_id: 'ou_bot' } } }), { status: 200 })
      }
      if (u.includes('/callback/ws/endpoint')) {
        return new Response(JSON.stringify({ code: 0, data: { URL: 'wss://open.feishu.cn/ws/test' } }), { status: 200 })
      }
      if (u.includes('/im/v1/images')) {
        return new Response(JSON.stringify({ code: 0, data: { image_key: 'img_k_1' } }), { status: 200 })
      }
      if (u.includes('/messages/m_in_1/reply') || u.includes('/im/v1/messages')) {
        return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_out_1' } }), { status: 200 })
      }
      return new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })
    },
  })

  const ch = createChannels({ getMeta: getPlatformMeta })
  ch.add(adapter)
  assert.equal(ch.can('feishu:group:oc_grp1', 'quote'), true)
  assert.equal(ch.can('feishu:group:oc_grp1', 'files'), true)

  const events = []
  adapter.on((e) => events.push(e))
  await adapter.start()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(wsList.length, 1)
  wsList[0].readyState = 1
  wsList[0].onopen?.({})
  assert.equal(adapter.ready(), true)

  // PBBP2 Ping -> Pong 帧
  await wsList[0].onmessage?.({ data: encodePbbp2Frame({ seqId: 1n, method: 0, headers: [{ key: 'type', value: 'ping' }] }) })
  assert.equal(wsList[0].sent.length, 1)
  const pongFrame = decodePbbp2Frame(wsList[0].sent[0])
  assert.equal(pongFrame.headers.some((h) => h.key === 'type' && h.value === 'pong'), true)

  // PBBP2 DATA 入站消息 + 重复过滤 + 白名单拦截
  const evFrame = (eventId, msgId, openId, chatId, chatType, contentText) => encodePbbp2Frame({
    seqId: 2n,
    logId: 9n,
    service: 1,
    method: 1,
    headers: [{ key: 'type', value: 'event' }],
    payload: JSON.stringify({
      header: { event_id: eventId, event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_type: 'user', sender_id: { open_id: openId } },
        message: {
          message_id: msgId,
          chat_id: chatId,
          chat_type: chatType,
          message_type: 'text',
          content: JSON.stringify({ text: contentText }),
          mentions: [],
        },
      },
    }),
  })
  await wsList[0].onmessage?.({ data: evFrame('ev1', 'm_in_1', 'ou_ok', 'oc_grp1', 'p2p', '你好飞书') })
  await wsList[0].onmessage?.({ data: evFrame('ev1', 'm_in_1', 'ou_ok', 'oc_grp1', 'p2p', '重复') })
  await wsList[0].onmessage?.({ data: evFrame('ev2', 'm_in_2', 'ou_intruder', 'oc_grp1', 'p2p', '未授权用户') })
  await new Promise((r) => setTimeout(r, 15))

  const msgs = events.filter((e) => e.type === 'message').map((e) => e.msg)
  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].chatId, 'feishu:private:ou_ok')
  assert.equal(msgs[0].text, '你好飞书')

  // 群里 @ 别人不能算 @ 机器人（mentioned=false, atOthers=true）
  await wsList[0].onmessage?.({
    data: encodePbbp2Frame({
      seqId: 3n,
      logId: 10n,
      service: 1,
      method: 1,
      headers: [{ key: 'type', value: 'event' }],
      payload: JSON.stringify({
        header: { event_id: 'ev_at_other', event_type: 'im.message.receive_v1' },
        event: {
          sender: { sender_type: 'user', sender_id: { open_id: 'ou_ok' } },
          message: {
            message_id: 'm_at_other',
            chat_id: 'oc_grp1',
            chat_type: 'group',
            message_type: 'text',
            content: JSON.stringify({ text: '@_user_1 帮我看下' }),
            mentions: [{ key: '@_user_1', id: { open_id: 'ou_other_person' }, name: '路人甲' }],
          },
        },
      }),
    }),
  })
  await new Promise((r) => setTimeout(r, 15))
  const grpMsg = events.filter((e) => e.type === 'message').map((e) => e.msg).at(-1)
  assert.equal(grpMsg.mentioned, false)
  assert.equal(grpMsg.atOthers, true)

  // 发送引用图文消息
  const sendRes = await adapter.send('feishu:private:ou_ok', [
    { type: 'reply', data: { id: 'm_in_1' } },
    { type: 'image', data: { file: 'base64://' + Buffer.from([1, 2, 3]).toString('base64') } },
    { type: 'text', data: { text: '收到' } },
  ])
  assert.equal(sendRes.messageId, 'om_out_1')
  assert.equal(apiRequests.some((r) => r.url.includes('/im/v1/images')), true)
  assert.equal(apiRequests.some((r) => r.url.includes('/messages/m_in_1/reply')), true)

  // Webhook 加密挑战、防重放时间窗与非法签名拒绝（fail-closed）
  cfg.platforms.feishu.mode = 'webhook'
  const rawBodyObj = { type: 'url_verification', challenge: 'chal_abc', token: 'fs_vtok_789' }
  const key = createHash('sha256').update('fs_enc_key_456', 'utf8').digest()
  const iv = Buffer.alloc(16, 0x05)
  const enc = createCipheriv('aes-256-cbc', key, iv)
  const cipherB64 = Buffer.concat([iv, enc.update(JSON.stringify(rawBodyObj), 'utf8'), enc.final()]).toString('base64')
  const hookBody = JSON.stringify({ encrypt: cipherB64 })
  const sig = createHash('sha256').update(`1700000000n1fs_enc_key_456${hookBody}`, 'utf8').digest('hex')

  const okHook = await hooks.feishu({
    method: 'POST',
    headers: { 'x-lark-request-timestamp': '1700000000', 'x-lark-request-nonce': 'n1', 'x-lark-signature': sig },
    bodyText: hookBody,
    rawBody: Buffer.from(hookBody),
  })
  assert.equal(okHook.status, 200)
  assert.equal(okHook.body.challenge, 'chal_abc')

  const staleSig = createHash('sha256').update(`1700n1fs_enc_key_456${hookBody}`, 'utf8').digest('hex')
  const staleHook = await hooks.feishu({
    method: 'POST',
    headers: { 'x-lark-request-timestamp': '1700', 'x-lark-request-nonce': 'n1', 'x-lark-signature': staleSig },
    bodyText: hookBody,
    rawBody: Buffer.from(hookBody),
  })
  assert.equal(staleHook.status, 401)
  assert.equal(okHook.status, 200)
  assert.equal(okHook.body.challenge, 'chal_abc')

  const badHook = await hooks.feishu({
    method: 'POST',
    headers: { 'x-lark-request-timestamp': '1700', 'x-lark-request-nonce': 'n1', 'x-lark-signature': 'deadbeef' },
    bodyText: hookBody,
    rawBody: Buffer.from(hookBody),
  })
  assert.equal(badHook.status, 401)
  adapter.dispose()
})

test('QQ 官方 Bot 适配器：Gateway Identify/READY/Heartbeat、C2C 与群消息、msg_seq 递增与 Ed25519 Webhook', async () => {
  const cfg = normalize({
    enabled: true,
    platforms: {
      qqbot: {
        enabled: true,
        mode: 'ws',
        sandbox: false,
        appId: '102000111',
        clientSecret: 'qqbot_secret_xyz',
        allow: { private: ['openid_1'], groups: ['grp_open_1'] },
      },
    },
  })
  registerConfigSecrets(cfg)
  assert.equal(publicConfig(cfg).platforms.qqbot.clientSecret, '')
  assert.equal(publicConfig(cfg).platforms.qqbot.clientSecretSet, true)

  const wsList = []
  const hooks = {}
  const posted = []
  const adapter = createQqBotAdapter({
    getConfig: () => cfg,
    log: noopLog,
    now: () => 1_700_000_000_000,
    checkPublicUrl: noopCheckPublicUrl,
    wsFactory: makeMockWsFactory(wsList),
    registerWebhook: (p, fn) => { hooks[p] = fn; return () => delete hooks[p] },
    fetchImpl: async (url, init) => {
      const u = String(url)
      if (u.includes('getAppAccessToken')) {
        return new Response(JSON.stringify({ access_token: 'qb_tok_1', expires_in: 7200 }), { status: 200 })
      }
      if (u.endsWith('/gateway')) {
        return new Response(JSON.stringify({ url: 'wss://api.sgroup.qq.com/websocket' }), { status: 200 })
      }
      posted.push({ url: u, body: JSON.parse(String(init?.body || '{}')) })
      return new Response(JSON.stringify({ id: 'qb_msg_out_1', file_info: 'file_info_99' }), { status: 200 })
    },
  })

  const events = []
  adapter.on((e) => events.push(e))
  await adapter.start()
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(wsList.length, 1)
  wsList[0].readyState = 1
  wsList[0].onopen?.({})

  // op=10 Hello -> 触发 op=2 Identify
  await wsList[0].onmessage?.({ data: JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } }) })
  const ident = JSON.parse(wsList[0].sent[0])
  assert.equal(ident.op, 2)
  assert.equal(ident.d.token, 'QQBot qb_tok_1')

  // op=0 READY -> ready=true
  await wsList[0].onmessage?.({ data: JSON.stringify({ op: 0, s: 1, t: 'READY', d: { session_id: 'sess-1', user: { id: 'bot1', username: 'AuraQQBot' } } }) })
  assert.equal(adapter.ready(), true)

  // 群 @ 消息 + 去重 + 白名单外过滤
  await wsList[0].onmessage?.({
    data: JSON.stringify({
      op: 0,
      s: 2,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: { id: 'in_qb_1', group_openid: 'grp_open_1', content: '<@!102000111> 在吗', author: { member_openid: 'mem_1' } },
    }),
  })
  await wsList[0].onmessage?.({
    data: JSON.stringify({
      op: 0,
      s: 3,
      t: 'GROUP_AT_MESSAGE_CREATE',
      d: { id: 'in_qb_1', group_openid: 'grp_open_1', content: '重复', author: { member_openid: 'mem_1' } },
    }),
  })
  await wsList[0].onmessage?.({
    data: JSON.stringify({
      op: 0,
      s: 4,
      t: 'C2C_MESSAGE_CREATE',
      d: { id: 'in_qb_deny', content: '禁止', author: { user_openid: 'stranger' } },
    }),
  })
  const msgs = events.filter((e) => e.type === 'message').map((e) => e.msg)
  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].chatId, 'qqbot:group:grp_open_1')
  assert.equal(msgs[0].text, '在吗')

  // 两次被动回复同一 msg_id，msg_seq 应依次为 1, 2
  await adapter.send('qqbot:group:grp_open_1', [{ type: 'reply', data: { id: 'in_qb_1' } }, { type: 'text', data: { text: '第一句' } }])
  await adapter.send('qqbot:group:grp_open_1', [{ type: 'reply', data: { id: 'in_qb_1' } }, { type: 'text', data: { text: '第二句' } }])
  assert.equal(posted[0].body.msg_seq, 1)
  assert.equal(posted[1].body.msg_seq, 2)

  // Webhook Ed25519 op=13 验证 & 错误签名拒绝
  cfg.platforms.qqbot.mode = 'webhook'
  const valRes = await hooks.qqbot({
    method: 'POST',
    headers: {},
    bodyText: JSON.stringify({ op: 13, d: { plain_token: 'pt_123', event_ts: '1700000000' } }),
    rawBody: Buffer.from('{}'),
  })
  assert.equal(valRes.status, 200)
  assert.equal(valRes.body.signature, signQqBotEd25519({ botSecret: 'qqbot_secret_xyz', timestamp: '1700000000', plainToken: 'pt_123' }))

  // op=13 拒绝伪造 JSON 签名预言机与过期时间戳
  const oracleRes = await hooks.qqbot({
    method: 'POST',
    headers: {},
    bodyText: JSON.stringify({ op: 13, d: { plain_token: '{"op":0,"t":"C2C_MESSAGE_CREATE"}', event_ts: '1700000000' } }),
    rawBody: Buffer.from('{}'),
  })
  assert.equal(oracleRes.status, 400)

  const staleOp13 = await hooks.qqbot({
    method: 'POST',
    headers: {},
    bodyText: JSON.stringify({ op: 13, d: { plain_token: 'pt_123', event_ts: '1700000999' } }),
    rawBody: Buffer.from('{}'),
  })
  assert.equal(staleOp13.status, 400)

  const badEd = await hooks.qqbot({
    method: 'POST',
    headers: { 'x-signature-ed25519': '0'.repeat(128), 'x-signature-timestamp': '1700000000' },
    bodyText: JSON.stringify({ op: 0, t: 'C2C_MESSAGE_CREATE', d: {} }),
    rawBody: Buffer.from('{}'),
  })
  assert.equal(badEd.status, 401)
  adapter.dispose()
})

test('钉钉适配器：Stream Mode ping/CALLBACK ACK、sessionWebhook 回复、OpenAPI 降级与 HMAC Webhook', async () => {
  let clock = 1_700_000_000_000
  const cfg = normalize({
    enabled: true,
    platforms: {
      dingtalk: {
        enabled: true,
        mode: 'stream',
        clientId: 'ding_cid_1',
        clientSecret: 'ding_sec_abc',
        robotCode: 'ding_bot_1',
        allow: { private: ['staff_1'], groups: ['conv_grp_1'] },
      },
    },
  })
  registerConfigSecrets(cfg)
  assert.equal(publicConfig(cfg).platforms.dingtalk.clientSecret, '')
  assert.equal(publicConfig(cfg).platforms.dingtalk.clientSecretSet, true)

  const wsList = []
  const hooks = {}
  const outboundCalls = []
  const adapter = createDingTalkAdapter({
    getConfig: () => cfg,
    log: noopLog,
    now: () => clock,
    checkPublicUrl: noopCheckPublicUrl,
    wsFactory: makeMockWsFactory(wsList),
    registerWebhook: (p, fn) => { hooks[p] = fn; return () => delete hooks[p] },
    fetchImpl: async (url, init) => {
      const u = String(url)
      if (u.includes('/gateway/connections/open')) {
        return new Response(JSON.stringify({ endpoint: 'wss://wss-open.dingtalk.com/connect', ticket: 'tk-1' }), { status: 200 })
      }
      if (u.includes('/oauth2/accessToken')) {
        return new Response(JSON.stringify({ accessToken: 'dt_tok_1', expireIn: 7200 }), { status: 200 })
      }
      outboundCalls.push({ url: u, body: JSON.parse(String(init?.body || '{}')) })
      return new Response(JSON.stringify({ errcode: 0, processQueryKey: 'pqk_1' }), { status: 200 })
    },
  })

  const events = []
  adapter.on((e) => events.push(e))
  await adapter.start()
  await new Promise((r) => setTimeout(r, 15))
  wsList[0].readyState = 1
  wsList[0].onopen?.({})
  assert.equal(adapter.ready(), true)

  // Stream Ping ACK
  wsList[0].onmessage?.({ data: JSON.stringify({ type: 'SYSTEM', headers: { topic: 'ping', messageId: 'sys-1' }, data: '{"opaque":"1"}' }) })
  assert.equal(JSON.parse(wsList[0].sent[0]).headers.messageId, 'sys-1')

  // Stream CALLBACK 消息入站 + sessionWebhook 回复
  wsList[0].onmessage?.({
    data: JSON.stringify({
      type: 'CALLBACK',
      headers: { topic: '/v1.0/im/bot/messages/get', messageId: 'cb-1' },
      data: JSON.stringify({
        msgId: 'dt_m1',
        conversationType: '2',
        conversationId: 'conv_grp_1',
        senderStaffId: 'staff_1',
        senderNick: '小明',
        text: { content: '你好钉钉' },
        sessionWebhook: 'https://oapi.dingtalk.com/robot/sendBySession?session=abc',
        sessionWebhookExpiredTime: clock + 60_000,
      }),
    }),
  })
  assert.equal(JSON.parse(wsList[0].sent[1]).headers.messageId, 'cb-1')
  await new Promise((r) => setTimeout(r, 15))
  const msg = events.find((e) => e.type === 'message')?.msg
  assert.equal(msg?.chatId, 'dingtalk:group:conv_grp_1')
  assert.equal(msg?.text, '你好钉钉')

  await adapter.send('dingtalk:group:conv_grp_1', [{ type: 'text', data: { text: '走 sessionWebhook' } }])
  assert.match(outboundCalls[0].url, /sendBySession/)

  // 推进时钟使 sessionWebhook 过期，自动回退 OpenAPI groupMessages/send
  clock += 120_000
  await adapter.send('dingtalk:group:conv_grp_1', [{ type: 'text', data: { text: '走 OpenAPI' } }])
  assert.match(outboundCalls[1].url, /\/v1\.0\/robot\/groupMessages\/send/)

  // Webhook HMAC 验证与拒绝
  cfg.platforms.dingtalk.mode = 'webhook'
  const sign = createHmac('sha256', 'ding_sec_abc').update(`${clock}\nding_sec_abc`).digest('base64')
  const okRes = await hooks.dingtalk({
    method: 'POST',
    headers: { timestamp: String(clock), sign },
    bodyText: JSON.stringify({ msgId: 'dt_wh_1', conversationType: '1', senderStaffId: 'staff_1', text: { content: 'wh' } }),
    rawBody: Buffer.from('{}'),
  })
  assert.equal(okRes.status, 200)
  const badRes = await hooks.dingtalk({
    method: 'POST',
    headers: { timestamp: String(clock), sign: 'bad-sign' },
    bodyText: '{}',
    rawBody: Buffer.from('{}'),
  })
  assert.equal(badRes.status, 401)

  const catalog = getPlatformCatalog()
  assert.equal(catalog.some((p) => p.id === 'feishu'), true)
  assert.equal(catalog.some((p) => p.id === 'qqbot'), true)
  assert.equal(catalog.some((p) => p.id === 'dingtalk'), true)
  adapter.dispose()
})
