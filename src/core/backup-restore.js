// @ts-check
// 恢复暂存与重启前原子替换：解包校验至 .restore/、启动期替换数据与会话、回滚留底及延期会话迁移。

import { randomUUID } from 'node:crypto'
import { open, mkdir } from 'node:fs/promises'
import { constants, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { dataDir } from './store.js'
import {
  checkPath, dataBoundary, fileId, listFiles, openCheckedOutput, removeChecked,
  runRestoreMoves, sameRenamedFile, unsafePath, verifyFile,
} from './backup-fs.js'
import { publishStage, recoverPublish, restoreBusy, withRestoreStage } from './backup-publish.js'
import { MAX_ZIP, readEntry } from './backup-zip.js'
import {
  BACKUP_NAME_RE, MEMORY_FILES, MIND_DB, MIND_DIR,
  backupsDir, ensureSessionHomeBoundary, parseConfigObject,
  pendingFile, pruneLocalBackups, prunePreRestore, readBackupEnvelope, resolveWorkspaceTarget,
  sessionDirName, sessionMarker, sessionStage, stageDir,
} from './backup-policy.js'

/**
 * @param {string} path
 * @param {{ data: ReturnType<typeof dataBoundary>, rel: string, key: string | null }} [received]
 */
async function stageBackup(path, received) {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (received ? (constants.O_NOFOLLOW ?? 0) : 0)
  const fh = await open(path, flags)
  /** @type {ReturnType<typeof dataBoundary> | undefined} */
  let data
  /** @type {string | undefined} */
  let job
  let keepJob = false
  try {
    const opened = await fh.stat({ bigint: true })
    if (!opened.isFile() || opened.size > BigInt(MAX_ZIP)) throw new Error('不是有效的备份文件')
    if (received) {
      const checked = verifyFile(received.data, received)
      if (!checked.info || fileId(checked.info) !== fileId(opened)) throw unsafePath(received.rel)
    }
    const { entries, head, manifest } = await readBackupEnvelope(fh, Number(opened.size), '这个备份的格式认不出来，先更新插件')
    const { createdAt, version, dataDir: oldData, home, workspaceDir, platform, market = [], sessions = 0 } = manifest
    if ([oldData, home, workspaceDir].some((value) => value !== undefined && typeof value !== 'string')
        || !Array.isArray(market) || market.some((id) => typeof id !== 'string')) throw new Error('备份清单格式无效')

    await mkdir(dataDir(), { recursive: true })
    data = dataBoundary(dataDir())
    recoverPublish(data)
    job = '.restore-stage-' + randomUUID() + '.tmp'
    mkdirSync(checkPath(data, job, { directory: true }).path, { mode: 0o700 })
    const stageId = randomUUID()
    mkdirSync(checkPath(data, job + '/data', { directory: true, create: true }).path, { recursive: true })
    mkdirSync(checkPath(data, job + '/sessions', { directory: true, create: true }).path, { recursive: true })
    writeFileSync(checkPath(data, job + '/data/.restore-stage-id').path, stageId, { mode: 0o600 })
    writeFileSync(checkPath(data, job + '/sessions/.restore-stage-id').path, stageId, { mode: 0o600 })
    writeFileSync(checkPath(data, job + '/stage-id').path, stageId, { mode: 0o600 })
    let files = 0
    for (const entry of entries) {
      if (entry === head || entry.name === '.restore-sessions-pending.json' || entry.name === 'data/.restore-sessions-pending.json') continue
      const session = entry.name.startsWith('dsh-sessions/')
      const rel = job + '/' + (session ? 'sessions/' : 'data/') + entry.name.slice(session ? 13 : 5)
      checkPath(data, rel.slice(0, rel.lastIndexOf('/')), { directory: true, create: true })
      const { file, key } = await openCheckedOutput(data, rel)
      try { await readEntry(fh, entry, file) } finally { await file.close() }
      verifyFile(data, { rel, key })
      files++
    }
    const current = await fh.stat({ bigint: true })
    if (opened.size !== current.size || opened.mtimeNs !== current.mtimeNs || opened.ctimeNs !== current.ctimeNs) {
      throw new Error('备份文件在读取期间已变化')
    }
    const pending = job + '/pending.json'
    const { file, key } = await openCheckedOutput(data, pending)
    try {
      await file.writeFile(JSON.stringify({ at: Date.now(), files, createdAt, version, dataDir: oldData, home, workspaceDir, platform, market, sessions, stageId }, null, 2))
    } finally { await file.close() }
    verifyFile(data, { rel: pending, key })
    publishStage(data, job)
    return { ok: true, files, createdAt, version, platform, market, sessions, skipped: manifest.skipped || [] }
  } catch (error) {
    keepJob = error instanceof Error && 'code' in error && error.code === 'RESTORE_ROLLBACK_FAILED'
    throw error
  } finally {
    if (data && job && !keepJob) removeChecked(data, job, true)
    await fh.close()
  }
}

/**
 * 校验备份并暂存，下次启动才换上去。
 * @param {string} path
 */
export function stageRestore(path) {
  return withRestoreStage(() => stageBackup(path))
}

/**
 * @param {ReturnType<typeof dataBoundary>} data
 * @param {{ rel: string, key: string | null }} file
 * @param {{ dataDir?: string }} info
 * @param {string} root
 * @param {string | null | undefined} workspaceDir
 */
function finalConfig(data, file, info, root, workspaceDir) {
  const original = readFileSync(verifyFile(data, file).path, 'utf8').replace(/^\uFEFF/, '')
  const esc = (/** @type {string} */ s) => JSON.stringify(s).slice(1, -1)
  const adjusted = info.dataDir && info.dataDir !== root ? original.replaceAll(esc(info.dataDir), esc(root)) : original
  const parsed = parseConfigObject(adjusted)
  // Restoring an archive must not restore an earlier owner's authorization revision.
  const revoked = Object.hasOwn(parsed, 'ownerAuthorization')
  if (revoked) delete parsed.ownerAuthorization
  if (workspaceDir) return JSON.stringify({ ...parsed, workspaceDir }, null, 2)
  if (revoked) return JSON.stringify(parsed, null, 2)
  return adjusted === original ? null : adjusted
}

/**
 * @param {ReturnType<typeof dataBoundary>} data
 * @param {string} rel
 * @param {string} content
 */
function preparedFile(data, rel, content) {
  writeFileSync(checkPath(data, rel).path, content, { flag: 'wx', mode: 0o600 })
  return { rel, key: checkPath(data, rel).key }
}

/** 只处理上次因目标外盘离线而留下的会话暂存；不重放普通配置。 @returns {number} */
function resumePendingSessions() {
  const root = dataDir()
  if (!existsSync(root)) return 0
  const data = dataBoundary(root)
  const markerRel = '.restore-sessions-pending.json'
  const marker = checkPath(data, markerRel)
  if (!marker.info) return 0
  /** @type {{ workspaceDir?: string, home?: string, stageId?: string } | null} */
  let info = null
  try { info = JSON.parse(readFileSync(marker.path, 'utf8')) } catch { return 0 }
  if (!info?.workspaceDir) return 0
  const target = resolveWorkspaceTarget(info.workspaceDir, info.home)
  if (!existsSync(parse(target).root)) return 0
  const home = ensureSessionHomeBoundary(target)
  if (!home) return 0
  const directory = 'sessions/' + sessionDirName(target)
  const files = listFiles(data, '.restore-sessions').filter((file) => !file.rel.endsWith('/.restore-stage-id'))
  const sessionIdPath = checkPath(data, '.restore-sessions/.restore-stage-id')
  if (sessionIdPath.info && !info.stageId) throw new Error('旧版延期标记与新版会话暂存混用；请先取消或重新导入原 ZIP')
  if (info.stageId && sessionIdPath.info && readFileSync(sessionIdPath.path, 'utf8') !== info.stageId) throw new Error('延期会话暂存与任务标记不一致；请重新导入原 ZIP')
  if (!files.length) { removeChecked(data, markerRel); removeChecked(data, '.restore-sessions', true); return 0 }
  mkdirSync(target, { recursive: true })
  runRestoreMoves((/** @type {Function} */ move) => {
    for (const file of files) {
      const rel = directory + '/' + file.rel.slice('.restore-sessions/'.length)
      checkPath(home, rel)
      if (!checkPath(home, rel).info) move(data, file, home, rel)
    }
  })
  removeChecked(data, '.restore-sessions', true)
  removeChecked(data, markerRel)
  return files.length
}

/**
 * 会话按归档工作区放回 DSH 的 sessions 目录，已有的同名会话保留。
 * @param {ReturnType<typeof dataBoundary>} data
 * @param {{ workspaceDir?: string, home?: string }} info
 */
function planSessionRestore(data, info) {
  if (!info.workspaceDir || !checkPath(data, '.restore-sessions', { directory: true }).info) return null
  const target = resolveWorkspaceTarget(info.workspaceDir, info.home)
  if (!existsSync(parse(target).root)) return { target: null }
  // 缺失的工作区只允许在用户主目录下创建，不能凭备份清单在任意路径 mkdir。
  const home = ensureSessionHomeBoundary(target)
  if (!home) return { target: null }
  const directory = 'sessions/' + sessionDirName(target)
  const files = listFiles(data, '.restore-sessions').filter((file) => !file.rel.endsWith('/.restore-stage-id')).map((file) => {
    const rel = directory + '/' + file.rel.slice('.restore-sessions/'.length)
    checkPath(home, rel)
    return { file, rel }
  })
  return { target, home, files }
}

/**
 * 启动时、读配置之前应用暂存备份。
 * @param {number} [now]
 * @returns {number}
 */
export function applyPendingRestore(now = Date.now()) {
  if (existsSync(dataDir())) recoverPublish(dataBoundary(dataDir()))
  const resumed = resumePendingSessions()
  if (resumed || checkPath(dataBoundary(dataDir()), '.restore-sessions-pending.json').info) return resumed
  if (restoreBusy()) throw new Error('另一个备份正在暂存')
  const root = dataDir()
  if (!existsSync(root)) return 0
  const data = dataBoundary(root)
  const pendingRel = '.restore-pending.json'
  const pending = checkPath(data, pendingRel)
  if (!pending.info) return 0
  const info = JSON.parse(readFileSync(pending.path, 'utf8'))
  const checkStage = (/** @type {string} */ rel) => {
    const p = checkPath(data, rel)
    if (!p.info || !info.stageId) return
    if (readFileSync(p.path, 'utf8') !== info.stageId) throw new Error('恢复暂存来自不同备份任务，已拒绝混用；请重新导入原 ZIP')
  }
  checkStage('.restore/.restore-stage-id')
  checkStage('.restore-sessions/.restore-stage-id')
  const keep = 'backups/pre-restore-' + now
  const files = listFiles(data, '.restore').filter((file) => !file.rel.endsWith('/.restore-stage-id')).map((file) => ({ file, rel: file.rel.slice('.restore/'.length) }))
  const config = files.find(({ rel }) => rel === 'config.json')
  if (!config) throw unsafePath('config.json')
  const restoreMemory = files.some(({ rel }) => rel === 'memory.sqlite' || rel === 'memories.json')
  const restoreMind = files.some(({ rel }) => rel === MIND_DIR + '/mind.sqlite')
  const targets = new Set(files.map(({ rel }) => rel))
  if (restoreMemory) for (const rel of MEMORY_FILES) targets.add(rel)
  if (restoreMind) for (const rel of MIND_DB) targets.add(rel)
  const modulesRel = '.restore-modules.json'
  if (info.market?.length) targets.add(modulesRel)

  // 全批预检后才挪动文件，拒绝目标和留底路径中的链接及非预期文件类型。
  /** @type {Map<string, { rel: string, key: string | null }>} */
  const originals = new Map()
  for (const rel of targets) {
    const current = checkPath(data, rel)
    if (checkPath(data, keep + '/' + rel).info) throw unsafePath(rel)
    if (current.info) originals.set(rel, { rel, key: current.key })
  }
  const sessions = planSessionRestore(data, info)
  const stagedDir = checkPath(data, '.restore-sessions', { directory: true })
  const stagedSessions = stagedDir.info ? listFiles(data, '.restore-sessions').filter((file) => !file.rel.endsWith('/.restore-stage-id')) : []
  const sessionMissing = Boolean(sessions && !sessions.target && stagedSessions.length)
  const configText = finalConfig(data, config.file, info, root, sessions?.target)
  const job = '.restore-apply-' + randomUUID() + '.tmp'
  mkdirSync(checkPath(data, job, { directory: true }).path, { mode: 0o700 })
  let keepJob = false
  try {
    if (configText !== null) config.file = preparedFile(data, job + '/config.json', configText)
    const modules = info.market?.length ? preparedFile(data, job + '/modules.json', JSON.stringify(info.market)) : null
    runRestoreMoves((/** @type {Function} */ move) => {
      const saveOriginal = (/** @type {string} */ rel) => {
        const current = originals.get(rel)
        if (current) move(data, current, data, keep + '/' + rel)
      }
      if (restoreMemory) for (const rel of MEMORY_FILES) saveOriginal(rel)
      // 心智库整个换：旧的库连同 WAL 一起挪开留底
      if (restoreMind) for (const rel of MIND_DB) saveOriginal(rel)
      for (const { file, rel } of files) {
        if ((!restoreMemory || !MEMORY_FILES.includes(rel)) && (!restoreMind || !MIND_DB.includes(rel))) saveOriginal(rel)
        move(data, file, data, rel)
      }
      if (sessions?.target && sessions.home && sessions.files) {
        mkdirSync(sessions.target, { recursive: true })
        for (const { file, rel } of sessions.files) {
          if (!checkPath(sessions.home, rel).info) move(data, file, sessions.home, rel)
        }
      }
      if (modules) {
        saveOriginal(modulesRel)
        move(data, modules, data, modulesRel)
      }
      if (!sessionMissing) move(data, { rel: pendingRel, key: pending.key }, data, job + '/committed.json')
    })
    // 普通数据已经提交；目标工作区缺失时只保留会话暂存和独立标记，下次启动不再重放配置。
    if (sessionMissing) {
      const marker = checkPath(data, '.restore-sessions-pending.json')
      writeFileSync(marker.path, JSON.stringify({ workspaceDir: info.workspaceDir, home: info.home, stageId: info.stageId || '', at: now }), { mode: 0o600 })
      removeChecked(data, pendingRel)
    }
    if (sessions?.target || !stagedSessions.length) removeChecked(data, '.restore-sessions', true)
    removeChecked(data, '.restore', true) // 普通数据已提交；会话有独立暂存和标记
    removeChecked(data, '.restore-stage-id')
    prunePreRestore()
    return files.length
  } catch (error) {
    keepJob = error instanceof Error && 'code' in error && error.code === 'RESTORE_ROLLBACK_FAILED'
    throw error
  } finally {
    if (!keepJob) removeChecked(data, job, true)
  }
}

export function cancelRestore() {
  try { if (existsSync(dataDir())) recoverPublish(dataBoundary(dataDir())) } catch {}
  if (restoreBusy()) throw new Error('另一个备份正在暂存')
  rmSync(stageDir(), { recursive: true, force: true })
  rmSync(sessionStage(), { recursive: true, force: true })
  rmSync(pendingFile(), { force: true })
  rmSync(sessionMarker(), { force: true })
  // 暂存时 publishStage 会把阶段号放到数据目录根部；取消恢复就一起清掉，别留一个孤儿标记
  try { rmSync(join(dataDir(), '.restore-stage-id'), { force: true }) } catch {}
  try { rmSync(join(backupsDir(), 'incoming.zip'), { force: true }) } catch {}
}

/** 面板「继续恢复」：外盘已挂回时只迁入剩余会话。 */
export function retryPendingSessions() {
  if (restoreBusy()) throw new Error('另一个备份正在暂存')
  return resumePendingSessions()
}

/** 面板「取消等待」：只清延期会话，不动已提交的普通数据。 */
export function cancelPendingSessions() {
  if (restoreBusy()) throw new Error('另一个备份正在暂存')
  rmSync(sessionMarker(), { force: true })
  rmSync(sessionStage(), { recursive: true, force: true })
}

/**
 * 上传和远端下载共用受保护的落盘及暂存流程。
 * @param {Buffer} buf
 * @param {string} [name]
 */
export function stageReceivedBackup(buf, name = 'incoming.zip') {
  return withRestoreStage(async () => {
    if (!Buffer.isBuffer(buf) || !buf.length || buf.length > MAX_ZIP) throw new Error('备份文件大小无效')
    if (name !== 'incoming.zip' && !BACKUP_NAME_RE.test(name)) {
      throw new Error('备份文件名不对')
    }
    await mkdir(dataDir(), { recursive: true })
    const data = dataBoundary(dataDir())
    checkPath(data, 'backups', { directory: true, create: true })
    const rel = 'backups/' + name
    const target = checkPath(data, rel)
    const temporary = 'backups/.receive-' + randomUUID() + '.tmp'
    const { file, key } = await openCheckedOutput(data, temporary)
    try {
      try {
        await file.writeFile(buf)
        await file.sync()
      } finally { await file.close() }
      const source = verifyFile(data, { rel: temporary, key })
      if (!source.info) throw unsafePath(temporary)
      if (checkPath(data, rel).key !== target.key) throw unsafePath(rel)
      // 同名不同内容不覆盖已有备份：先把新包留在私有临时文件里，确认没有占用再提交。
      if (target.info) {
        if (name !== 'incoming.zip') {
          // WebDAV 取消后重试：字节完全一致时复用已存在的归档，不再覆盖。
          let same = false
          try { same = readFileSync(target.path).equals(buf) } catch {}
          if (!same) throw new Error('已经有同名备份，不会覆盖：' + name)
          const existing = verifyFile(data, { rel, key: target.key })
          const staged = await stageBackup(existing.path, { data, rel, key: existing.key })
          pruneLocalBackups()
          return staged
        }
        removeChecked(data, rel) // incoming.zip 是本次上传缓存，允许用新包替换；用户命名的备份不覆盖
      }
      renameSync(source.path, target.path)
      const published = checkPath(data, rel)
      if (!published.info || !sameRenamedFile(source.info, published.info)) throw unsafePath(rel)
      try {
        const staged = await stageBackup(published.path, { data, rel, key: published.key })
        pruneLocalBackups()
        return staged
      } catch (error) {
        // 校验失败的上传包不要留在 backups/ 里反复被列表/清理看到。
        try { if (checkPath(data, rel).key === published.key) removeChecked(data, rel) } catch {}
        throw error
      }
    } finally {
      try {
        if (checkPath(data, temporary).key === key) removeChecked(data, temporary)
      } catch { /* 身份变化时保留供核对。 */ }
    }
  })
}
