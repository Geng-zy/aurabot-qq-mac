// Channels domain TypeScript contracts (Phase 1-C2)

export interface MessageSegment {
  type: string
  data?: Record<string, unknown>
}

export interface ChannelCaps {
  faces?: boolean
  stickers?: boolean
  voice?: boolean
  files?: boolean
  recall?: boolean
  poke?: boolean
  react?: boolean
  typing?: boolean
  history?: boolean
  forward?: boolean
  card?: boolean
  friendRequests?: boolean
  groupRequests?: boolean
  profile?: boolean
  groupAdmin?: boolean
  images?: boolean
  text?: boolean
  reply?: boolean
  [k: string]: boolean | undefined
}

export interface ChannelEvent {
  type: 'message' | 'poke' | 'notice' | 'raw' | 'state' | 'delivered'
  msg?: Record<string, unknown>
  poke?: Record<string, unknown>
  notice?: Record<string, unknown>
  event?: Record<string, unknown>
  state?: string
  chatId?: string
  message?: MessageSegment[]
  note?: string
  messageId?: string
  system?: boolean
}

export interface Channel {
  platform: string
  label: string
  caps: ChannelCaps
  selfId: () => string
  ready: () => boolean
  state: () => string
  start: () => void
  stop: () => void
  restart: () => void
  status: () => Promise<Record<string, unknown>>
  on: (fn: (e: ChannelEvent) => void) => () => void
  send: (chatId: string, segments: MessageSegment[], opts?: Record<string, unknown>) => Promise<{ messageId?: string, queued?: boolean }>
  member?: (chatId: string, userId: string, opts?: Record<string, unknown>) => Promise<Record<string, unknown> | null>
  members?: (chatId: string) => Promise<Record<string, unknown>[]>
  user?: (userId: string) => Promise<Record<string, unknown> | null>
  group?: (chatId: string) => Promise<{ name: string } | null>
  history?: (chatId: string, count: number) => Promise<Record<string, unknown>[]>
  getMessage?: (chatId: string, messageId: string) => Promise<Record<string, unknown> | null>
  quote?: (chatId: string, replyId: unknown) => Promise<Record<string, unknown> | null>
  forward?: (id: unknown) => Promise<Record<string, unknown>>
  sendFile?: (chatId: string, file: string, name?: string, opts?: Record<string, unknown>) => Promise<Record<string, unknown>>
  voiceWav?: (msg: Record<string, unknown>) => Promise<string | Buffer | null>
  voiceText?: (msg: Record<string, unknown>) => Promise<string>
  react?: (chatId: string, messageId: string, emoji: string) => Promise<void>
  poke?: (chatId: string, userId: string) => Promise<void>
  typing?: (chatId: string) => Promise<void>
  recall?: (messageId: string) => Promise<void>
  call?: (action: string, params?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>
}
