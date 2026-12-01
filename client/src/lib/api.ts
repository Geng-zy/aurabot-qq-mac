import { primitives } from './primitives'

export const inject = ['slots'] as const
export const PANEL_ID = 'aurabot'
export const API = '/aurabot/api'
export const PROJECT_REPO = 'https://github.com/Geng-zy/aurabot-qq-mac'
export const UPSTREAM_REPO = 'https://github.com/aureth-labs/dsh-aurabot-qq'
export const MODULE_REPOS: Record<string, string> = {
  mac: 'Geng-zy/aurabot-qq-mac-mods',
  upstream: 'aureth-labs/dsh-aurabot-qq-mods',
}

export const get = <T = any>(p: string, o: { signal?: AbortSignal } = {}): Promise<T & { ok?: boolean; aborted?: boolean; message?: string }> =>
  fetch(API + p, o?.signal ? { cache: 'no-store', signal: o.signal } : { cache: 'no-store' })
    .then((r) => r.json())
    .catch((e) => ({ ok: false, aborted: e?.name === 'AbortError', message: '连不上插件：' + e.message }))

export const post = <T = any>(p: string, body?: unknown): Promise<T & { ok?: boolean; message?: string }> =>
  fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
    .then((r) => r.json())
    .catch((e) => ({ ok: false, message: '连不上插件：' + e.message }))

export const clipboard = async (text: string): Promise<boolean | void> => {
  const p = primitives()
  return p.writeClipboard?.(text)
}

export const HOST = { home: '' }

/** 示例路径：主目录下的 rel。 */
export const exPath = (rel: string): string => (HOST.home || '/Users/你') + '/' + rel

export const avatarSrc = (st: any): string => API + '/avatar?v=' + ((st?.avatar && st.avatar.at) || 0)
