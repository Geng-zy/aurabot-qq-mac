// @ts-check
// Aurabot · 宿主半边（DSH 插件组合根）
//
// 让 DSH 里的 AI 以独立 QQ 号「大肥鱼」住在 QQ 里：
//   SnowLuma（OneBot v11）⇄ 本插件 ⇄ DSH 会话（Aurabot 自带的 preset + 人格）
// ⚠ 安全默认：总开关关、试运行开。不手动打开，一句都不会真的发到 QQ。

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { loadConfig, mergeFromPanel, ownerAuthorizationRevision, publicConfig, saveConfig } from './core/config.js'
import { createLogger } from './core/logger.js'
import { LEGACY_PLATFORM, parsePerson, shortRef } from './channels/index.js'
import { QQ_FEATURES } from './channels/qq/features/index.js'
import { createHub, workspaceDirOf } from './chat/hub.js'
import { moveWorkspace, realWorkspace } from './core/workspace-move.js'
import { createLocal, localAudioFile, localImageBuffer } from './local/local.js'
import { createGroupRoles } from './chat/group-roles.js'
import { askModel, clearReasoningCache, clearVisionCache, defaultModel } from './core/llm.js'
import { mimeOf } from './core/image-info.js'
import { createMediaAccess } from './core/media.js'
import { listModels as listProviderModels } from './core/models-list.js'
import { dataDir, ensureDir } from './core/store.js'
import { createTasks } from './core/tasks.js'
import { initUsage, usageReport } from './core/usage.js'
import { changelogSection } from './core/changelog.js'
import { isPeak, nextChange } from './core/offpeak.js'
import { commandList, createMutes, parseCommand, runCommand } from './chat/commands.js'
import { currentPersonaText, deletePersona, listPersonas, readPersona, savePersona, seedPersonas } from './persona/personas.js'
import { API_VERSION, createModules } from './core/modules.js'
import * as backupApi from './core/backup.js'
import { downloadWebdavBackup, listWebdavBackups, pushBackup } from './core/backup-push.js'
import { createBridge } from './core/bridge.js'
import { setSsrpMode } from './core/net.js'
import { BUILTINS } from './modules/index.js'
import { createKnowledge } from './features/knowledge.js'
import { createMind } from './host/mind.js'
import { installPromptVariables } from './host/prompt-vars.js'
import { applyPanelSave } from './host/panel-save.js'
import { createOverview } from './host/overview.js'
import { createAvatarStore } from './host/avatar.js'
import { createBackupScheduler } from './host/backup-schedule.js'
import { applyConfigTransitions, registerConfigSecrets, restorePendingOnBoot } from './host/config-reactions.js'
import { createHostChannels, createHubHooks, createMediaProxies } from './host/channel-wiring.js'
import { createWebMount } from './host/web-routes.js'
import { createSafetyAndLifecycle } from './host/safety-lifecycle.js'

export const name = 'aurabot'
// Cordis 的 ctx 对未声明的服务属性会直接抛 cannot get property … without inject（rc.3 实测）。
// 仅声明 desktop / web / headless 三套 profile 都提供的核心基础服务；
// webServer 与 workspaceRegistry 仅存在于 desktop / web，通过 ctx.inject / ctx.get 按需挂载，避免阻塞 headless。
export const inject = ['agents', 'sessions', 'timer', 'attachments', 'systemPrompt', 'llm', 'tools']

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const VERSION = (() => { try { return String(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version || '?') } catch { return '?' } })()
const PREFIX = '/aurabot/api'

/** @typedef {Record<string, unknown>} DynamicRecord */
/** @typedef {{ info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, error: (...a: unknown[]) => void, debug: (...a: unknown[]) => void }} CoreLogger */
/** @typedef {{ boot: () => Promise<unknown>, sync: () => Promise<unknown>, emit: (ev: string, ...args: unknown[]) => void, claim: (e: string, ...a: unknown[]) => unknown, filter: (e: string, v: unknown, ...a: unknown[]) => unknown, filterSync: (e: string, v: unknown, ...a: unknown[]) => unknown, buildTools: (w: unknown) => unknown[], contextFor: (a: unknown) => string, commands: () => unknown[], handle: (p: string, q: unknown, s: unknown) => unknown, dispose: () => void, use: (id: string) => Record<string, (...a: unknown[]) => unknown> | null, generation?: () => number, capabilitiesOf?: (id: string) => string[] }} ModsInstance */

/**
 * Cordis 插件入口：装配配置、渠道、心智核心、聊天中枢、内置/社区模块及按需面板接口。
 * @param {DynamicRecord} ctx
 */
export function apply(ctx) {
  const loggerFactory = /** @type {(opts: Record<string, unknown>) => { child: (name: string) => Record<string, unknown> }} */ (/** @type {unknown} */ (createLogger))
  const logger = loggerFactory({ dsh: ctx })
  const log = /** @type {CoreLogger} */ (logger.child('core'))

  restorePendingOnBoot(backupApi, log)

  let cfg = /** @type {DynamicRecord} */ (loadConfig())
  if (cfg.ownerQQ && !ownerAuthorizationRevision(cfg)) {
    try { cfg = /** @type {DynamicRecord} */ (saveConfig(cfg, cfg)) } catch { log.warn('初始化管理员授权记录失败，本次启动使用会话授权') }
  }

  let mind = /** @type {DynamicRecord | null} */ (null)
  let hub = /** @type {DynamicRecord | null} */ (null)
  let mods = /** @type {ModsInstance | null} */ (null)
  let bridge = /** @type {{ refresh: () => void, deniedTools: () => string[], dispose: () => void } | null} */ (null)
  let backupJob = /** @type {object | null} */ (null)
  let backupScheduler = /** @type {ReturnType<typeof createBackupScheduler> | null} */ (null)
  let safety = /** @type {ReturnType<typeof createSafetyAndLifecycle> | null} */ (null)
  let overview = /** @type {(() => Promise<DynamicRecord>) | null} */ (null)

  const getConfig = () => cfg
  setSsrpMode(() => {
    const sec = /** @type {{ ssrfMode?: string } | undefined} */ (getConfig().security)
    return sec?.ssrfMode === 'loose' ? 'loose' : 'strict'
  })
  registerConfigSecrets(cfg)

  const setConfig = (/** @type {DynamicRecord} */ next) => {
    const before = cfg
    cfg = /** @type {DynamicRecord} */ (saveConfig(next, before))
    registerConfigSecrets(cfg)
    applyConfigTransitions({
      before, cfg, channels: /** @type {{ get: (id: string) => unknown }} */ (channelRuntime.channels),
      qq: channelRuntime.qq, getBridge: () => bridge,
      getMind: () => /** @type {ReturnType<Parameters<typeof applyConfigTransitions>[0]['getMind']>} */ (mind),
      getMods: () => mods, scheduleBackup: () => backupScheduler?.schedule(), log,
    })
    return cfg
  }

  seedPersonas()
  const usageCfg = /** @type {{ pricing?: object } | undefined} */ (cfg.usage)
  const costCfg = /** @type {{ offPeakHolidays?: string[] } | undefined} */ (cfg.cost)
  initUsage(usageCfg?.pricing, costCfg?.offPeakHolidays)

  const { ownerCall } = installPromptVariables(ctx, { getConfig, getMind: () => mind, getMods: () => mods })
  const tasksFactory = /** @type {(o: Record<string, unknown>) => { tools: (w: { chat?: unknown }, fn: () => unknown[]) => unknown[], dispose: () => void }} */ (/** @type {unknown} */ (createTasks))
  const tasks = tasksFactory({ log: logger.child('后台任务') })
  const mutes = createMutes()
  const channelRuntime = createHostChannels({
    ctx, getConfig, logger, log, getHub: () => hub, getMods: () => mods,
    getDangerGuard: () => safety?.dangerGuard ?? null, getApprovalRelay: () => safety?.approvalRelay ?? null,
  })
  const { channels, qq, onebot, outbox, listModels, availableModels } = channelRuntime
  /** @param {string} chatId @param {string} text @param {string} [note] @param {DynamicRecord} [opts] */
  const backgroundText = (chatId, text, note = '通知', opts = {}) => Promise.resolve(
    typeof hub?.sendBackground === 'function'
      ? /** @type {(c: string, segs: unknown[], n: string, o: DynamicRecord) => unknown} */ (hub.sendBackground)(chatId, [{ type: 'text', data: { text } }], note, opts)
      : /** @type {(c: string, t: string, a: unknown, b: unknown, d: unknown, o: DynamicRecord) => unknown} */ (hub?.sendText)?.(chatId, text, undefined, undefined, undefined, opts),
  )

  const use = (/** @type {string} */ id) => mods?.use(id) || null
  const trashDir = process.env.AURABOT_TRASH_DIR || join(homedir(), '.Trash')
  const groupRoles = createGroupRoles({ onebot, getConfig, log: logger.child('chat') })
  const local = createLocal({ getConfig, log: logger })
  const { stickers, tts } = createMediaProxies(use)

  mind = /** @type {DynamicRecord | null} */ (createMind({
    dataDir, getConfig, log: logger.child('mind'), trashDir, askModel, ctx,
    getHub: () => hub, ownerCall, backgroundText, readPersona, savePersona, legacyPlatform: LEGACY_PLATFORM, use,
  }))

  const taskRequesters = (/** @type {{ chat?: { kind?: string, userId?: unknown }, sessionId: string }} */ { chat, sessionId }) => {
    const turnSenders = /** @type {((sid: string) => unknown[]) | undefined} */ (hub?.turnSenders)
    const senders = turnSenders?.(sessionId) || []
    return senders.length ? senders : chat?.kind === 'private' && chat.userId ? [String(chat.userId)] : []
  }

  hub = createHub({
    mind, trashDir, localApi: local, dsh: ctx, getConfig, log: logger.child('chat'), channels, onebot, stickers, tts,
    buildTools: (/** @type {{ chat?: { kind?: string, userId?: unknown }, sessionId: string }} */ where) => [
      ...(mods?.buildTools(where) || []),
      ...tasks.tools({ ...where, chat: where.chat }, () => taskRequesters(where)),
      ...(mind ? /** @type {{ tools: (ctx: unknown) => unknown[] }} */ (mind).tools({ ...where, ownerTurn: () => Boolean(/** @type {((sid: string) => boolean) | undefined} */ (hub?.turnSendersAllOwner)?.(where.sessionId)) }) : []),
    ],
    capabilitiesOf: (/** @type {string} */ id) => (typeof mods?.capabilitiesOf === 'function' ? mods.capabilitiesOf(id) : []),
    contextProviders: [
      (/** @type {unknown} */ args) => /** @type {{ contextFor?: (a: unknown) => string } | null} */ (mind)?.contextFor?.(args) || '',
      (/** @type {{ chat: unknown, sessionId: unknown, publicOnly?: boolean }} */ { chat, sessionId, publicOnly }) => (publicOnly ? '' : mods?.contextFor({ chat, sessionId, publicOnly }) || ''),
    ],
    onActivity: (/** @type {unknown} */ a) => mods?.emit('activity', a),
    memoryScore: (/** @type {string} */ text) => /** @type {{ mind?: { memory?: { topicScore?: (t: string) => number } } } | null} */ (mind)?.mind?.memory?.topicScore?.(text) ?? 0,
    onCommand: async (/** @type {{ text: string }} */ msg, /** @type {(n: string) => boolean} */ markSensitive) => {
      const extraCommands = mods?.commands() || []
      const cmd = parseCommand(msg.text, extraCommands)
      if (!cmd) return null
      if (cmd.ext) return cmd.ext.sensitive === true && !markSensitive(cmd.name) ? '' : String((await cmd.ext.run(cmd.arg, msg)) ?? '')
      return runCommand(cmd, msg, { getConfig, setConfig, mutes, hub, mind, qzone: use('diary'), song: use('song'), listModels, defaultModel: () => defaultModel(ctx, { model: {} }), extraCommands })
    },
    isMuted: (/** @type {string} */ chatId) => mutes.muted(chatId),
    moodEffects: () => /** @type {{ effects?: () => unknown } | null} */ (mind)?.effects?.() ?? null,
    availableModels,
    toolsGeneration: () => (mods ? mods.generation?.() || 0 : 0),
    hooks: createHubHooks({ getMods: () => mods, getBridge: () => bridge }),
  })

  const knowledge = createKnowledge()
  const webMount = createWebMount({
    ctx, prefix: PREFIX, getConfig, log, getMods: () => /** @type {{ handle: (p: string, q: unknown, s: unknown) => unknown }} */ (mods),
    getRouteDeps: () => ({
      ...backupApi,
      getConfig, setConfig, getMind: () => mind, getBackupJob: () => backupJob, setBackupJob: (/** @type {object | null} */ next) => { backupJob = next },
      getPushJob: backupScheduler?.getPushJob, nextPushAt: backupScheduler?.nextAt, doPush: backupScheduler?.doPush, cancelPush: backupScheduler?.cancelPush,
      hub, ctx, onebot, qq, channels, mods, bridge, local, knowledge, log, logger,
      overview, usageReport, applyPanelSave, mergeFromPanel, clearReasoningCache, clearVisionCache,
      startWatchdog: safety?.startWatchdog, commandList, root: ROOT, version: VERSION, changelogSection, moveWorkspace, workspaceDirOf,
      backgroundText, listProviderModels, listModels, askModel, shortRef, parsePerson, legacyPlatform: LEGACY_PLATFORM,
      readPersona, savePersona, listPersonas, deletePersona, dataDir, trashDir, mimeOf, ensureDir,
      avatarFile: avatar.file, avatarInfo: avatar.info,
      workspaceList: safety?.workspaceList, normalizeWorkspace: safety?.normalizeWorkspace, community: safety?.community, parseCommand, apiVersion: API_VERSION,
      localAudioFile, localImageBuffer, listWebdavBackups, downloadWebdavBackup,
    }),
  })

  /** @type {DynamicRecord} */
  const core = {
    hub, onebot, channels, platforms: channels, local, groupRoles, mutes, logger, bridge: null, tasks, taskRequesters,
    root: ROOT,
    ask: (/** @type {{ system: string, text: string }} */ opts) => askModel(ctx, { cfg: getConfig(), ...opts }),
    listModels, defaultModel: () => defaultModel(ctx, { model: {} }), http: webMount.http,
    media: createMediaAccess({ root: ROOT, use, config: getConfig }),
    herVoice: { tell: (/** @type {DynamicRecord} */ o) => safety?.herVoice.tell(o) },
    personas: { list: listPersonas, read: readPersona, current: () => currentPersonaText(/** @type {{ current?: unknown }} */ (cfg.persona).current) },
    getConfig, setConfig,
    mindFor: (/** @type {string} */ moduleId, /** @type {unknown} */ source) => (mind ? /** @type {{ moduleApi: (m: string, s: unknown) => unknown }} */ (mind).moduleApi(moduleId, source) : null),
  }
  const modulesFactory = /** @type {(o: DynamicRecord) => ModsInstance} */ (/** @type {unknown} */ (createModules))
  mods = modulesFactory({ ctx, core, getConfig, setConfig, logger, version: VERSION, builtins: [...BUILTINS, ...QQ_FEATURES] })
  try { qq?.setOutboxBarrier?.((chatId) => /** @type {(id: string) => Promise<unknown>} */ (hub?.whenTurnIdle)?.(chatId)) } catch (err) { log.debug('注入补发闸失败：', err instanceof Error ? err.message : String(err)) }
  bridge = createBridge({ ctx, getConfig, setConfig, hub, mods, log: logger.child('bridge'), version: VERSION, apiVersion: API_VERSION, overview: () => overview?.() })
  core.bridge = bridge
  core.modules = mods

  safety = createSafetyAndLifecycle({
    ctx, logger, log, getConfig, setConfig, hub, channels, tasks, mods, bridge, mind, ownerCall,
    backgroundText, getBackupScheduler: () => /** @type {{ dispose: () => void }} */ (backupScheduler), version: VERSION,
  })
  core.dangerGuard = safety.dangerGuard

  const avatar = createAvatarStore({ dataDir })
  overview = /** @type {() => Promise<DynamicRecord>} */ (createOverview({
    getConfig: () => cfg, version: VERSION, apiVersion: API_VERSION, homedir, publicConfig,
    qq, channels, outbox, hub, nextChange, isPeak, getMind: () => mind, stickers, use,
    avatarInfo: avatar.info, workspaceDirOf, realWorkspace, listPersonas, mods, bridge, ctx,
  }))
  backupScheduler = createBackupScheduler({
    getConfig, log, alive: () => !safety?.isUnloaded(), getBackupJob: () => backupJob,
    createBackup: backupApi.createBackup, pushBackup,
    captureMind: () => (mind ? () => /** @type {object} */ (/** @type {{ backupFiles: () => object }} */ (mind).backupFiles()) : null),
    workspaceDirOf: (/** @type {object} */ c) => workspaceDirOf(/** @type {DynamicRecord} */ (c)), version: VERSION,
  })

  webMount.mount()
  backupScheduler.schedule()
  log.info(`Aurabot v${VERSION} 已加载｜总开关 ${cfg.enabled ? '开' : '关'}｜试运行 ${cfg.dryRun ? '开' : '关'}｜工作区 ${workspaceDirOf(cfg)}`)

  return {
    hub, onebot, getConfig, setConfig, logger, modules: mods, bridge, ready: safety.booted,
    get stickers() { return use('stickers') },
    get qzone() { return use('diary') },
    get mind() { return mind },
  }
}
