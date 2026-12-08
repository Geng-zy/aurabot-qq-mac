// Codex（OpenAI）OAuth 的 PKCE 与授权 URL 拼装：纯函数，不碰网络。
// 从 codex-auth.js 拆出（2026-11-30 R2 收尾）。
import { createHash, randomBytes } from 'node:crypto'

const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const SCOPE = 'openid profile email offline_access'
const AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize'
// 回调地址与 codex-auth.js 里起的本地服务保持一致（同一个常量在两处用到）
const CALLBACK_PORT = 1455
const CALLBACK_PATH = '/auth/callback'
export const REDIRECT_URI = `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`

export function createPkce () {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

/** 拼授权地址（参数同 Codex CLI）。
 * @param {{ challenge: string, state: string, originator?: string }} arg
 */
export function buildAuthUrl ({ challenge, state, originator = 'pi' }) {
  const url = new URL(AUTHORIZE_URL)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', CLIENT_ID)
  url.searchParams.set('redirect_uri', REDIRECT_URI)
  url.searchParams.set('scope', SCOPE)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', state)
  url.searchParams.set('id_token_add_organizations', 'true')
  url.searchParams.set('codex_cli_simplified_flow', 'true')
  url.searchParams.set('originator', originator)
  return url.toString()
}

/** 从 JWT 里读 payload（不验签，只用来取 accountId / email）。 */
