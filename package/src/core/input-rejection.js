// @ts-check
// 网关/模型内容拒收与敏感词拦截识别：供聊天恢复、输入撤回与记忆编码复用。

/** @param {unknown} value */
function errorInfo(value) {
  if (!value || typeof value !== 'object') return { code: '', status: 0, message: String(value || '') }
  const obj = /** @type {Record<string, unknown>} */ (value)
  const data = obj.data && typeof obj.data === 'object' ? /** @type {Record<string, unknown>} */ (obj.data) : null
  const reason = (data?.reason && typeof data.reason === 'object' ? /** @type {Record<string, unknown>} */ (data.reason) : null)
    || (obj.reason && typeof obj.reason === 'object' ? /** @type {Record<string, unknown>} */ (obj.reason) : null)
  const err = (reason?.error && typeof reason.error === 'object' ? /** @type {Record<string, unknown>} */ (reason.error) : null)
    || (reason?.failure && typeof reason.failure === 'object' ? /** @type {Record<string, unknown>} */ (reason.failure) : null)
    || obj
  const code = String(err.code || '').trim()
  const status = Number(err.status ?? err.statusCode ?? obj.status ?? 0) || 0
  const message = String(err.message || obj.message || '')
  return { code, status, message, kind: reason ? String(reason.kind || '') : '', type: String(obj.type || '') }
}

/**
 * 纯图片 URL / 1026 敏感图报错由 image-recovery 专用降级通道处理，不混入文本整轮拒收。
 * @param {string} message
 */
export function isPureImageRejectionMessage(message) {
  return /\bthe content of image_url\.url field is unsafe\b/i.test(message) ||
    (/\binput new_sensitive\b/i.test(message) && /\bimage is sensitive\b/i.test(message) && /\(1026\)/.test(message))
}

/**
 * 判断底层错误是否属于 HTTP 400 / 内容安全 / sensitive 拦截。
 * @param {unknown} error
 * @returns {boolean}
 */
export function isContentRejectionError(error) {
  const { code, status, message } = errorInfo(error)
  if (!message && !code) return false
  if (isPureImageRejectionMessage(message)) return false
  if (/\bSensitiveContentDetected\b/i.test(message)) return true
  const hasHttp400 = status === 400 || /\b(?:HTTP\s*400|status(?:\s*code)?\s*[:=]?\s*400)\b/i.test(message)
  const hasKnownCode = ['INVALID_REQUEST', 'PI_AI_ERROR', 'CONTENT_FILTER', 'DATA_INSPECTION_FAILED'].includes(code)
  const hasSensitiveHint = /\b(?:new_sensitive|sensitive|data_inspection_failed|content_filter|content[_\s-]policy|moderation)\b|(?:output|input)\s+data\s+may\s+contain\s+inappropriate\s+content|内容审核|敏感内容|违规内容/i.test(message)
  return hasSensitiveHint && (hasHttp400 || hasKnownCode || /\b(?:new_sensitive|data_inspection_failed|content_filter|inappropriate content)\b/i.test(message))
}

/**
 * 判断会话 turn/end 事件是否属于整轮输入/内容拒收（供 image-recovery / input-rejection-notice / hub 共用）。
 * @param {unknown} event
 * @returns {boolean}
 */
export function isInputRejection(event) {
  const info = errorInfo(event)
  if (info.type !== 'turn/end' || info.kind !== 'error') return false
  if (isPureImageRejectionMessage(info.message)) return false
  if (!info.code || !['INVALID_REQUEST', 'PI_AI_ERROR'].includes(info.code)) return false
  return isContentRejectionError({ code: info.code, status: info.status, message: info.message })
}
