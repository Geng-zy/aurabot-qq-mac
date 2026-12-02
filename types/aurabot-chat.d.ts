// Chat domain shared types (expanded in Phase 1-C2 Task 3)

export interface InboundMessage {
  chatId: string
  kind: string
  userId: string
  groupId?: string | number
  nickname: string
  text: string
  wakeText?: string
  messageId?: string
  replyId?: string
  mentioned?: boolean
  atOthers?: boolean
  platform?: string
  selfId?: string
  subType?: string
  sourceGroupId?: string
  segments?: unknown[]
  raw?: Record<string, unknown>
  recovered?: boolean
  images: unknown[]
  stickers: unknown[]
  records: unknown[]
  files: unknown[]
  forwards?: unknown[]
}

export interface GroupContextEntry {
  contextEntryId?: string
  t: number
  uid: string
  nick: string
  text: string
  observedText: string
  at: boolean
  backgroundOnly?: boolean
  systemCard?: boolean
  records?: unknown[]
  mid: string
  direct: boolean
  replyId?: string
  images: unknown[]
  stickers: unknown[]
  voicePromise?: Promise<string> | null
  voiceText?: string
  forwardExpanded?: boolean
  mediaPending?: boolean
  self?: boolean
}

export interface OnMessageDeps {
  LEGACY_PLATFORM: string
  addGroupImages: (m: InboundMessage, e: GroupContextEntry | null) => Promise<void>
  animatedNote: (imgs: unknown[]) => string
  bump: (k: string) => void
  canSeeFor: (msg: InboundMessage) => Promise<boolean | undefined>
  channelOf: (chatId: string) => { forward: (id: unknown) => Promise<{ images: unknown[], stickers: unknown[] }> }
  checkAllowed: (cfg: Record<string, unknown>, msg: InboundMessage) => { allowed: boolean, reason?: string }
  decideGroupReply: (opts: Record<string, unknown>) => { reply?: boolean, mode?: string, reason?: string }
  dislikes?: (uid: string, chatId: string) => boolean
  enqueue: (...args: unknown[]) => void
  forwardBody: (r: unknown) => string
  getConfig: () => Record<string, unknown>
  groupBuf: Map<string, GroupContextEntry[]>
  groupEngaged: Map<string, number>
  groupEngagedRun: Map<string, number>
  groupInterjects: Map<string, number[]>
  groupKey: (chatId: string) => string
  groupMusts: Map<string, number[]>
  groupSaid: Map<string, number[]>
  hooks?: {
    message?: (msg: InboundMessage) => Promise<boolean>
    groupDecide?: (dec: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<Record<string, unknown> | null | undefined>
  }
  imagesOf: (msg: InboundMessage) => Promise<Array<{ data: unknown, mediaType: string }>>
  indentBody: (text: string) => string
  inlineLabel: (nick: string) => string
  isMuted?: (chatId: string) => boolean
  isOwner: (cfg: Record<string, unknown>, uid: string, chatId: string) => boolean
  log: { info: (...a: unknown[]) => void, warn: (...a: unknown[]) => void, debug: (...a: unknown[]) => void }
  logChat: (chatId: string, nick: string, text: string, uid: string) => void
  maybeReact: (msg: InboundMessage) => Promise<unknown> | void
  memoryScore?: (text: string) => number
  mood: () => { chatty: number }
  normChat: (chatId: string) => string
  onActivity?: (ev: Record<string, unknown>) => void
  onCommand?: (msg: InboundMessage, markSensitive: (name: string) => boolean) => Promise<string | null | undefined>
  ownerAuthorizationRevision: (cfg: Record<string, unknown>) => string
  parseChat: (chatId: string) => { platform: string } | null
  pending: Map<string, unknown>
  policyFor: (g: Record<string, unknown>, ov: Record<string, unknown>, gid: unknown) => { activeWindowSec: number, interests: string[], wakeWords: string[], [k: string]: unknown }
  privateSources: Map<string, unknown>
  quoteImages: (quoted: Record<string, unknown>, max: number) => Promise<unknown[]>
  quoteInline: (quoted: Record<string, unknown>) => string
  quotedInfo: (replyId: unknown, msg: InboundMessage) => Promise<{ ok?: boolean, images: unknown[], stickers: unknown[] } | null>
  random: () => number
  recentFiles: Map<string, unknown[]>
  recentMedia: { remember: (chatId: string, items: unknown[]) => void }
  repliedToBot: (replyId: unknown, msg: InboundMessage) => Promise<boolean>
  sendSegments: (chatId: string, segs: Array<{ type: string, data: { text: string } }>, label: string, opts: Record<string, unknown>) => Promise<void>
  senderLabel: (chatId: string, uid: string) => string
  sentIds: Set<string>
  sleep: (ms: number) => Promise<void>
  stickerStash: unknown
  stickers: unknown
  titleFilter: { shouldIgnore: (raw: unknown) => Promise<boolean> }
  lastPrivateAt: Map<string, number>
  topicRelevance: (texts: string[], interests: string[], memScore: number) => number
  transcribe: (msg: InboundMessage) => Promise<string>
  wantsVoice: (text: string) => boolean
  getMind: () => Record<string, unknown> | null | undefined
  getSelfId: () => string
  setSelfId: (id: string) => void
  setLastChat: (at: number) => void
  setLastOwner: (at: number, chatId: string) => void
  isDisposed: () => boolean
}
