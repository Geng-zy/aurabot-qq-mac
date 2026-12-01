// @ts-check
// 备份策略、文件名校验、本地保留与恢复状态查询（纯路径/清单策略，不执行打包与落盘替换）。

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dataDir, dshHome } from './store.js'
import { checkPath, dataBoundary, listFiles, safeName, unsafePath } from './backup-fs.js'
import { MANIFEST, readEntries, readEntry } from './backup-zip.js'

/**
 * 旧记忆模块的文件（已由心智核心接管，只剩迁移来源）。备份时当普通文件带上；
 * 恢复一份带着它们的备份时整套一起换，不让新旧两代混在一起。
 */
export const MEMORY_FILES = ['memory.sqlite', 'memory.sqlite-wal', 'memory.sqlite-shm', 'memories.json', 'memory-json-fallback.json']

/** 新格式带秒/毫秒和随机后缀，避免同一分钟覆盖；仍兼容旧的 YYYYMMDD-HHmm。 */
export const BACKUP_NAME_RE = /^aurabot-(?:backup|config)-\d{8}-\d{4,6}(?:-\d{1,3})?(?:-[a-z0-9]{6,})?\.zip$/u

/**
 * 心智核心的数据目录（相对数据目录）。目录里的文件不直接拷：库由 captureMind 给一份完整的，
 * 快照和 WAL 不带。恢复时库连同 WAL 一起换，不然旧 WAL 会接到新库上把它弄坏。
 */
export const MIND_DIR = 'mind'
export const MIND_DB = ['mind.sqlite', 'mind.sqlite-wal', 'mind.sqlite-shm'].map((n) => MIND_DIR + '/' + n)
export const inMind = (/** @type {string} */ rel) => rel === MIND_DIR || rel.startsWith(MIND_DIR + '/')

export const SCHEMA = 1
export const STORE_EXT = /\.(png|jpe?g|gif|webp|mp3|mp4|m4a|ogg|opus|webm|zip|7z|rar|pth|index|onnx|safetensors)$/i
export const KEEP_BACKUPS = 10
export const KEEP_PRE_RESTORE = 10

/**
 * 不进备份的东西。logs、缓存没有价值；edge-profile 是浏览器资料，登录态绑定这台电脑，
 * 带过去也用不了。模块库模块不打包，恢复后按名单重新下载。
 */
export const SKIP = [
  'backups', '.restore', '.restore-sessions', '.restore-pending.json', '.restore-sessions-pending.json',
  '.restore-stage-id', '.restore-publish.json', '.restore-modules.json',
  'logs', 'tmp', 'voice-cache', 'voice-rvc', 'archive-cache', '.aurabot-cache',
]

// 仅配置备份：媒体不进包，但保留体积很小的聊天流水和当前工作区 DSH 会话
// 旧版的截图库仍可能留在数据目录，继续排除在仅配置备份之外。
export const CONFIG_ONLY_SKIP = ['imagegen', 'stickers']

/** @param {string} rel */
export const skipped = (rel) => (
  SKIP.some((s) => rel === s || rel.startsWith(s + '/'))
  || rel.split('/').includes('node_modules')
  || rel.endsWith('.tmp')
  || rel === 'memory.sqlite-shm'
  || rel.startsWith('memory.sqlite.migrating')
  || rel.startsWith('.restore-stage-')
)

// 旧版生活推进的暂存可能仍在数据目录。只在导出时排除，历史归档仍可导入。
const LIFE_UUID = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
export const LEGACY_LIFE_TEMP = [
  new RegExp(`^modules-data/life-advance/state-v2\\.json(?:\\.before-restore\\.(?:seq-)?\\d+-${LIFE_UUID}\\.bak)?\\.tmp-${LIFE_UUID}$`, 'u'),
  new RegExp(`^life-advance\\.state-v2\\.stage\\.${LIFE_UUID}\\.[a-f0-9]{64}\\.[a-f0-9]{64}$`, 'u'),
  /^life-advance\.state-v2\.aborted$/u,
]

export const SOURCE_FILE = '.aurabot-source.json'
export const backupsDir = () => dataDir('backups')
export const stageDir = () => dataDir('.restore')
export const sessionStage = () => dataDir('.restore-sessions')
export const sessionMarker = () => dataDir('.restore-sessions-pending.json')
export const pendingFile = () => dataDir('.restore-pending.json')
export const modulesFile = () => dataDir('.restore-modules.json')

/**
 * 配置文件和运行时一样接受 UTF-8 BOM，但根节点必须是对象。
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
export function parseConfigObject(text) {
  const v = JSON.parse(String(text || '').replace(/^\uFEFF/, ''))
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('配置根节点不是对象')
  return /** @type {Record<string, unknown>} */ (v)
}

/**
 * 文件名里的创建时刻；旧格式只有分钟，新格式到毫秒。
 * @param {string} name
 * @returns {string}
 */
export function backupStamp(name) {
  const m = /^aurabot-(?:backup|config)-(\d{8})-(\d{4,6})(?:-(\d{1,3}))?/.exec(String(name))
  return m ? m[1] + m[2].padEnd(6, '0') + String(m[3] || '0').padStart(3, '0') : ''
}

/**
 * 读备份时对条目名字的检查：只认备份里该有的路径。
 * @param {string} name
 * @param {object} ctx
 */
export function checkEntryName(name, ctx) {
  const { key, session, rel, legacySessionMarker, names } = /** @type {{ key: string, session: boolean, rel: string, legacySessionMarker: boolean, names: Set<string> }} */ (ctx)
  if (names.has(key) || !safeName(name)
      || (name !== MANIFEST && !legacySessionMarker && (!session && (!name.startsWith('data/') || skipped(rel))))) {
    throw unsafePath(name)
  }
}

/**
 * 读取并校验备份归档目录、manifest 与 config.json（inspect 与 stage 共用）。
 * @param {import('node:fs/promises').FileHandle} fh
 * @param {number} size
 * @param {string} badManifestMsg
 */
export async function readBackupEnvelope(fh, size, badManifestMsg) {
  const entries = await readEntries(fh, size, { checkName: checkEntryName })
  const head = entries.find((entry) => entry.name === MANIFEST)
  if (!head) throw new Error('这不是 Aurabot 的备份文件')
  const configEntry = entries.find((entry) => entry.name === 'data/config.json')
  if (!configEntry) throw new Error('备份里没有配置文件')
  const configBuf = await readEntry(fh, configEntry)
  if (!configBuf) throw new Error('备份里的 config.json 损坏或根节点不是对象')
  try { parseConfigObject(configBuf.toString('utf8')) } catch { throw new Error('备份里的 config.json 损坏或根节点不是对象') }
  const headBuf = await readEntry(fh, head)
  if (!headBuf) throw new Error(badManifestMsg)
  const manifest = JSON.parse(headBuf.toString('utf8'))
  if (manifest.schema !== SCHEMA || manifest.app !== 'aurabot') throw new Error(badManifestMsg)
  return { entries, head, manifest }
}

/**
 * DSH 存会话的目录名：工作区路径里的分隔符换成 -，其余特殊字符写成 ~十六进制。
 * @param {string} cwd
 * @returns {string}
 */
export function sessionDirName(cwd) {
  const body = [...String(cwd).replace(/[\\/]+$/, '')].map((ch) => {
    if (/[\\/:]/.test(ch)) return '-'
    const cp = ch.codePointAt(0) ?? 0
    return /[A-Za-z0-9._-]/.test(ch) ? ch : '~' + cp.toString(16).toUpperCase().padStart(4, '0')
  }).join('').replace(/-{2,}/g, '-').replace(/^-+/, '')
  return `--${body.slice(0, 251)}--`
}

/**
 * 把归档清单中的工作区路径重映射到当前用户主目录（若前缀匹配旧 home）。
 * @param {string} workspaceDir
 * @param {string | undefined} oldHome
 * @returns {string}
 */
export function resolveWorkspaceTarget(workspaceDir, oldHome) {
  let target = String(workspaceDir || '')
  if (oldHome && target.toLowerCase().startsWith(String(oldHome).toLowerCase())) {
    target = homedir() + target.slice(String(oldHome).length)
  }
  return target
}

/** 恢复后还没下载的模块库模块。 @returns {string[]} */
export function pendingModules() {
  try { return JSON.parse(readFileSync(modulesFile(), 'utf8')) } catch { return [] }
}

/** @param {string[]} list */
export function setPendingModules(list) {
  if (list.length) writeFileSync(modulesFile(), JSON.stringify(list))
  else rmSync(modulesFile(), { force: true })
}

/** @returns {Record<string, unknown> | null} */
export function pendingRestore() {
  try { return JSON.parse(readFileSync(pendingFile(), 'utf8')) } catch { return null }
}

/**
 * 面板显示：外盘暂时不在时留下的待迁入会话。
 * @returns {{ target: string, remaining: number, at: number } | null}
 */
export function pendingSessions() {
  /** @type {{ workspaceDir?: string, home?: string, at?: number } | null} */
  let info = null
  try { info = JSON.parse(readFileSync(sessionMarker(), 'utf8')) } catch { return null }
  if (!info || typeof info !== 'object') return null
  const dir = checkPath(dataBoundary(dataDir()), '.restore-sessions', { directory: true })
  const files = dir.info ? listFiles(dataBoundary(dataDir()), '.restore-sessions').filter((file) => !file.rel.endsWith('/.restore-stage-id')) : []
  const target = resolveWorkspaceTarget(String(info.workspaceDir || ''), info.home)
  return { target, remaining: files.length, at: info.at || 0 }
}

/**
 * 本机备份只留最近 10 份，按修改时间从新到旧；上传中的 incoming.zip 不动。
 * @param {number} [keep]
 * @returns {number}
 */
export function pruneLocalBackups(keep = KEEP_BACKUPS) {
  const dir = backupsDir()
  /** @type {string[]} */
  let names = []
  try { names = readdirSync(dir).filter((n) => BACKUP_NAME_RE.test(n)) } catch { return 0 }
  const files = names.map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs, stamp: backupStamp(name) }))
    .sort((a, b) => b.stamp.localeCompare(a.stamp) || b.at - a.at || b.name.localeCompare(a.name))
  let removed = 0
  for (const { name } of files.slice(Math.max(0, Math.max(1, Number(keep) || KEEP_BACKUPS)))) {
    try { rmSync(join(dir, name), { force: true }); removed++ } catch {}
  }
  return removed
}

/**
 * 恢复前留底目录也只留最近 10 份，避免每次恢复都堆一份完整旧目录。
 * @param {number} [keep]
 * @returns {number}
 */
export function prunePreRestore(keep = KEEP_PRE_RESTORE) {
  const dir = backupsDir()
  /** @type {string[]} */
  let names = []
  try { names = readdirSync(dir).filter((n) => /^pre-restore-\d+$/.test(n)) } catch { return 0 }
  const dirs = names.map((name) => ({ name })).sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }))
  let removed = 0
  for (const { name } of dirs.slice(Math.max(1, Number(keep) || KEEP_PRE_RESTORE))) {
    try { rmSync(join(dir, name), { recursive: true, force: true }); removed++ } catch {}
  }
  return removed
}

/**
 * 列出本机所有备份归档（按创建时间倒序）。
 * @returns {Array<{ name: string, bytes: number, at: number, createdAt: string }>}
 */
export function listBackups() {
  try {
    return readdirSync(backupsDir()).filter((n) => n.endsWith('.zip') && n !== 'incoming.zip').map((name) => {
      const st = statSync(join(backupsDir(), name))
      return { name, bytes: st.size, at: st.mtimeMs, createdAt: backupStamp(name) }
    }).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.at - a.at || b.name.localeCompare(a.name))
  } catch { return [] }
}

/**
 * 若目标工作区根目录挂载中且存在/位于允许主目录下，确保 DSH 数据边界与目标目录可写入。
 * @param {string} target
 * @returns {ReturnType<typeof dataBoundary> | null}
 */
export function ensureSessionHomeBoundary(target) {
  const userHome = homedir()
  const dshRoot = dshHome()
  const underRoot = (/** @type {string} */ root) => target === root || target.startsWith(root + '/')
  if (!existsSync(target) && !underRoot(userHome) && !underRoot(dshRoot)) return null
  mkdirSync(dshRoot, { recursive: true })
  return dataBoundary(dshRoot)
}
