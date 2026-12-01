// @ts-check
// hub 里那些「不依赖任何会话状态」的小工具。
//
// 从 chat/hub.js 搬出来：它们只做数据整形与路径解析，不碰 Map、不碰网络，所以可以单独测。

import { join } from 'node:path'
import { homedir } from 'node:os'

/** 图片块前那条「下一张图的来源」标记的前缀（群聊里用来标明图是谁发的）。 */
export const IMAGE_SOURCE_PREFIX = '【下一张图的来源】'

export const WORKSPACE_DIR = process.env.AURABOT_WORKSPACE || join(homedir(), 'Aurabot', 'qq-chats')
export const WORKSPACE_TITLE = 'Aurabot · QQ'

/**
 * 现在用的工作区目录：平台单独填了就用平台的，否则用全局 QQ 旧配置，再否则默认。
 * @param {Record<string, unknown> | undefined} cfg
 * @param {string} [platform]
 */
export const workspaceDirOf = (cfg, platform = 'qq') => {
  const platforms = /** @type {Record<string, { workspaceDir?: unknown }> | undefined} */ (cfg?.platforms)
  const perPlatform = String(platforms?.[platform]?.workspaceDir || '').trim()
  const globalDir = String(cfg?.workspaceDir || '').trim()
  if (perPlatform) return perPlatform
  if (globalDir) return globalDir
  return platform === 'qq' ? WORKSPACE_DIR : join(homedir(), 'Aurabot', `${platform}-chats`)
}

/** @param {string} [platform] */
export const workspaceTitleOf = (platform = 'qq') => (platform === 'qq' ? WORKSPACE_TITLE : `Aurabot · ${platform}`)

/**
 * 一轮结束时该发到 QQ 的文字：只认「这一轮最后一条 assistant 消息」里的 text 块。
 * 带工具调用的 assistant 消息是过程性发言（模型在调工具前写的计划/心里话），不是给用户看的回复；
 * 如果把它当回复补发，就会出现「模型把自己的思考发出来」——这种情况宁可沉默，也不要把过程性文字发出去。
 * @param {{ content?: { type?: string, text?: unknown }[] } | null | undefined} message
 */
export function assistantReplyText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  const hasToolCall = message.content.some((b) => b && (b.type === 'tool-call' || b.type === 'tool_use'))
  if (hasToolCall) return ''
  return message.content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => String(b.text)).join('\n').trim()
}

/**
 * 去掉内容里的图片块，只留下 `keep` 那一张。
 * 只保留「属于这张图」的来源标记：标记后面跟着的不是这张图，就一起删掉，
 * 否则模型会以为自己手里有张图。
 * @template {{ type?: string, text?: string }} T
 * @param {T[]} content
 * @param {T} [keep]
 * @returns {T[]}
 */
export function withoutImageBlocks(content, keep) {
  return content.filter((part, i) => {
    if (part.type === 'image') return part === keep
    if (part.type !== 'text' || !part.text?.startsWith(IMAGE_SOURCE_PREFIX)) return true
    const next = content[i + 1]
    return next?.type !== 'image' || next === keep
  })
}

/**
 * 模型身份键：provider/model/推理档位，用来判断「换模型了没有」。
 * @param {{ provider?: unknown, model?: unknown, reasoningEffort?: unknown } | null | undefined} t
 */
export const keyOf = (t) => (t ? `${t.provider}::${t.model}::${t.reasoningEffort || ''}` : '')

/**
 * 把网关的历史消息压成「谁：说了什么」。
 * 单条截断 120 字并合并空白——历史只用来接上下文，不需要原文。
 * @param {unknown[]} list
 * @param {(senderId: string) => boolean} allowSender
 * @returns {string[]}
 */
export function flatHistory(list, allowSender) {
  /** @type {string[]} */
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const m = /** @type {{ sender?: { user_id?: unknown, card?: unknown, nickname?: unknown }, user_id?: unknown, nickname?: unknown, message?: unknown, raw_message?: unknown } | null} */ (raw && typeof raw === 'object' ? raw : {})
    const senderId = String(m?.sender?.user_id ?? m?.user_id ?? '')
    if (!allowSender(senderId)) continue
    const who = m?.sender?.card || m?.sender?.nickname || m?.nickname || senderId
    let text = ''
    const seg = m?.message ?? m?.raw_message ?? ''
    if (typeof seg === 'string') text = seg
    else if (Array.isArray(seg)) {
      text = seg.map((rawSeg) => {
        const s = /** @type {{ type?: string, data?: { text?: string } } | null} */ (rawSeg)
        return s?.type === 'text' ? (s.data?.text || '') : s?.type === 'image' ? '[图片]' : s?.type === 'face' ? '[表情]' : ''
      }).join('')
    }
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!who && !text) continue
    out.push(`${who}：${text}`)
  }
  return out
}
