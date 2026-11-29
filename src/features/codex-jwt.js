// Codex（OpenAI）JWT 解包与账号信息提取：纯函数，不碰网络与文件。
// 从 codex-auth.js 拆出（2026-11-30 R2 收尾）：createCodexAuth 是 OAuth 流程，这些是可单测的转换。
const JWT_CLAIM_PATH = 'https://api.openai.com/auth'

export function decodeJwt (token) {
  try {
    const parts = String(token || '').split('.')
    if (parts.length !== 3) return null
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch { 
    return null
   }
}

/** access token 里的 chatgpt_account_id（生图必需）。 */
export function accountIdOf (accessToken, idToken) {
  for (const t of [accessToken, idToken]) {
    const p = decodeJwt(t)
    const id = p && p[JWT_CLAIM_PATH] && p[JWT_CLAIM_PATH].chatgpt_account_id
    if (typeof id === 'string' && id) return id
  }
  return ''
}

/** id_token 里的邮箱。 */
export function emailOf (idToken) {
  const p = decodeJwt(idToken)
  return (p && (p.email || (p[JWT_CLAIM_PATH] && p[JWT_CLAIM_PATH].email))) || ''
}

/** 从用户粘贴的整条回调地址 / code 里取出授权码。 */
