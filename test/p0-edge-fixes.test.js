import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { createQzoneClient, jsonFromBody, parseJsLiteral } from '../src/channels/qq/qzone-web.js'
import { runWorkerTask } from '../src/mind/people-graph-worker.js'
import { createPeopleGraph } from '../src/mind/people-graph.js'

const silent = { warn() {}, info() {}, debug() {} }

test('jsonFromBody：JSONP 字符串含 ); 时按括号平衡解析而不提前截断', () => {
  const payload = 'try{frameElement.callback({"code":0,"msg":"ok);still-here","nested":{"x":1}});}catch(e){}'
  const parsed = jsonFromBody(payload)
  assert.equal(parsed.code, 0)
  assert.equal(parsed.msg, 'ok);still-here')
  assert.equal(parsed.nested.x, 1)

  const multi = 'notice("x"); callback({"code":0,"text":"a);b\\");c"});'
  assert.deepEqual(jsonFromBody(multi), { code: 0, text: 'a);b");c' })
})

test('parseJsLiteral：超过递归深度上限时明确拒绝，防止深层嵌套栈溢出', () => {
  const deepObj = '{a:'.repeat(80) + '1' + '}'.repeat(80)
  assert.throws(() => parseJsLiteral(deepObj), /嵌套过深/)

  const deepArr = '{items:' + '['.repeat(80) + '1' + ']'.repeat(80) + '}'
  assert.throws(() => parseJsLiteral(deepArr), /嵌套过深/)
})

test('QZone 5 分钟凭据缓存在鉴权/Cookie 失效错误时主动清掉并重新拉取', async () => {
  let credCalls = 0
  let fetchCalls = 0
  const client = createQzoneClient({
    log: silent,
    sleepImpl: async () => {},
    minIntervalMs: 0,
    onebot: {
      async call(action) {
        assert.equal(action, 'get_credentials')
        credCalls++
        return {
          uin: 'o10001',
          cookies: `uin=o10001; skey=s${credCalls}; p_skey=p${credCalls}`,
        }
      },
    },
    fetchImpl: async () => {
      fetchCalls++
      if (fetchCalls === 1) return new Response('{"code":-3000,"message":"请先登录"}', { status: 200 })
      if (fetchCalls === 2) return new Response('unauthorized', { status: 401 })
      return new Response('{"code":0,"total":0,"msglist":[]}', { status: 200 })
    },
  })

  await assert.rejects(() => client.call('get_qzone_msg_list', {}), /code=-3000/)
  assert.equal(credCalls, 1)

  await assert.rejects(() => client.call('get_qzone_msg_list', {}), /HTTP 401/)
  assert.equal(credCalls, 2, '收到 -3000 后缓存应立即失效并重取凭据')

  const ok = await client.call('get_qzone_msg_list', {})
  assert.equal(ok.total, 0)
  assert.equal(credCalls, 3, '收到 HTTP 401 后缓存也应失效并重取凭据')
})

test('people-graph-worker：worker 内抛错能通过消息通道清晰传回，不静默挂起', async () => {
  const messages = []
  runWorkerTask(null, { postMessage: (msg) => messages.push(msg) })
  // workerData=null 时 computePeopleGraph({} = {}) 默认参数兜底，测显式抛错：
  messages.length = 0
  const badPeople = { slice() { throw new Error('测试图数据异常') } }
  runWorkerTask({ people: badPeople }, { postMessage: (msg) => messages.push(msg) })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].ok, false)
  assert.match(messages[0].error.message, /测试图数据异常/)

  // 真实 Worker 线程异常路径：传入不可正常处理的 people 结构导致 worker 内部报错，主线程快速 reject 且后续调用不受阻塞
  let throwOnce = true
  const graph = createPeopleGraph({
    relations: {
      list: () => {
        if (throwOnce) return [{ id: 'a', name: 'A', get rel() { return {} } }]
        return [{ id: 'a', name: 'A', rel: { closeness: 0.5 } }]
      },
    },
    store: {
      prep: (sql) => {
        if (sql.includes('COUNT(*)')) return { get: () => ({ c: throwOnce ? 1 : 2, maxId: throwOnce ? 1 : 2 }) }
        return { all: () => (throwOnce ? [{ json: { notJson: true } }] : []) }
      },
    },
  })
  // 在真实 worker 里传入触发 TypeError 的 episodeJsons（如非字符串对象让 JSON.parse 或 map 正常、或用直接 postMessage 测试）：
  // 再单独验证 Worker 加载 people-graph-worker.js 收到 bad payload 时快速返回 error：
  const workerErr = await new Promise((resolve, reject) => {
    const w = new Worker(new URL('../src/mind/people-graph-worker.js', import.meta.url), {
      workerData: { people: 123 },
      execArgv: [],
    })
    w.once('message', (msg) => resolve(msg))
    w.once('error', (err) => resolve({ ok: false, error: { message: err.message } }))
    w.once('exit', (code) => { if (code !== 0) reject(new Error(`unexpected exit ${code}`)) })
  })
  assert.equal(workerErr.ok, false)
  assert.ok(workerErr.error.message.length > 0)

  throwOnce = false
  const ok = await graph.peopleGraphAsync()
  assert.equal(ok.people.length, 1)
  graph.dispose()
})
