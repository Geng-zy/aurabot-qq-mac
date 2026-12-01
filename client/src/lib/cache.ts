import type { PanelState } from '../types'

const STATE_KEY = 'aurabot.recent-state.v1'
const STATE_TTL_MS = 15_000
const SECONDARY_TTL_MS = 30_000

const mem: {
  state: { savedAt: number; ttl: number; data: PanelState } | null
  secondary: Map<string, { savedAt: number; data: unknown }>
} = {
  state: null,
  secondary: new Map(),
}

const validState = (data: unknown): data is PanelState => {
  if (!data || typeof data !== 'object') return false
  const rec = data as Partial<PanelState>
  return rec.ok !== false && Boolean(rec.config) && Array.isArray(rec.personas)
}

const storage = (): Storage | null => (typeof sessionStorage !== 'undefined' ? sessionStorage : null)

const readState = (ttl = STATE_TTL_MS): PanelState | null => {
  const now = Date.now()
  if (mem.state && now - mem.state.savedAt <= Math.min(ttl, mem.state.ttl || ttl) && validState(mem.state.data)) {
    return mem.state.data
  }
  try {
    const raw = storage()?.getItem(STATE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { savedAt?: unknown; ttl?: unknown; data?: unknown } | null
    const limit = Math.min(ttl, Number(parsed?.ttl) || ttl)
    if (!parsed || typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt) || now - parsed.savedAt > limit || !validState(parsed.data)) {
      storage()?.removeItem(STATE_KEY)
      return null
    }
    mem.state = { savedAt: parsed.savedAt, ttl: limit, data: parsed.data }
    return parsed.data
  } catch {
    return null
  }
}

const writeState = (data: PanelState, ttl = STATE_TTL_MS): void => {
  if (!validState(data)) return
  const entry = { savedAt: Date.now(), ttl, data }
  mem.state = entry
  try { storage()?.setItem(STATE_KEY, JSON.stringify(entry)) } catch {}
}

const readSecondary = <T = unknown>(key: string, ttl = SECONDARY_TTL_MS): T | null => {
  const hit = mem.secondary.get(key)
  if (!hit || Date.now() - hit.savedAt > ttl) return null
  return hit.data as T
}

const writeSecondary = <T = unknown>(key: string, data: T): void => {
  mem.secondary.set(key, { savedAt: Date.now(), data })
}

export const PANEL_CACHE = {
  readState,
  writeState,
  readSecondary,
  writeSecondary,
  STATE_TTL_MS,
  SECONDARY_TTL_MS,
}
