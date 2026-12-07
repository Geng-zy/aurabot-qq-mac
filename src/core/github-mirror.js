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
export async function mirrorCandidates(url, mirror) {
  const target = String(url || '').trim()
  if (!/^https:\/\//i.test(target)) throw new Error('只允许 https:// 下载地址')
  if (!isGitHubAssetUrl(target)) return [target]
  const cfg = normalizeMirrorConfig(mirror)
  let prefix = ''
  if (cfg.mode === 'custom') {
    if (cfg.customUrl) {
      await assertPublicUrl(cfg.customUrl)
      prefix = cfg.customUrl
    }
  } else {
    prefix = MIRROR_PRESETS[cfg.mode] || ''
  }
  if (!prefix) return [target]
  return [`${prefix}${target}`, target]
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
 * 按候选列表顺序拉取资源（镜像失败时自动回退直连 GitHub）。
 * 手动跟随重定向并在每一跳执行 HTTPS + SSRF 防护，避免公网镜像 302 到内网或降级到 http://。
 * @param {string} url
 * @param {RequestInit & { mirror?: unknown, timeoutMs?: number, maxRedirects?: number }} [opts]
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ response: Response, url: string, viaMirror: boolean }>}
 */
export async function fetchWithMirrorFallback(url, opts = {}, fetchImpl = fetch) {
  const { mirror, timeoutMs = 20_000, maxRedirects = MAX_MIRROR_REDIRECTS, ...init } = opts
  const candidates = await mirrorCandidates(url, mirror)
  /** @type {unknown} */
  let lastError = null
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]
    const viaMirror = i === 0 && candidates.length > 1
    try {
      const signal = init.signal || AbortSignal.timeout(timeoutMs)
      let current = candidate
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
          return { response, url: current, viaMirror }
        }
        await response.body?.cancel().catch(() => {})
        lastError = new Error(`HTTP ${response.status}`)
        break
      }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || '请求失败'))
}
