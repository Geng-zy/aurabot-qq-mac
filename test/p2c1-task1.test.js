import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalize } from '../src/core/config.js'
import { cleanOutboundText, parseReply } from '../src/chat/reply.js'
import { guardReply, unwrapDraftAndSay } from '../src/chat/output-guard.js'
import { rescueFromThinking } from '../src/chat/steps.js'
import { isContentRejectionError, isInputRejection } from '../src/core/input-rejection.js'
import { parseStrictMemoryJson, sanitizeMemoryGist } from '../src/mind/memory/text.js'
import { createMindAdapter } from '../src/mind-adapter/index.js'
import { clampParam, defaults as mindDefaults, paramOf } from '../src/mind/params.js'
import {
  classifyDeliveryReceipt,
  clearAtomicPendingMarker,
  readAtomicPendingMarker,
  writeAtomicPendingMarker,
} from '../src/mind-adapter/delivery-receipt.js'
import { createDisconnectAlerts, resolveAlertChatId } from '../src/host/disconnect-alert.js'
import qqToolsMod, { isLegacyDirectRecordOrForeign } from '../src/channels/qq/features/qq-tools/index.js'
import { dayStartEpoch, shiftedDayKey } from '../src/core/clock.js'
import { createQzone } from '../src/channels/qq/features/diary/qzone.js'
import { cleanSpeechForTts, splitSpeakable } from '../src/core/tags.js'
import { textToSpeech } from '../src/voice/tts.js'
import { gitEnv } from '../src/core/backup-push.js'
import { fetchWithMirrorFallback, mirrorCandidates } from '../src/core/github-mirror.js'
import { applyPluginUpdate, checkPluginUpdate, detectInstallKind } from '../src/core/update.js'

test('1A: 管理员私聊也无条件剥离系统提示/内部备忘，代码围栏内保留，</draft><say> 解包不吞正文', () => {
  const dirty = '<system-reminder>秘密规则</system-reminder>\n「内部备忘」\n- 第一条内部备忘\n\n正常回复你好呀'
  assert.equal(cleanOutboundText(dirty, { ownerPrivate: true }).trim(), '正常回复你好呀')
  const fenced = '```txt\n<system-reminder>示例保留</system-reminder>\n```\n外面的正文'
  assert.match(cleanOutboundText(fenced, { ownerPrivate: true }), /示例保留/)
  assert.equal(unwrapDraftAndSay('思考草稿</draft><say>这是给对方看的</say>'), '这是给对方看的')
  assert.equal(guardReply('</draft><say>早上好</say>'), '早上好')
})

test('1B: rescueFromThinking 拒绝中文提纲/分析，保留简短口语定稿；isInputRejection 识别 400 敏感内容拒收', () => {
  assert.equal(rescueFromThinking('一、核心问题分析：\n1. 先确认上下文'), '')
  assert.equal(rescueFromThinking('# 总结：\n分析：这里不合适'), '')
  assert.equal(rescueFromThinking('定稿：好呀，我等下就去吃午饭。'), '好呀，我等下就去吃午饭。')
  assert.equal(isContentRejectionError({ status: 400, code: 'CONTENT_FILTER', message: 'content rejected by sensitive' }), true)
  assert.equal(isContentRejectionError({ message: 'HTTP 400 sensitive content' }), true)
  assert.equal(isContentRejectionError({ status: 500, message: 'internal server error' }), false)
  assert.equal(isInputRejection({ type: 'turn/end', reason: { kind: 'error', error: { code: 'INVALID_REQUEST', status: 400, message: 'sensitive content' } } }), true)
})

test('1C: parseStrictMemoryJson 严格校验 + sanitizeMemoryGist 清洗脏外壳 + group.memoryExtract 默认关及分群覆写', async (t) => {
  assert.equal(parseStrictMemoryJson('{"episodes":[]}').episodes.length, 0)
  assert.equal(parseStrictMemoryJson('{"episodes":[{"type":"event","gist":"喝奶茶"}]}').episodes[0].gist, '喝奶茶')
  assert.equal(parseStrictMemoryJson('not json at all'), null)
  assert.equal(sanitizeMemoryGist('（你记得这些事）[qq:private:1] 喝了热美式'), '喝了热美式')

  const defCfg = normalize({})
  assert.equal(defCfg.group.memoryExtract, false)

  const asks = []
  let tickTime = Date.UTC(2026, 10, 10, 2, 0, 0)
  const dir = mkdtempSync(join(tmpdir(), 'kith-p2c1-mem-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let liveCfg = normalize({
    ownerQQ: '1',
    group: { memoryExtract: false, overrides: { '888': { memoryExtract: true } } },
  })
  const adapter = createMindAdapter({
    memoryDb: true,
    getConfig: () => liveCfg,
    now: () => tickTime,
    ask: async (o) => {
      asks.push(o)
      return '{"episodes":[]}'
    },
  })
  t.after(() => adapter.mind.close())
  adapter.perceive({ chatId: 'group:777', kind: 'group', userId: '2', nickname: '乙', text: '普通群聊不该抽记忆', messageId: 'm1' })
  adapter.perceive({ chatId: 'group:888', kind: 'group', userId: '2', nickname: '甲', text: '开启群应该抽记忆', messageId: 'm2' })
  tickTime += 20 * 60_000
  await adapter.encodeTick()
  assert.equal(asks.filter((a) => String(a.text || '').includes('普通群聊不该抽记忆')).length, 0)
  assert.equal(asks.filter((a) => String(a.text || '').includes('开启群应该抽记忆')).length, 1)
})

test('1D: 送达四态回执、fsync 原子挂起标记、weekdayMaxShiftHours 与 speakUp 布尔规范化', (t) => {
  assert.equal(classifyDeliveryReceipt({ delivered: true }).status, 'delivered')
  assert.equal(classifyDeliveryReceipt({ silent: true }).status, 'silent')
  assert.equal(classifyDeliveryReceipt(false).status, 'not-sent')
  assert.equal(classifyDeliveryReceipt(null).status, 'unknown')

  const dir = mkdtempSync(join(tmpdir(), 'kith-p2c1-marker-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const markerPath = join(dir, 'pending.json')
  writeAtomicPendingMarker(markerPath, { chatId: 'private:1', queuedAt: 12345 })
  assert.equal(readAtomicPendingMarker(markerPath).queuedAt, 12345)
  clearAtomicPendingMarker(markerPath)
  assert.equal(existsSync(markerPath), false)

  assert.equal(mindDefaults()['body.weekdayMaxShiftHours'], 24)
  assert.equal(mindDefaults()['motivation.speakUp'], true)
  const speakParam = paramOf('motivation.speakUp')
  assert.equal(clampParam(speakParam, 'false'), false)
  assert.equal(clampParam(speakParam, 0), false)
  assert.equal(clampParam(speakParam, 'true'), true)
})

test('1E.1: QQ 断线多渠道告警防抖（秒重连取消）+ 多渠道投递 + 冷却防刷屏', async () => {
  const sentTg = []
  const sentQb = []
  const sentHooks = []
  let curTime = 1_700_000_000_000
  const cfg = normalize({
    enabled: true,
    dryRun: false,
    debug: false,
    botQQ: '20002',
    alerts: {
      disconnect: {
        enabled: true,
        debounceSec: 0.04,
        cooldownMin: 30,
        telegramChatId: '123456',
        qqbotTarget: 'user_abc',
        webhookUrl: 'https://1.1.1.1/hook',
        webhookSecret: 'sec_key',
      },
    },
  })
  assert.equal(resolveAlertChatId('telegram', '123456'), 'telegram:private:123456')
  assert.equal(resolveAlertChatId('telegram', '-100999'), 'telegram:group:-100999')
  assert.equal(resolveAlertChatId('qqbot', 'user_abc'), 'qqbot:private:user_abc')

  const alerts = createDisconnectAlerts({
    getConfig: () => cfg,
    now: () => curTime,
    channels: {
      get: (p) => {
        if (p === 'telegram') return { ready: () => true, send: async (c, s) => sentTg.push({ c, s }) }
        if (p === 'qqbot') return { ready: () => true, send: async (c, s) => sentQb.push({ c, s }) }
        return null
      },
    },
    fetchImpl: async (url, init) => {
      sentHooks.push({ url, init })
      return new Response('ok', { status: 200 })
    },
  })

  // 短暂断线但在防抖期重连 -> 不应告警
  alerts.handleStateEvent({ platform: 'qq', state: 'connected' })
  alerts.handleStateEvent({ platform: 'qq', state: 'disconnected', problem: '短暂抖动' })
  await new Promise((r) => setTimeout(r, 15))
  alerts.handleStateEvent({ platform: 'qq', state: 'connected' })
  await new Promise((r) => setTimeout(r, 45))
  assert.equal(sentTg.length, 0)
  assert.equal(sentQb.length, 0)
  assert.equal(sentHooks.length, 0)

  // 真正断线超过防抖期 -> 三渠道均发送
  alerts.handleStateEvent({ platform: 'qq', state: 'disconnected', problem: '网关断开' })
  await new Promise((r) => setTimeout(r, 65))
  assert.equal(sentTg.length, 1)
  assert.equal(sentQb.length, 1)
  assert.equal(sentHooks.length, 1)
  assert.match(String(sentHooks[0].init.headers['x-kith-signature']), /^sha256=[a-f0-9]{64}$/)

  // 冷却期内再次断线 -> 不重复发送
  alerts.handleStateEvent({ platform: 'qq', state: 'connected' })
  alerts.handleStateEvent({ platform: 'qq', state: 'error', detail: '又断了' })
  await new Promise((r) => setTimeout(r, 65))
  assert.equal(sentTg.length, 1)

  // 超过冷却期后恢复告警
  curTime += 31 * 60_000
  alerts.handleStateEvent({ platform: 'qq', state: 'connected' })
  alerts.handleStateEvent({ platform: 'qq', state: 'error', detail: '长断线' })
  await new Promise((r) => setTimeout(r, 65))
  assert.equal(sentTg.length, 2)
  alerts.dispose()
})

test('1E.2: qq_chat_history 与 qq_history_message 严格限定当前会话与连接（crossRead=off 提前拒绝 / 外群消息过滤 / botQQ 快照）', async () => {
  let activeCfg = normalize({ ownerQQ: '1', botQQ: '2000', allow: { private: ['1', '3'], groups: ['100', '200'] }, group: { crossRead: 'off' } })
  const onebotCalls = []
  let mockGetMsg = null
  let buildFn
  qqToolsMod.setup({
    config: () => activeCfg,
    tool: (fn) => { buildFn = fn },
    core: {
      hub: {
        turnSendersAllOwner: () => true,
        recentFiles: () => [],
        sendSegments: async () => ({}),
      },
      onebot: {
        call: async (action, params) => {
          onebotCalls.push({ action, params })
          if (action === 'get_group_msg_history') {
            return {
              messages: [
                { message_id: 11, message_type: 'group', group_id: 100, user_id: 3, sender: { nickname: '本群' }, time: 1700000000, message: [{ type: 'text', data: { text: '群100消息' } }] },
                { message_id: 12, message_type: 'group', group_id: 200, user_id: 3, sender: { nickname: '外群' }, time: 1700000010, message: [{ type: 'text', data: { text: '群200串台消息' } }] },
                { message_id: 13, self_id: 9999, message_type: 'group', group_id: 100, user_id: 3, sender: { nickname: '旧号' }, time: 1700000020, message: [{ type: 'text', data: { text: '旧连接消息' } }] },
              ],
            }
          }
          if (action === 'get_msg') return mockGetMsg
          return {}
        },
      },
    },
  })
  const groupTools = buildFn({ chat: { chatId: 'qq:group:100', kind: 'group', groupId: '100' }, level: 'social', sessionId: 's1' })
  const historyTool = groupTools.find((t) => t.name === 'qq_chat_history')
  const singleTool = groupTools.find((t) => t.name === 'qq_history_message')
  assert.ok(historyTool && singleTool)

  // crossRead=off 时传 group 立即拒绝且不调 get_group_list / history
  const crossRes = await historyTool.execute({ group: '200' })
  assert.equal(crossRes.ok, false)
  assert.equal(onebotCalls.length, 0)

  // 只保留当前群当前 bot 的消息
  const curRes = await historyTool.execute({ count: 10 })
  assert.equal(curRes.ok, true)
  assert.match(curRes.message, /群100消息/)
  assert.doesNotMatch(curRes.message, /群200串台消息/)
  assert.doesNotMatch(curRes.message, /旧连接消息/)

  // qq_history_message 拒绝他群、外账号，放行当前群消息
  mockGetMsg = { message_id: 21, message_type: 'group', group_id: 200, user_id: 3, message: [{ type: 'text', data: { text: '他群消息' } }] }
  assert.equal((await singleTool.execute({ message_id: '21' })).ok, false)
  mockGetMsg = { message_id: 22, message_type: 'group', group_id: 100, self_id: 9999, user_id: 3, message: [{ type: 'text', data: { text: '他号消息' } }] }
  assert.equal((await singleTool.execute({ message_id: '22' })).ok, false)
  mockGetMsg = { message_id: 23, message_type: 'group', group_id: 100, self_id: 2000, user_id: 3, sender: { nickname: '甲' }, time: 1700000100, message: [{ type: 'text', data: { text: '正主消息' } }] }
  const okSingle = await singleTool.execute({ message_id: '23' })
  assert.equal(okSingle.ok, true)
  assert.match(okSingle.message, /正主消息/)
  assert.equal(isLegacyDirectRecordOrForeign({ message_type: 'private', group_id: 0, user_id: 99 }, { groupId: '', userId: '3', botQQ: '2000' }), true)
})

test('1E.3: 会话压缩触发阈值与保留比例配置生效（normalize / shouldRotate / carryOver）', () => {
  const cfg = normalize({ chat: { compaction: { triggerRatio: 0.2, keepRatio: 0.4 } } })
  // keepRatio 强制严格小于 triggerRatio
  assert.equal(cfg.chat.compaction.triggerRatio, 0.2)
  assert.equal(cfg.chat.compaction.keepRatio, 0.19)

  const T0 = Date.UTC(2026, 10, 10, 4, 0, 0)
  const smallBudgetAdapter = createMindAdapter({
    memoryDb: true,
    getConfig: () => normalize({ ownerQQ: '1', chat: { compaction: { triggerRatio: 0.25, keepRatio: 0.02 } } }),
    now: () => T0,
  })
  assert.equal(smallBudgetAdapter.shouldRotate({ lastInput: 24999, contextWindow: 100000, lastAt: T0 }), '')
  assert.match(smallBudgetAdapter.shouldRotate({ lastInput: 25000, contextWindow: 100000, lastAt: T0 }), /上下文/)
  smallBudgetAdapter.mind.close()
})

test('1E.4: 日记跨午夜日界线（04:00 默认 vs 00:00 自然日）与 diary.json 数组兼容', (t) => {
  // 上海时区 2026-11-11 02:30 (UTC 2026-11-10 18:30)
  const preBoundary = Date.UTC(2026, 10, 10, 18, 30, 0)
  assert.equal(shiftedDayKey(preBoundary, 'Asia/Shanghai', '04:00'), '2026-11-10')
  assert.equal(shiftedDayKey(preBoundary, 'Asia/Shanghai', '00:00'), '2026-11-11')
  assert.equal(dayStartEpoch(preBoundary, 'Asia/Shanghai', '04:00'), Date.UTC(2026, 10, 9, 20, 0, 0))

  const dir = mkdtempSync(join(tmpdir(), 'kith-p2c1-diary-'))
  process.env.KITH_DATA_DIR = dir
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // 旧格式数组 + time 字段兼容
  const prevAt = Date.UTC(2026, 10, 10, 14, 0, 0) // 上海 22:00
  writeFileSync(join(dir, 'diary.json'), JSON.stringify([{ ok: true, time: prevAt, text: '昨晚写的' }]))
  const qzone = createQzone({
    getConfig: () => normalize({ enabled: true, dryRun: false, diary: { enabled: true, timesPerDay: 1, dayStart: '04:00', windowStart: '00:00', windowEnd: '23:59', minGapMinutes: 0 } }),
    onebot: { call: async () => ({}) },
    log: { info() {}, warn() {}, debug() {} },
    timezone: () => 'Asia/Shanghai',
  })
  assert.equal(qzone.automaticStatus(preBoundary, { checkBudget: false }).count, 1)
  assert.equal(qzone.automaticStatus(preBoundary, { checkBudget: false }).available, false)
})

test('1E.5: 统一 <voice> 大小写/属性解析与 TTS 剥离 CQ/at 标签/平台 ID/QQ 号（保留自然昵称与邮箱）', async () => {
  const parsed = parseReply('<VOICE lang="zh">早上好</VOICE>|||<voice >@</voice>|||<voice>[CQ:at,qq=123456]</voice>|||<voice>@123456</voice>')
  assert.deepEqual(parsed.items, [{ kind: 'voice', value: '早上好' }])
  assert.equal(cleanSpeechForTts('@'), '')
  assert.equal(cleanSpeechForTts('<at:123> @小明 吃饭啦'), '小明 吃饭啦')
  assert.equal(cleanSpeechForTts('邮箱 a@b.com'), '邮箱 a@b.com')
  assert.equal(cleanSpeechForTts('[CQ:at,qq=123456] [CQ:face,id=12] [CQ:image,file=a.jpg] 早安'), '早安')
  assert.equal(cleanSpeechForTts('<at qq="123456"/> <at user_id="ou_123"/> <at qq="999">大明</at> 快来看'), '快来看')
  assert.equal(cleanSpeechForTts('<AT user_id="u_1">@小明</AT> <attack>准备</attack>'), '<attack>准备</attack>')
  assert.equal(cleanSpeechForTts('@123456 ＠987654321 出来一下'), '出来一下')
  assert.equal(cleanSpeechForTts('@all ＠all @ou_a1-b @on_2 @oc_3 @wxid_abc @user_99 收到请回复'), '收到请回复')
  assert.equal(cleanSpeechForTts('@allen 也在'), 'allen 也在')
  assert.equal(cleanSpeechForTts('@大明(123456) 早上好'), '大明 早上好')
  assert.equal(cleanSpeechForTts('＠大明（123456） ＠小红 (ou_abc-123) 早上好'), '大明 小红 早上好')
  assert.equal(cleanSpeechForTts('@大明 ＠小明 早上好，发到 a@b.com 或 alice@12345.com / alice@all.com'), '大明 小明 早上好，发到 a@b.com 或 alice@12345.com / alice@all.com')
  assert.deepEqual(splitSpeakable('@'), { spoken: '', extras: '' })
  assert.deepEqual(splitSpeakable('[CQ:at,qq=123456] @123456'), { spoken: '', extras: '' })
  await assert.rejects(() => textToSpeech('@   '), /没有要念的文字/)
  await assert.rejects(() => textToSpeech('[CQ:at,qq=123456] <at qq="123"/> @all'), /没有要念的文字/)
})

test('1E.6: Gitee 推送凭据助手链环境变量（防 macOS 401 且不写入系统凭据库）', () => {
  const env = gitEnv('TOKEN_XYZ')
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(env.GIT_CONFIG_COUNT, '3')
  assert.equal(env.GIT_CONFIG_KEY_0, 'credential.helper')
  assert.equal(env.GIT_CONFIG_VALUE_0, '')
  assert.equal(env.GIT_CONFIG_VALUE_1, 'AUTHORIZATION: basic ' + Buffer.from('oauth2:TOKEN_XYZ').toString('base64'))
  assert.equal(env.GIT_CONFIG_KEY_2, 'credential.helper')
  assert.match(String(env.GIT_CONFIG_VALUE_2), /KITH_GIT_TOKEN/)
  assert.equal(env.KITH_GIT_TOKEN, 'TOKEN_XYZ')
})

test('1E.7: GitHub 镜像加速回退直连与 link 软链接安装保护不覆盖', async (t) => {
  const candidates = await mirrorCandidates('https://github.com/Geng-zy/kith-mac/releases/download/v1.7.50/a.tgz', { mode: 'gh-proxy' })
  assert.deepEqual(candidates, [
    'https://gh-proxy.com/https://github.com/Geng-zy/kith-mac/releases/download/v1.7.50/a.tgz',
    'https://ghfast.top/https://github.com/Geng-zy/kith-mac/releases/download/v1.7.50/a.tgz',
    'https://github.com/Geng-zy/kith-mac/releases/download/v1.7.50/a.tgz',
  ])

  const tried = []
  const { response, url, viaMirror } = await fetchWithMirrorFallback(
    'https://raw.githubusercontent.com/Geng-zy/kith-mac-mods/main/registry/index.json',
    { mirror: { mode: 'ghfast' } },
    async (u) => {
      tried.push(u)
      if (u.startsWith('https://ghfast.top/')) return new Response('bad gateway', { status: 502 })
      return new Response('{"schema":1}', { status: 200 })
    },
  )
  assert.equal(tried.length, 2)
  assert.equal(viaMirror, true)
  assert.match(url, /^(?:https:\/\/gh-proxy\.com\/)?https:\/\/raw\.githubusercontent\.com\//)
  assert.equal((await response.json()).schema, 1)

  const dir = mkdtempSync(join(tmpdir(), 'kith-p2c1-link-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const realTarget = join(dir, 'repo-src')
  const linkedRoot = join(dir, 'kith-linked')
  mkdirSync(realTarget, { recursive: true })
  writeFileSync(join(realTarget, 'package.json'), JSON.stringify({ name: 'dsh-kith', version: '1.7.50' }))
  symlinkSync(realTarget, linkedRoot)
  assert.equal(detectInstallKind(linkedRoot), 'link')

  const checkRes = await checkPluginUpdate({
    root: linkedRoot,
    currentVersion: '1.7.50',
    mirror: { mode: 'gh-proxy' },
    fetchImpl: async () => new Response(JSON.stringify({
      tag_name: 'v1.8.0',
      assets: [{ name: 'dsh-kith-1.8.0.tgz', browser_download_url: 'https://github.com/Geng-zy/kith-mac/releases/download/v1.8.0/pkg.tgz' }],
    }), { status: 200 }),
  })
  assert.equal(checkRes.hasUpdate, true)
  assert.equal(checkRes.installKind, 'link')
  assert.match(checkRes.downloadCandidates[0], /^https:\/\/gh-proxy\.com\//)

  const applyRes = await applyPluginUpdate({ root: linkedRoot, currentVersion: '1.7.50' })
  assert.equal(applyRes.ok, false)
  assert.equal(applyRes.preservedLink, true)
  assert.equal(readFileSync(join(realTarget, 'package.json'), 'utf8').includes('1.7.50'), true)
})
