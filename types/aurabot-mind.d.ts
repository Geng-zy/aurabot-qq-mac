// Mind & Mind-Adapter domain TypeScript contracts (Phase 1-C2)

export interface MindLog {
  debug: (...args: unknown[]) => void
  info: (...args: unknown[]) => void
  warn: (...args: unknown[]) => void
  error: (...args: unknown[]) => void
}

export interface MindPlace {
  kind: 'private' | 'group' | 'other'
  id?: string
  platform?: string
}

export interface MindModelRequest {
  scene: string
  system: string
  text: string
  maxTokens: number
  signal?: AbortSignal
}

export interface MindCreateOptions {
  dir: string
  ownerId?: string
  publicName?: string
  place?: (window: string) => MindPlace
  now?: () => number
  log?: MindLog
  memoryDb?: boolean
  random?: () => number
  model?: (request: MindModelRequest) => Promise<string | { text: string, tokens?: number }>
}

export interface MindStoreHandle {
  get: <T>(key: string, fallback?: T) => T
  set: (key: string, value: unknown) => void
  delete?: (key: string) => void
  raw?: unknown
}
