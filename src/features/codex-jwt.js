// Codex（OpenAI）JWT 解包与账号信息提取：纯函数，不碰网络与文件。
// 从 codex-auth.js 拆出（2026-11-30 R2 收尾）：createCodexAuth 是 OAuth 流程，这些是可单测的转换。
const JWT_CLAIM_PATH = 'https://api.openai.com/auth'

/** @param {unknown} token */
export function decodeJwt (token) {
  try {
    const parts = String(token || '').split('.')
    if (parts.length !== 3) return null
    return /** @type {Record<string, unknown>} */ (JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')))
  } catch { 
    return null
   }
}

/** access token 里的 chatgpt_account_id（生图必需）。
 * @param {unknown} accessToken
 * @param {unknown} [idToken]
 */
export function accountIdOf (accessToken, idToken) {
  for (const t of [accessToken, idToken]) {
    const p = decodeJwt(t)
    const claims = /** @type {Record<string, unknown> | null} */ (p && typeof p[JWT_CLAIM_PATH] === 'object' ? p[JWT_CLAIM_PATH] : null)
    const id = claims?.chatgpt_account_id
    if (typeof id === 'string' && id) return id
  }
  return ''
}

/** id_token 里的邮箱。 @param {unknown} idToken */
export function emailOf (idToken) {
  const p = decodeJwt(idToken)
  const claims = /** @type {Record<string, unknown> | null} */ (p && typeof p[JWT_CLAIM_PATH] === 'object' ? p[JWT_CLAIM_PATH] : null)
  return String((p && (p.email || claims?.email)) || '')
}

/** 从用户粘贴的整条回调地址 / code 里取出授权码。 */
