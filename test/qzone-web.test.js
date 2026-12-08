import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tmp = mkdtempSync(join(tmpdir(), 'aurabot-p0-qzone-'))
process.env.AURABOT_DATA_DIR = tmp

const { createQzoneOneBot, QZONE_ACTIONS } = await import('../src/channels/qq/qzone-web.js')
const { createQzone } = await import('../src/channels/qq/features/diary/qzone.js')
const { dataDir, readJson, writeJson } = await import('../src/core/store.js')
const { normalize } = await import('../src/core/config.js')

const credentials = {
  uin: 'o3150765811',
  cookies: 'uin=o3150765811; skey=test-skey; p_skey=test-p-skey',
}
const silent = { warn() {}, info() {}, debug() {} }

function qzoneWith({ fetchImpl, calls = [], ...options } = {}) {
  const onebot = {
    async call(action, params, opts) {
      calls.push({ action, params, opts })
      if (action === 'get_credentials') return credentials
      return { delegated: action }
    },
  }
  const qzone = createQzoneOneBot({
    onebot,
    log: silent,
    fetchImpl,
    sleepImpl: async () => {},
    minIntervalMs: 0,
    getConfig: () => ({ diary: { qzoneWebCompat: true } }),
    ...options,
  })
  return { qzone, calls }
}

test('diary.qzoneWebCompat 默认关闭；关闭时走原网关，开启时走 QZone Web CGI', async (t) => {
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  assert.equal(normalize({ gateway: 'onebot' }).diary.qzoneWebCompat, false)
  assert.equal(normalize({ gateway: 'onebot', diary: { qzoneWebCompat: true } }).diary.qzoneWebCompat, true)
  assert.ok(QZONE_ACTIONS.has('send_qzone_msg'))

  const offCalls = []
  const off = createQzoneOneBot({
    onebot: { async call(action, params) { offCalls.push({ action, params }); return { native: true } } },
    getConfig: () => normalize({ gateway: 'onebot' }),
    fetchImpl: async () => { throw new Error('关闭时不该走 Web') },
    sleepImpl: async () => {},
    minIntervalMs: 0,
  })
  assert.deepEqual(await off.call('get_qzone_msg_list', { num: 1 }), { native: true })
  assert.equal(offCalls[0].action, 'get_qzone_msg_list')

  const requests = []
  const calls = []
  const { qzone } = qzoneWith({
    calls,
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init })
      return new Response('callback({"code":0,"total":4,"msglist":[{"tid":"post-1","content":"hello","created_time":123,"cmtnum":2,"pic":[]}]})', { status: 200 })
    },
  })
  const result = await qzone.call('get_qzone_msg_list', { num: 1 })
  assert.equal(calls[0].action, 'get_credentials')
  assert.deepEqual(calls[0].params, { domain: 'qzone.qq.com' })
  assert.equal(result.total, 4)
  assert.equal(result.msglist[0].tid, 'post-1')
  assert.equal(result.msglist[0].comment_num, 2)
  assert.match(requests[0].url, /emotion_cgi_msglist_v6/)
  assert.match(requests[0].init.headers.Cookie, /p_skey=test-p-skey/)
})

test('QZone 写/详情/删除/点赞/取消点赞/评论与 feeds 映射到 CGI 请求', async () => {
  const requests = []
  const { qzone, calls } = qzoneWith({
    fetchImpl: async (url, init) => {
      const request = { url: String(url), init }
      requests.push(request)
      const body = request.url.includes('emotion_cgi_msgdetail_v6')
        ? '{"code":0,"tid":"post-1","content":"details","cmtnum":0,"commentlist":[]}'
        : request.url.includes('emotion_cgi_publish_v6')
          ? '{"code":0,"t1_tid":"post-2","t1_time":456}'
          : request.url.includes('feeds3_html_more')
            ? "_preloadCallback({code:0,data:{main:{hasMoreFeeds:false},data:[{uin:10002,nickname:'好友',abstime:111,appid:311,key:'feed-1',html:'hi'}]}});"
            : '{"code":0}'
      return new Response(body, { status: 200 })
    },
  })

  const detail = await qzone.call('get_qzone_msg_detail', { tid: 'post-1' })
  const posted = await qzone.call('send_qzone_msg', { content: 'hello', ugc_right: 16, target_uins: [10001] })
  await qzone.call('delete_qzone_msg', { tid: posted.tid })
  await qzone.call('like_qzone', { tid: 'post-1', abstime: 123 })
  await qzone.call('unlike_qzone', { tid: 'post-1', abstime: 123 })
  await qzone.call('comment_qzone', { tid: 'post-1', content: 'nice' })
  const feeds = await qzone.call('get_qzone_feeds', { count: 5 })

  assert.equal(detail.content, 'details')
  assert.equal(posted.tid, 'post-2')
  assert.equal(feeds.feeds[0].key, 'feed-1')
  assert.deepEqual(calls.map((c) => c.action), ['get_credentials'])
  assert.deepEqual(requests.map((r) => new URL(r.url).pathname.split('/').pop()), [
    'emotion_cgi_msgdetail_v6', 'emotion_cgi_publish_v6', 'emotion_cgi_delete_v6',
    'internal_dolike_app', 'internal_unlike_app', 'emotion_cgi_re_feeds', 'feeds3_html_more',
  ])
  assert.equal(new URLSearchParams(requests[1].init.body).get('allow_uins'), '10001')
  assert.equal(new URLSearchParams(requests[1].init.body).get('con'), 'hello')
  assert.equal(new URLSearchParams(requests[5].init.body).get('content'), 'nice')
})

test('syncHistory：本地记录的 tid 都找到后提前结束，且不误标期间新加记录', async () => {
  const entry = (tid) => ({ at: Date.now() - 60_000, text: '日记', ok: true, tid, dryRun: false, visibility: 'all', error: '' })
  writeJson(dataDir('diary.json'), { plan: { day: '', times: [], done: [] }, history: [entry('diary-1'), entry('diary-2')] })
  const onebotCalls = []
  const qzone = createQzone({
    getConfig: () => normalize({ gateway: 'onebot' }),
    onebot: { async call(action, params) { onebotCalls.push({ action, params }); return { total: 5509, msglist: [{ tid: 'diary-1' }, { tid: 'diary-2' }] } } },
    hub: {},
    log: silent,
  })
  const result = await qzone.syncHistory()
  assert.equal(result.ok, true)
  assert.equal(result.warning, undefined)
  assert.equal(onebotCalls.length, 1)
  const saved = readJson(dataDir('diary.json'), () => ({}))
  assert.ok(saved.history.every((h) => h.remoteCheckedAt))

  const original = entry('keep')
  writeJson(dataDir('diary.json'), { plan: { day: '', times: [], done: [] }, history: [original] })
  const qzoneRace = createQzone({
    getConfig: () => normalize({ gateway: 'onebot' }),
    onebot: {
      async call() {
        writeJson(dataDir('diary.json'), { plan: { day: '', times: [], done: [] }, history: [original, entry('imported')] })
        return { total: 5509, msglist: [{ tid: 'keep' }] }
      },
    },
    hub: {},
    log: silent,
  })
  assert.deepEqual(await qzoneRace.syncHistory(), { ok: true })
  const savedRace = readJson(dataDir('diary.json'), () => ({}))
  assert.equal(savedRace.history[1].deletedAt, undefined)
})

test('QZone 客户端默认使用实例级限速器：慢请求不阻塞另一客户端，显式注入 limiter 可共享排队', async () => {
  const { createQzoneClient, createQzoneRateLimiter } = await import('../src/channels/qq/qzone-web.js')
  const onebot = { async call() { return credentials } }
  let releaseSlow
  const slowGate = new Promise((resolve) => { releaseSlow = resolve })
  const fastClientDone = []

  const slowClient = createQzoneClient({
    onebot,
    log: silent,
    sleepImpl: async () => {},
    minIntervalMs: 0,
    fetchImpl: async () => {
      await slowGate
      return new Response('{"code":0,"total":0,"msglist":[]}', { status: 200 })
    },
  })
  const fastClient = createQzoneClient({
    onebot,
    log: silent,
    sleepImpl: async () => {},
    minIntervalMs: 0,
    fetchImpl: async () => new Response('{"code":0,"total":1,"msglist":[]}', { status: 200 }),
  })

  const slowPromise = slowClient.call('get_qzone_msg_list', {})
  const fastRes = await fastClient.call('get_qzone_msg_list', {})
  fastClientDone.push(fastRes.total)
  assert.deepEqual(fastClientDone, [1], '不同客户端实例间不应受全局尾链阻塞')
  releaseSlow()
  await slowPromise

  const order = []
  const sharedLimiter = createQzoneRateLimiter({ minIntervalMs: 0, postWaitMs: 0, sleepImpl: async () => {} })
  let releaseFirst
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })
  const c1 = createQzoneClient({
    onebot,
    log: silent,
    limiter: sharedLimiter,
    fetchImpl: async () => { order.push('c1:start'); await firstGate; order.push('c1:end'); return new Response('{"code":0,"total":0,"msglist":[]}') },
  })
  const c2 = createQzoneClient({
    onebot,
    log: silent,
    limiter: sharedLimiter,
    fetchImpl: async () => { order.push('c2:run'); return new Response('{"code":0,"total":0,"msglist":[]}') },
  })
  const p1 = c1.call('get_qzone_msg_list', {})
  const p2 = c2.call('get_qzone_msg_list', {})
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(order, ['c1:start'])
  releaseFirst()
  await Promise.all([p1, p2])
  assert.deepEqual(order, ['c1:start', 'c1:end', 'c2:run'])
})
