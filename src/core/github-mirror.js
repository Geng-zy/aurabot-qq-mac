// @ts-check
// GitHub 镜像加速与直连回退：供插件自更新与社区模块索引/压缩包下载共用。

import { isIP } from 'node:net'
import { assertPublicUrl, ssrfBlocked } from './net.js'

const MAX_MIRROR_REDIRECTS = 5

/** @typedef {'direct' | 'gh-proxy' | 'ghfast' | 'custom'} MirrorMode */
/** @typedef {{ mode: MirrorMode, customUrl: string }} MirrorConfig */

export const MIRROR_PRESETS = Object.freeze({
  direct: '',
  'gh-proxy': 'https://gh-proxy.com/',
  ghfast: 'https://ghfast.top/',
})

const GITHUB_ASSET_HOSTS = new Set([
  'github.com',
  'raw.githubusercontent.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
])

/**
 * 归一化镜像设置：自定义镜像强制 https://，避免明文或协议走偏。
 * @param {unknown} raw
 * @returns {MirrorConfig}
 */
export function normalizeMirrorConfig(raw) {
  const obj = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {}
  const modeRaw = String(obj.mode || 'direct').trim().toLowerCase()
  /** @type {MirrorMode} */
  const mode = modeRaw === 'gh-proxy' || modeRaw === 'ghfast' || modeRaw === 'custom' ? modeRaw : 'direct'
  const rawCustom = String(obj.customUrl || '').trim()
  const customUrl = /^https:\/\/[^\s]+$/i.test(rawCustom) ? rawCustom.replace(/\/+$/, '') + '/' : ''
  return { mode, customUrl }
}

/**
 * 判断 URL 是否适合走 GitHub 文件/发布代理镜像。
 * @param {string} url
 * @returns {boolean}
 */
export function isGitHubAssetUrl(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && GITHUB_ASSET_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

/**
 * 生成候选下载 URL 列表：若配置了有效镜像则镜像优先、GitHub 直连保底；否则仅直连。
 * @param {string} url
 * @param {unknown} [mirror]
 * @returns {Promise<string[]>}
 */
/**
 * @typedef {{ url: string, label: string, viaMirror: boolean }} MirrorCandidateEntry
 */

/**
 * 按用户选择的镜像模式生成带标签的候选下载列表。
 * @param {string} url
 * @param {unknown} [mirror]
 * @returns {Promise<MirrorCandidateEntry[]>}
 */
export async function mirrorCandidateEntries(url, mirror) {
  const target = String(url || '').trim()
  if (!/^https:\/\//i.test(target)) throw new Error('只允许 https:// 下载地址')
  if (!isGitHubAssetUrl(target)) return [{ url: target, label: '直连', viaMirror: false }]
  const cfg = normalizeMirrorConfig(mirror)
  const ghProxy = MIRROR_PRESETS['gh-proxy']
  const ghfast = MIRROR_PRESETS['ghfast']
  /** @type {MirrorCandidateEntry} */
  const directEntry = { url: target, label: '直连 GitHub', viaMirror: false }
  /** @type {MirrorCandidateEntry} */
  const ghProxyEntry = { url: `${ghProxy}${target}`, label: 'gh-proxy', viaMirror: true }
  /** @type {MirrorCandidateEntry} */
  const ghfastEntry = { url: `${ghfast}${target}`, label: 'ghfast', viaMirror: true }

  if (cfg.mode === 'custom' && cfg.customUrl) {
    await assertPublicUrl(cfg.customUrl)
    return [{ url: `${cfg.customUrl}${target}`, label: '自定义镜像', viaMirror: true }, directEntry]
  }
  if (cfg.mode === 'gh-proxy') return [ghProxyEntry, ghfastEntry, directEntry]
  if (cfg.mode === 'ghfast') return [ghfastEntry, ghProxyEntry, directEntry]
  return [directEntry, ghProxyEntry, ghfastEntry]
}

/**
 * @param {string} url
 * @param {unknown} [mirror]
 */
export async function mirrorCandidates(url, mirror) {
  const entries = await mirrorCandidateEntries(url, mirror)
  return entries.map((e) => e.url)
}

/**
 * 校验跳转目标是 HTTPS 且不命中本机/内网地址。
 * @param {string} url
 * @param {boolean} resolveDns
 */
async function assertSafeHttpsTarget(url, resolveDns) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:') throw new Error('只允许 https:// 下载地址')
  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost')) throw new Error('不允许访问本机地址')
  if (isIP(host) && ssrfBlocked([host])) throw new Error('不允许访问内网地址')
  if (resolveDns) await assertPublicUrl(url)
}

/**
 * 解包 Node fetch 异常的底层 cause（如 ECONNRESET / ETIMEDOUT / ENOTFOUND）。
 * @param {unknown} err
 * @returns {string}
 */
function formatFetchError(err) {
  if (!(err instanceof Error)) return String(err || '未知网络错误')
  const cause = /** @type {{ code?: string, message?: string } | undefined} */ (err.cause)
  if (cause && (cause.code || cause.message)) {
    const parts = [cause.code, cause.message].filter(Boolean)
    return `${err.message} (${parts.join(': ')})`
  }
  return err.message
}

/**
 * 按候选列表顺序拉取资源（镜像/直连失败时自动回退下一个候选）。
 * 手动跟随重定向并在每一跳执行 HTTPS + SSRF 防护，避免公网镜像 302 到内网或降级到 http://。
 * @param {string} url
 * @param {RequestInit & { mirror?: unknown, timeoutMs?: number, maxRedirects?: number }} [opts]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ response: Response, url: string, viaMirror: boolean, usedSource: string }>}
 */
export async function fetchWithMirrorFallback(url, opts = {}, fetchImpl = fetch) {
  const { mirror, timeoutMs = 20_000, maxRedirects = MAX_MIRROR_REDIRECTS, ...init } = opts
  const entries = await mirrorCandidateEntries(url, mirror)
  /** @type {string[]} */
  const errors = []
  /** @type {unknown} */
  let lastRawError = null
  for (const entry of entries) {
    try {
      const signal = init.signal || AbortSignal.timeout(timeoutMs)
      let current = entry.url
      for (let hop = 0; hop <= maxRedirects; hop++) {
        signal.throwIfAborted()
        await assertSafeHttpsTarget(current, hop > 0 || fetchImpl === fetch)
        const response = await fetchImpl(current, { ...init, signal, redirect: 'manual' })
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const loc = response.headers.get('location')
          await response.body?.cancel().catch(() => {})
          if (!loc) throw new Error(`HTTP ${response.status} 缺少 Location`)
          if (hop >= maxRedirects) throw new Error('重定向次数太多')
          const next = new URL(loc, current).href
          current = next
          continue
        }
        if (response.ok) {
          return { response, url: current, viaMirror: entry.viaMirror, usedSource: entry.label }
        }
        await response.body?.cancel().catch(() => {})
        errors.push(`${entry.label}: HTTP ${response.status}`)
        break
      }
    } catch (error) {
      lastRawError = error
      errors.push(`${entry.label}: ${formatFetchError(error)}`)
    }
  }
  const detail = errors.length ? errors.join('；') : '下载失败'
  throw Object.assign(
    new Error(`下载失败（${detail}）。若使用系统代理/VPN，请检查是否开启 TUN 模式，或使用下方 CLI 命令升级`),
    lastRawError !== null ? { cause: lastRawError instanceof Error ? (lastRawError.cause ?? lastRawError) : lastRawError } : {},
  )
}
