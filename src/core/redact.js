// 出站文本和日志脱敏：token、密码、Cookie 一律不能原样出现。

const MAX_KNOWN = 500

/** @type {Array<[RegExp, string]>} */
const PATTERNS = [
  // Authorization: Bearer xxx（先于下面的 key=value，免得只抹掉 "Bearer"）
  [/(Authorization["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[A-Za-z0-9._~+/=-]{8,}/gi, '$1***'],
  // 多键值 Cookie / Set-Cookie 头（整值脱敏，避免仅遮住第一个键值对）
  [/(["']?(?:set-)?cookie["']?\s*[:=]\s*\[)[^\]\r\n]+(\])/gi, '$1"***"$2'],
  [/(["']?(?:set-)?cookie["']?\s*[:=]\s*")([^"\r\n]+)"/gi, '$1***"'],
  [/(["']?(?:set-)?cookie["']?\s*[:=]\s*')([^'\r\n]+)'/gi, "$1***'"],
  [/((?:set-)?cookie\s*:\s*)([^\r\n]+)/gi, '$1***'],
  // key=value / key: value 形式
  [/((?:access[_-]?token|token|password|passwd|pwd|secret|api[_-]?key|cookie|MUSIC_U|p_skey|skey|clientkey|authorization)["']?\s*[:=]\s*["']?)([^\s"',;&]{4,})/gi, '$1***'],
  // Bearer xxx
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, '$1***'],
  // Telegram Bot API URL 路径里的 /bot<id>:<secret>/ 与 /file/bot<id>:<secret>/
  [/(\/(?:file\/)?bot)\d+:[A-Za-z0-9_-]{6,}/gi, '$1***'],
  // OpenAI / 常见 sk- 密钥
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, 'sk-***'],
  // URL 查询参数里的 token / ticket / secret / sig / code 等敏感凭证
  [/([?&](?:token|access_token|key|ticket|secret|sig|code|client_secret)=)[^&\s"']+/gi, '$1***'],
]

/** @type {Set<string>} */
const known = new Set()

/** @param {unknown} value */
export function registerSecret(value) {
  const v = String(value || '')
  if (v.length < 6) return
  if (known.has(v)) {
    known.delete(v)
  } else if (known.size >= MAX_KNOWN) {
    const oldest = known.values().next().value
    if (oldest !== undefined) known.delete(oldest)
  }
  known.add(v)
}

/** @param {unknown} text */
export function redact(text) {
  let s = String(text ?? '')
  for (const v of known) if (v && s.includes(v)) s = s.split(v).join('***')
  for (const [re, rep] of PATTERNS) s = s.replace(re, rep)
  return s
}
