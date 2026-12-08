// 社区模块：从 dsh-aurabot-qq-mods 仓库的索引下载、校验、安装、更新、卸载模块。
//
// 规则见 mods 仓库的 docs/MODULE_SPEC.md「插件端要遵守的约定」：
// - 下载后先核对 sha256，zip 里的路径不合法就整包拒绝
// - 解压到 modules/.<id>.installing/（. 开头不会被扫描），校验通过才改名落位
// - 写 .aurabot-source.json 记来源；没有这个文件的同名文件夹是用户自己写的，绝不覆盖
// - 能力声明不是沙箱：安装前面板要把来源和能力给用户看
//
// 从内置搬到社区库的模块（MOVED）；目前群管已回归内置，表为空，保留接口给以后搬家用。

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { dataDir } from './store.js'
import { API_VERSION, builtinDir, userDir } from './modules.js'
import { readZipStrict, safeRelativePath } from './zip.js'
import { fetchWithMirrorFallback } from './github-mirror.js'

export const REGISTRY_URL = 'https://raw.githubusercontent.com/aureth-labs/dsh-aurabot-qq-mods/registry/index.json'
// 这个 macOS 分叉自己的模块库：只有装了分叉的人看得到。和原项目同 id 的模块以这里为准（已经配合心智核心）
export const MAC_REGISTRY_URL = 'https://raw.githubusercontent.com/Geng-zy/aurabot-qq-mac-mods/main/registry/index.json'
export const SOURCE_FILE = '.aurabot-source.json'
const MAX_ZIP_BYTES = 25 * 1024 * 1024
const MAX_FILE_BYTES = 64 * 1024 * 1024
const ID_RE = /^[a-z][a-z0-9-]{1,39}$/
const INDEX_TTL = 5 * 60_000
const RETRY_MS = 1000

/**
 * fetch 断网时只说 fetch failed，这里把真正的原因换成人话。
 * @typedef {Record<string, unknown>} CommRec
 * @typedef {{ id: string, name?: string, description?: string, version: string, api?: number, minPluginVersion?: string, requires?: string[], registry?: string, assetsBase?: string, path?: string, sha256?: string, replacesBuiltin?: boolean } & CommRec} ModuleIndexEntry
 * @typedef {{ id: string, versions?: string[], reason?: string, registry?: string }} RevokedEntry
 * @typedef {{ schema: number, modules?: ModuleIndexEntry[], revoked?: RevokedEntry[], assetsBase?: string, generatedAt?: string, partial?: boolean, referenceUnavailable?: boolean }} ModuleIndex
 * @typedef {{ ok: boolean, message: string, needConfirm?: boolean }} CommunityOpResult
 * @param {unknown} error
 */
const isNetError = (error) => {
  const err = error && typeof error === 'object' ? /** @type {CommRec} */ (error) : null
  const cause = err?.cause && typeof err.cause === 'object' ? /** @type {CommRec} */ (err.cause) : null
  return error instanceof TypeError || err?.name === 'TimeoutError' || err?.name === 'AbortError' || Boolean(cause?.code)
}
/** @param {unknown} error */
const netError = (error) => {
  const err = error && typeof error === 'object' ? /** @type {CommRec} */ (error) : null
  const cause = err?.cause && typeof err.cause === 'object' ? /** @type {CommRec} */ (err.cause) : null
  return new Error(`连不上 GitHub（${cause?.code || err?.name || err?.message || error}），检查网络或代理后再试`)
}

/** 网络断了再试一次：代理和直连 GitHub 都常有瞬断。 @template T @param {() => Promise<T>} fn @param {number} retryMs */
async function withRetry(fn, retryMs) {
  try { return await fn() } catch (error) {
    if (!isNetError(error)) throw error
    await new Promise((done) => setTimeout(done, retryMs))
    try { return await fn() } catch (again) { throw isNetError(again) ? netError(again) : again }
  }
}

/** 边收边报进度；没有流的响应（测试替身）直接整包读。 @param {Response} r @param {(n: number) => void} onBytes */
async function readBody(r, onBytes) {
  if (!r.body) {
    const buf = Buffer.from(await r.arrayBuffer())
    if (buf.length > MAX_ZIP_BYTES) throw new Error('安装包太大')
    return buf
  }
  const chunks = []
  let got = 0
  for await (const chunk of r.body) {
    got += chunk.length
    if (got > MAX_ZIP_BYTES) throw new Error('安装包太大')
    chunks.push(chunk)
    onBytes(got)
  }
  return Buffer.concat(chunks)
}

/** 需要通过市场自动搬家的模块；目前没有（群管已回到内置）。 @type {Record<string, (cfg: CommRec) => boolean>} */
export const MOVED = {}

/** 只比 x.y.z：1.2.0-beta.1 算满足 minPluginVersion 1.2.0，模块不用跟着测试版改版本要求。 @param {unknown} a @param {unknown} b */
export function compareVersions(a, b) {
  const x = String(a).split('-')[0].split('.').map(Number)
  const y = String(b).split('-')[0].split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1
  return 0
}

/**
 * 解开社区模块的 zip，返回 Map(路径 → Buffer)。
 * 严格解析（拒绝加密、拒绝路径穿越、限制解压总大小、逐条校验 CRC）住在 `core/zip.js` 的 readZipStrict，
 * 这里只保留「社区模块」这层的策略与返回形状。
 * @param {Buffer} buf
 */
export function readZip(buf) {
  /** @type {Map<string, Buffer>} */
  const files = new Map()
  for (const { name, data } of readZipStrict(buf, { validateName: safeRelativePath, maxTotalBytes: MAX_FILE_BYTES })) files.set(name, data)
  return files
}

/**
 * @param {{
 *   mods: { sync: () => Promise<unknown>, stop: (id: string) => unknown, status: () => Array<{ id: string, name?: string, description?: string, error?: string }> },
 *   getConfig: () => CommRec & { modules?: Record<string, { enabled?: boolean }>, ext?: CommRec, communityMigrated?: Record<string, string> },
 *   setConfig: (c: unknown) => void,
 *   log: import('../../types/aurabot-core.d.ts').Logger,
 *   version: string,
 *   alive?: () => boolean,
 *   registryUrl?: string,
 *   macRegistryUrl?: string,
 *   fetcher?: typeof fetch,
 *   retryMs?: number,
 * }} deps
 */
export function createCommunity({ mods, getConfig, setConfig, log, version, alive = () => true, registryUrl = process.env.AURABOT_REGISTRY_URL || REGISTRY_URL, macRegistryUrl = process.env.AURABOT_MAC_REGISTRY_URL ?? MAC_REGISTRY_URL, fetcher = fetch, retryMs = RETRY_MS }) {
  const dirOf = (/** @type {string} */ id) => join(userDir(), id)
  /** @type {{ at: number, index: ModuleIndex } | null} */
  let cache = null // { at, index }
  /** @type {Promise<CommunityOpResult> | null} */
  let busy = null // 同一时间只跑一个安装 / 卸载
  /** @type {{ id: string, name?: string, stage: string, received: number, total: number } | null} */
  let progress = null // 安装中：{ id, name, stage: 'index' | 'download' | 'install' | 'start', received, total }

  /** @param {string} id @returns {{ id?: string, version?: string, registry?: string } | null} */
  const readSource = (id) => {
    try { return JSON.parse(readFileSync(join(dirOf(id), SOURCE_FILE), 'utf8')) } catch { return null }
  }
  const hasFolder = (/** @type {string} */ id) => existsSync(dirOf(id))

  /** 读一个模块库的索引。 @param {string} url @returns {Promise<ModuleIndex>} */
  async function fetchIndex(url) {
    const mirror = /** @type {{ update?: { mirror?: unknown } }} */ (getConfig?.() || {}).update?.mirror
    const index = await withRetry(async () => {
      const { response: r } = await fetchWithMirrorFallback(url, { mirror, timeoutMs: 20_000, cache: 'no-store' }, fetcher)
      if (!r.ok) throw new Error(`读不到社区模块索引（HTTP ${r.status}）`)
      return /** @type {Promise<ModuleIndex>} */ (r.json())
    }, retryMs)
    if (index?.schema !== 1) throw new Error('社区模块索引的格式是新版的，先更新插件')
    return index
  }

  /**
   * 读取本分支模块库（mac）；上游索引只作参考，条目会标成 blocked，不能安装。
   * 每条记下来自哪个库、下载地址的前缀；同 id 的以分叉的为准。一个库读不到不耽误另一个，两个都读不到才报错。
   */
  async function loadIndex({ force = false } = {}) {
    if (!force && cache && Date.now() - cache.at < INDEX_TTL) return cache.index
    const sources = [['upstream', registryUrl], ...(macRegistryUrl ? [['mac', macRegistryUrl]] : [])].filter(([, url]) => Boolean(url))
    const got = await Promise.all(sources.map(([key, url]) => fetchIndex(url).then((index) => ({ key, index, error: /** @type {unknown} */ (null) }), (error) => ({ key, index: /** @type {ModuleIndex | null} */ (null), error }))))
    const ok = got.filter((x) => x.index)
    if (!ok.length) throw got[0].error
    for (const x of got) if (x.error) log.warn(`模块库（${x.key === 'mac' ? '本分叉' : '原项目'}）这次没读到：`, x.error instanceof Error ? x.error.message : String(x.error))
    /** @type {Map<string, ModuleIndexEntry>} */
    const byId = new Map()
    /** @type {RevokedEntry[]} */
    const revoked = []
    for (const { key, index } of ok) {
      if (!index) continue
      for (const e of index.modules || []) byId.set(e.id, { ...e, registry: key, assetsBase: String(index.assetsBase || '') })
      for (const r of index.revoked || []) revoked.push({ ...r, registry: key })
    }
    const requiredError = got.some((x) => x.key === 'mac' && x.error)
    const referenceUnavailable = got.some((x) => x.key === 'upstream' && x.error)
    /** @type {ModuleIndex} */
    const index = { schema: 1, modules: [...byId.values()], revoked, generatedAt: ok.map((x) => x.index?.generatedAt || '').sort().at(-1) || '', partial: requiredError, referenceUnavailable }
    cache = { at: Date.now(), index }
    return index
  }

  // 撤回只认同一个库的：分叉库撤回了自己的某个版本，不影响从原项目装的同号版本，反过来也一样
  /** @param {ModuleIndex} index @param {string} id @param {string} v @param {string} [registry] */
  const revokedReason = (index, id, v, registry = '') => (index.revoked || []).find((r) => r.id === id && r.versions?.includes(v) && (!registry || (r.registry || 'upstream') === registry))?.reason || ''

  /** 这一条现在装不了的原因；能装返回空串。 @param {ModuleIndex} index @param {ModuleIndexEntry} e */
  function blocked(index, e) {
    // 上游模块只读参考：不同分支的模块 API / 心智接口可能已经不兼容，不能直接安装。
    if (e.registry === 'upstream') return '上游模块只供参考，不兼容本分支，不能安装'
    if (Number(e.api) > API_VERSION) return `要扩展接口 v${e.api}，现在的插件只有 v${API_VERSION}，先更新插件`
    if (compareVersions(e.minPluginVersion, version) > 0) return `要插件 ${e.minPluginVersion} 以上，现在是 ${version}，先更新插件`
    if (revokedReason(index, e.id, e.version, e.registry)) return `这个版本已撤回：${revokedReason(index, e.id, e.version, e.registry)}`
    const known = new Set(mods.status().map((m) => m.id))
    const missing = (e.requires || []).filter((dep) => !known.has(dep))
    return missing.length ? `要先装：${missing.join('、')}` : ''
  }

  /** @param {ModuleIndex} index @param {ModuleIndexEntry} e */
  function view(index, e) {
    const src = readSource(e.id)
    const installedRegistry = src ? src.registry || 'upstream' : ''
    const switchSource = Boolean(installedRegistry && installedRegistry !== e.registry)
    return {
      ...e,
      installed: src?.version || '',
      installedRegistry,
      foreign: !src && hasFolder(e.id), // 同名文件夹是用户自己写的
      // 装着的是另一个库的同名模块（比如原项目里有同名的旧模块，而分叉库里有兼容的版本）：也算有更新，换过来
      update: Boolean(src && (switchSource ? !index.partial : compareVersions(e.version, src.version) > 0)),
      switchSource: switchSource && !index.partial,
      blocked: blocked(index, e),
      moved: e.id in MOVED,
    }
  }

  async function list({ force = false } = {}) {
    const index = await loadIndex({ force })
    const entries = (index.modules || []).filter((e) => ID_RE.test(String(e.id))).map((e) => view(index, e))
    // 已安装但索引里没有了（下架）的也列出来，好让用户卸载
    const known = new Set(entries.map((e) => e.id))
    const delisted = mods.status().filter((m) => !known.has(m.id) && readSource(m.id)).map((m) => {
      const src = readSource(m.id) || {}
      return { id: m.id, name: m.name, description: m.description, version: src.version || '', installed: src.version || '', registry: src.registry || 'upstream', delisted: !index.partial, capabilities: [], blocked: '' }
    })
    const regOf = (/** @type {string} */ id) => readSource(id)?.registry || 'upstream'
    const revoked = entries.concat(/** @type {typeof entries} */ (/** @type {unknown} */ (delisted))).filter((e) => e.installed && revokedReason(index, e.id, e.installed, regOf(e.id))).map((e) => ({ id: e.id, version: e.installed, reason: revokedReason(index, e.id, e.installed, regOf(e.id)) }))
    return { list: [...entries, ...delisted], revoked, generatedAt: index.generatedAt || '', partial: Boolean(index.partial), referenceUnavailable: Boolean(index.referenceUnavailable) }
  }

  /** @param {ModuleIndex} index @param {ModuleIndexEntry} e */
  async function download(index, e) {
    const url = String(e.assetsBase ?? index.assetsBase ?? '') + e.path
    if (!url.startsWith('https://')) throw new Error('下载地址不对')
    const mirror = /** @type {{ update?: { mirror?: unknown } }} */ (getConfig?.() || {}).update?.mirror
    const buf = await withRetry(async () => {
      const p = { id: e.id, name: e.name, stage: 'download', received: 0, total: 0 }
      progress = p
      const { response: r } = await fetchWithMirrorFallback(url, { mirror, timeoutMs: 120_000, redirect: 'follow' }, fetcher)
      if (!r.ok) throw new Error(`下载失败（HTTP ${r.status}）`)
      p.total = Number(r.headers?.get?.('content-length')) || 0
      return readBody(r, (received) => { p.received = received })
    }, retryMs)
    if (buf.length > MAX_ZIP_BYTES) throw new Error('安装包太大')
    const sha = createHash('sha256').update(buf).digest('hex')
    if (sha !== e.sha256) throw new Error('安装包校验不通过，已丢弃')
    return buf
  }

  /** 解压到 .<id>.installing/，检查通过再换上去。 @param {ModuleIndexEntry} e @param {Map<string, Buffer>} files */
  function place(e, files) {
    const manifest = JSON.parse(files.get('module.json')?.toString('utf8') || 'null')
    if (manifest?.id !== e.id || manifest?.version !== e.version) throw new Error('安装包内容和索引对不上')
    const stage = join(userDir(), `.${e.id}.installing`)
    const old = join(userDir(), `.${e.id}.old`)
    rmSync(stage, { recursive: true, force: true })
    rmSync(old, { recursive: true, force: true })
    mkdirSync(stage, { recursive: true })
    try {
      const root = resolve(stage) + sep
      for (const [name, data] of files) {
        const dest = resolve(stage, name)
        if (!dest.startsWith(root)) throw new Error(`zip 里有不安全的路径：${name}`)
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, data)
      }
      if (!existsSync(join(stage, 'index.mjs')) && !existsSync(join(stage, 'index.js'))) throw new Error('安装包里没有入口文件')
      writeFileSync(join(stage, SOURCE_FILE), JSON.stringify({ id: e.id, version: e.version, sha256: e.sha256, registry: e.registry || 'upstream', installedAt: new Date().toISOString() }, null, 2))
      const target = dirOf(e.id)
      if (existsSync(target)) renameSync(target, old)
      try { renameSync(stage, target) } catch (error) {
        if (existsSync(old)) renameSync(old, target) // 换不上就把旧的放回去
        throw error
      }
      rmSync(old, { recursive: true, force: true })
    } finally { rmSync(stage, { recursive: true, force: true }) }
  }

  /** @param {() => Promise<CommunityOpResult>} fn @returns {Promise<CommunityOpResult>} */
  const exclusive = (fn) => {
    if (busy) return Promise.resolve({ ok: false, message: '上一个操作还没做完，稍等' })
    busy = Promise.resolve().then(fn).catch((error) => {
      log.warn('模块库操作失败：', error instanceof Error ? error.message : String(error))
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }).finally(() => { busy = null; progress = null })
    return busy
  }

  /** 安装或更新。同名但不是社区装的文件夹不碰；替换内置模块要明确 confirmReplace。 @param {string} id @param {{ confirmReplace?: boolean, registry?: string, version?: string }} [opts] */
  const install = (id, { confirmReplace = false, registry = '', version: expectedVersion = '' } = {}) => exclusive(async () => {
    // id 会拼进目录路径（modules/.<id>.installing → modules/<id>）：先白名单，防被篡改的索引/调用方越目录写
    if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, message: 'id 不对' }
    progress = { id, name: id, stage: 'index', received: 0, total: 0 }
    const index = await loadIndex({ force: true })
    const e = (index.modules || []).find((x) => x.id === id)
    if (!e || e.id !== id) return { ok: false, message: `社区库里没有「${id}」` }
    if ((registry && registry !== e.registry) || (expectedVersion && expectedVersion !== e.version)) {
      return { ok: false, message: '模块来源或版本已变化，请刷新列表后重新确认。' }
    }
    if (hasFolder(id) && !readSource(id)) return { ok: false, message: `modules/${id} 是你自己的文件夹，不会覆盖；先挪走它` }
    // 替换内置按真实文件判断：index 里的 replacesBuiltin 可能被篡改/漏填，不能只信它
    const replacesBuiltin = Boolean(e.replacesBuiltin) || existsSync(join(builtinDir(), id))
    if (replacesBuiltin && !confirmReplace) return { ok: false, needConfirm: true, message: `「${e.name}」会替换内置模块，请确认` }
    const why = blocked(index, e)
    if (why) return { ok: false, message: why }
    const files = readZip(await download(index, e))
    progress = { id, name: e.name, stage: 'install', received: 0, total: 0 }
    place(e, files)
    progress = { id, name: e.name, stage: 'start', received: 0, total: 0 }
    await mods.sync()
    const m = mods.status().find((x) => x.id === id)
    if (m?.error) return { ok: false, message: `装好了，但加载失败：${m.error}` }
    log.info(`社区模块「${e.name}」${e.version} 已安装`)
    return { ok: true, message: `「${e.name}」${e.version} 装好了` }
  })

  /** 卸载。默认保留 modules-data/<id>/ 和设置；purge 才清掉。 @param {string} id @param {{ purge?: boolean }} [opts] */
  const remove = (id, { purge = false } = {}) => exclusive(async () => {
    if (!ID_RE.test(id)) return { ok: false, message: 'id 不对' }
    if (!readSource(id)) return { ok: false, message: `「${id}」不是从社区库装的，不能在这里卸载` }
    mods.stop(id)
    rmSync(dirOf(id), { recursive: true, force: true })
    if (purge) {
      rmSync(dataDir('modules-data', id), { recursive: true, force: true })
      const cfg = getConfig()
      const { [id]: _ext, ...ext } = cfg.ext || {}
      const { [id]: _mod, ...modules } = cfg.modules || {}
      setConfig({ ...cfg, ext, modules })
    }
    await mods.sync()
    return { ok: true, message: purge ? '卸载好了，数据和设置也清掉了' : '卸载好了，数据和设置还留着' }
  })

  /** 升级后把搬走的模块自动装回来：每个 id 只成功处理一次，失败下次启动重试。 */
  async function migrate() {
    /** @type {Record<string, string>} */
    const done = { ...(typeof getConfig().communityMigrated === 'object' && getConfig().communityMigrated ? getConfig().communityMigrated : null) }
    /** @type {Array<{ id: string } & CommunityOpResult>} */
    const result = []
    for (const [id, inUse] of Object.entries(MOVED)) {
      if (!alive()) return result
      if (done[id]) continue
      const cfg = getConfig()
      if (hasFolder(id)) done[id] = 'kept' // 已有同名文件夹：用户的版本优先
      else if (cfg.modules?.[id]?.enabled === false || !inUse(cfg)) done[id] = 'skipped'
      else {
        const r = await install(id)
        result.push({ id, ...r })
        if (r.ok) done[id] = 'installed'
        else log.warn(`搬到社区库的模块「${id}」没装上，下次启动再试：`, r.message)
      }
    }
    if (!alive()) return result // 插件已卸载：旧实例不能把旧配置写回去
    const previous = getConfig().communityMigrated
    if (!previous || JSON.stringify(done) !== JSON.stringify(previous)) setConfig({ ...getConfig(), communityMigrated: done })
    return result
  }

  return { progress: () => progress, list, install, remove, migrate, source: readSource }
}
