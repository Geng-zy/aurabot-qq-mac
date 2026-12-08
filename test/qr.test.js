import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createQrSessionManager } from '../src/core/qr.js'

test('qr 会话状态机：创建、pending → scanned → confirmed 跃迁与单次确认回调', async () => {
  let now = 1000
  let step = 0
  let confirmedPayload = null
  const qr = createQrSessionManager({ now: () => now, ttlMs: 60_000 })

  const created = qr.create({
    provider: 'bilibili',
    url: 'https://passport.example.com/qr/abc',
    pollFn: async () => {
      step++
      if (step === 1) return { status: 'scanned', message: '已扫码，等待手机端确认' }
      return { status: 'confirmed', credential: { sessdata: 'ok' } }
    },
    onConfirmed: (res) => { confirmedPayload = res },
  })

  assert.equal(created.status, 'pending')
  assert.equal(qr.list().length, 1)

  const p1 = await qr.poll(created.id)
  assert.equal(p1.status, 'scanned')
  assert.equal(confirmedPayload, null)

  const p2 = await qr.poll(created.id)
  assert.equal(p2.status, 'confirmed')
  assert.deepEqual(confirmedPayload?.credential, { sessdata: 'ok' })

  // 已确认后再次 poll 不重复触发 onConfirmed
  confirmedPayload = null
  const p3 = await qr.poll(created.id)
  assert.equal(p3.status, 'confirmed')
  assert.equal(confirmedPayload, null)
  qr.dispose()
})

test('qr 会话：超时过期、手动取消、并发轮询去重、最大数量淘汰与 dispose 清理定时器', async () => {
  let now = 1000
  let pollCalls = 0
  const qr = createQrSessionManager({ now: () => now, ttlMs: 5000, maxSessions: 2 })

  const s1 = qr.create({
    provider: 'test',
    url: 'https://example.com/1',
    pollFn: async () => {
      pollCalls++
      await new Promise((r) => setTimeout(r, 20))
      return { status: 'pending' }
    },
  })

  // 并发 poll 同一会话只触发一次 pollFn
  const [a, b] = await Promise.all([qr.poll(s1.id), qr.poll(s1.id)])
  assert.equal(pollCalls, 1)
  assert.equal(a.status, 'pending')
  assert.equal(b.status, 'pending')

  // 超过 TTL 自动变为 expired
  now += 6000
  const exp = await qr.poll(s1.id)
  assert.equal(exp.status, 'expired')

  // maxSessions 容量限制自动淘汰最早记录
  const s2 = qr.create({ provider: 'test', url: 'https://example.com/2' })
  const s3 = qr.create({ provider: 'test', url: 'https://example.com/3' })
  assert.equal(qr.get(s2.id)?.id, s2.id)
  assert.equal(qr.get(s3.id)?.id, s3.id)
  assert.equal(qr.get(s1.id), null)

  assert.equal(qr.cancel(s2.id)?.status, 'cancelled')
  qr.dispose()
  assert.equal(qr.list().length, 0)
})
