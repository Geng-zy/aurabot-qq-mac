// @ts-check
// 备份归档生成与校验：安全遍历数据目录/DSH 会话、写入 ZIP + 清单，并做只读完整性检验。

import { randomUUID } from 'node:crypto'
import { open, mkdir, readdir, rename, rm } from 'node:fs/promises'
import { constants, existsSync } from 'node:fs'
import { crc32, deflateRawSync } from 'node:zlib'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dataDir, dshHome } from './store.js'
import { checkPath, dataBoundary, fileId, unsafePath } from './backup-fs.js'
import {
  MAX_ZIP, MAX_FILE, DEFLATE_MAX, MAX_EXPANDED, MAX_DIRECTORY, MAX_MANIFEST, MANIFEST,
  centralHeader, dosTime, localHeader, readEntry, verifyEntryStreaming,
} from './backup-zip.js'
import {
  BACKUP_NAME_RE, CONFIG_ONLY_SKIP, LEGACY_LIFE_TEMP, SCHEMA, SOURCE_FILE, STORE_EXT,
  backupsDir, inMind, pruneLocalBackups, readBackupEnvelope, sessionDirName, skipped,
} from './backup-policy.js'

/**
 * @typedef {{ rel: string, key: string, id: string }} WalkedFile
 * @typedef {{ name: string, method: number, time: number, date: number, crc: number, packed: number, size: number, offset: number }} ZipWriteEntry
 */

/**
 * @param {ReturnType<typeof dataBoundary>} base
 * @param {string} rel
 * @param {WalkedFile[]} out
 * @param {string[]} skippedFiles
 * @param {string[]} [market]
 * @param {string[]} [extraSkip]
 * @param {string} [parentKey]
 * @param {number} [prefixLength]
 */
async function walk(base, rel, out, skippedFiles, market = [], extraSkip = [], parentKey, prefixLength = 0) {
  const dir = checkPath(base, rel, { directory: true })
  if (!dir.info || (parentKey && dir.parentKey !== parentKey)) throw unsafePath(rel)
  const items = await readdir(dir.path, { withFileTypes: true })
  if (checkPath(base, rel, { directory: true }).key !== dir.key) throw unsafePath(rel)
  for (const item of items) {
    const path = rel ? rel + '/' + item.name : item.name
    const entryName = path.slice(prefixLength)
    if (skipped(entryName) || extraSkip.some((s) => entryName === s || entryName.startsWith(s + '/')) || item.isSymbolicLink()) continue
    try {
      if (item.isDirectory()) {
        if (/^modules\/[^/]+$/.test(entryName) && checkPath(base, path + '/' + SOURCE_FILE).info) {
          market.push(item.name)
          continue
        }
        await walk(base, path, out, skippedFiles, market, extraSkip, dir.key, prefixLength)
      } else if (item.isFile()) {
        const entry = checkPath(base, path)
        if (!entry.info || entry.parentKey !== dir.key) throw unsafePath(path)
        out.push({ rel: path, key: entry.key, id: fileId(entry.info) })
      }
    } catch {
      skippedFiles.push(entryName)
    }
  }
}

/**
 * @param {ReturnType<typeof dataBoundary>} base
 * @param {WalkedFile} entry
 */
async function readBackupFile(base, entry) {
  const verify = () => {
    const actual = checkPath(base, entry.rel)
    if (actual.key !== entry.key) throw unsafePath(entry.rel)
    return actual.path
  }
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const file = await open(verify(), flags)
  try {
    const before = await file.stat({ bigint: true })
    if (!before.isFile() || fileId(before) !== entry.id) throw unsafePath(entry.rel)
    verify()
    if (before.size > BigInt(MAX_FILE)) throw new Error('备份文件过大')
    const data = Buffer.allocUnsafe(Number(before.size))
    let pos = 0
    while (pos < data.length) {
      const { bytesRead } = await file.read(data, pos, data.length - pos, pos)
      if (!bytesRead) throw unsafePath(entry.rel)
      pos += bytesRead
    }
    const after = await file.stat({ bigint: true })
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw unsafePath(entry.rel)
    }
    verify()
    return { data, mtime: before.mtime }
  } finally { await file.close() }
}

/**
 * 只读校验任意一个候选 zip；发布前用在临时文件上。
 * @param {string} full
 * @param {string} [label]
 */
export async function inspectBackupFile(full, label) {
  const file = String(label || full)
  const fh = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const st = await fh.stat({ bigint: true })
    if (!st.isFile() || st.size > BigInt(MAX_ZIP)) throw new Error('不是有效的备份文件')
    const { entries, head, manifest } = await readBackupEnvelope(fh, Number(st.size), '备份清单格式认不出来')
    let bytes = 0
    for (const entry of entries) {
      if (entry === head) continue
      if (entry.size > 8 * 1024 * 1024) await verifyEntryStreaming(fh, entry)
      else await readEntry(fh, entry)
      bytes += entry.size
    }
    return {
      name: file,
      createdAt: manifest.createdAt || '',
      version: manifest.version || '',
      configOnly: manifest.configOnly === true,
      platform: manifest.platform || '',
      files: entries.length - 1,
      bytes,
      sessions: Number(manifest.sessions) || 0,
      market: Array.isArray(manifest.market) ? manifest.market : [],
      skipped: Array.isArray(manifest.skipped) ? manifest.skipped : [],
      verified: true,
    }
  } finally { await fh.close() }
}

/**
 * 只读校验一份本机备份：目录、CRC、清单和可恢复文件数，不改动 .restore。
 * @param {string} name
 */
export async function inspectBackup(name) {
  const file = String(name || '')
  if (!BACKUP_NAME_RE.test(file)) throw new Error('备份文件名不对')
  return inspectBackupFile(join(backupsDir(), file), file)
}

/**
 * 创建完整备份或仅配置备份 ZIP，校验完成后再原子发布并清理超额历史包。
 * @param {{ version?: string, workspaceDir?: string, now?: Date, onProgress?: (p: { done: number, total: number }) => void, captureMind?: (() => Iterable<[string, Buffer]>) | null, configOnly?: boolean }} [opts]
 */
export async function createBackup({ version = '', workspaceDir = '', now = new Date(), onProgress = () => {}, captureMind = null, configOnly = false } = {}) {
  const root = dataDir()
  await mkdir(root, { recursive: true })
  const data = dataBoundary(root)
  checkPath(data, 'backups', { directory: true, create: true })
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').replace('.', '-').slice(0, 19)
  const name = `aurabot-${configOnly ? 'config' : 'backup'}-${stamp}-${randomUUID().slice(0, 8)}.zip`
  const finalRel = 'backups/' + name
  const tmpRel = finalRel + '.' + randomUUID() + '.tmp'
  const final = checkPath(data, finalRel).path
  const tmp = checkPath(data, tmpRel).path
  /** @type {string[]} */
  const market = []
  /** @type {WalkedFile[]} */
  const walked = []
  /** @type {string[]} */
  const skippedFiles = []
  await walk(data, '', walked, skippedFiles, market, configOnly ? CONFIG_ONLY_SKIP : [])
  // 心智库在同一个同步临界区取完整字节，后续异步打包只读这份；目录里的快照和 WAL 不带
  /** @type {Map<string, Buffer>} */
  const memoryFiles = new Map()
  if (typeof captureMind === 'function') {
    for (const [rel, bytes] of captureMind()) { checkPath(data, rel); memoryFiles.set(rel, bytes) }
  }
  const files = walked.filter(({ rel }) => !inMind(rel) && !LEGACY_LIFE_TEMP.some((pattern) => pattern.test(rel)))
  /** @type {Array<{ base?: ReturnType<typeof dataBoundary>, entry?: WalkedFile, name: string, captured?: Buffer }>} */
  const queue = files.map((entry) => ({ base: data, entry, name: 'data/' + entry.rel }))
  for (const [rel, captured] of memoryFiles) queue.push({ name: 'data/' + rel, captured })
  /** @type {WalkedFile[]} */
  const sessionFiles = []
  if (workspaceDir && existsSync(dshHome())) {
    const home = dataBoundary(dshHome())
    const sessionRel = 'sessions/' + sessionDirName(workspaceDir)
    if (checkPath(home, sessionRel, { directory: true }).info) {
      await walk(home, sessionRel, sessionFiles, skippedFiles, [], [], undefined, sessionRel.length + 1)
      for (const entry of sessionFiles) {
        queue.push({ base: home, entry, name: 'dsh-sessions/' + entry.rel.slice(sessionRel.length + 1) })
      }
    }
  }
  const total = queue.length
  const fh = await open(checkPath(data, tmpRel).path, 'wx', 0o600)
  /** @type {string | undefined} */
  let tempKey
  /** @type {ZipWriteEntry[]} */
  const entries = []
  let offset = 0
  const put = async (/** @type {string} */ entryName, /** @type {Buffer} */ buf, /** @type {Date} */ at) => {
    const method = buf.length <= DEFLATE_MAX && !STORE_EXT.test(entryName) ? 8 : 0
    const body = method === 8 ? deflateRawSync(buf) : buf
    const { time, date } = dosTime(at)
    const entry = { name: entryName, method, time, date, crc: crc32(buf), packed: body.length, size: buf.length, offset }
    const head = localHeader(entry)
    if (offset + head.length + body.length > MAX_ZIP) throw new Error('数据超过 4GB，一个备份放不下')
    await fh.write(head)
    await fh.write(body)
    offset += head.length + body.length
    entries.push(entry)
  }
  try {
    const temporary = checkPath(data, tmpRel)
    if (!temporary.info || fileId(temporary.info) !== fileId(await fh.stat({ bigint: true }))) throw unsafePath(tmpRel)
    tempKey = temporary.key
    let done = 0
    let bytes = 0
    for (const item of queue) {
      if (item.captured && item.captured.length > MAX_FILE) throw new Error('心智数据库过大，无法完整备份')
      const contents = item.captured
        ? { data: item.captured, mtime: now }
        : (item.base && item.entry ? await readBackupFile(item.base, item.entry).catch(() => null) : null)
      if (contents) {
        if (bytes + contents.data.length > MAX_EXPANDED) throw new Error('备份展开大小超过限制')
        await put(item.name, contents.data, contents.mtime)
        bytes += contents.data.length
      } else {
        skippedFiles.push(item.name.slice(item.name.indexOf('/') + 1))
      }
      onProgress({ done: ++done, total })
      await new Promise((r) => setImmediate(r))
    }
    const sessions = entries.filter((entry) => entry.name.startsWith('dsh-sessions/')).length
    const manifest = { schema: SCHEMA, app: 'aurabot', version, createdAt: now.toISOString(), configOnly: Boolean(configOnly), dataDir: root, home: homedir(), workspaceDir, market, sessions, platform: process.platform, files: entries.length, bytes, skipped: skippedFiles, excluded: configOnly ? CONFIG_ONLY_SKIP : [] }
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2))
    if (manifestBytes.length > MAX_MANIFEST || bytes + manifestBytes.length > MAX_EXPANDED) {
      throw new Error('备份清单或展开大小超过限制')
    }
    await put(MANIFEST, manifestBytes, now)
    if (entries.length > 0xffff) throw new Error('文件太多，一个备份放不下')
    const directorySize = entries.reduce((sum, entry) => sum + 46 + Buffer.byteLength(entry.name), 0)
    if (directorySize > MAX_DIRECTORY || offset + directorySize + 22 > MAX_ZIP) throw new Error('备份目录或文件过大')
    const central = Buffer.concat(entries.map(centralHeader))
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(entries.length, 8)
    end.writeUInt16LE(entries.length, 10)
    end.writeUInt32LE(central.length, 12)
    end.writeUInt32LE(offset, 16)
    await fh.write(Buffer.concat([central, end]))
    await fh.close()
    if (checkPath(data, tmpRel).key !== tempKey) throw unsafePath(tmpRel)
    // 先在临时文件上验完，再原子发布；中断不会留下未经校验的正式 ZIP。
    try { await inspectBackupFile(tmp, name) }
    catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      throw new Error('备份验证失败，没有发布这次文件：' + msg)
    }
    checkPath(data, finalRel)
    await rename(tmp, final)
    const pruned = pruneLocalBackups()
    return { file: final, name, files: entries.length - 1, bytes, skipped: skippedFiles, market, sessions, configOnly: Boolean(configOnly), pruned }
  } catch (error) {
    await fh.close().catch(() => {})
    try {
      if (tempKey && checkPath(data, tmpRel).key === tempKey) await rm(tmp, { force: true })
    } catch { /* 文件身份改变时保留待管理员核对。 */ }
    throw error
  }
}
