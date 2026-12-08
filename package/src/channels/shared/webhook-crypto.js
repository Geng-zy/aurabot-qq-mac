// 零依赖 Webhook 统一安全验签与加解密工具：HMAC 常量时间比对、时间窗防重放、企微/飞书 AES-256-CBC 加解密、QQ 官方 Bot Ed25519 验签。

import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, randomBytes, sign as cryptoSign, timingSafeEqual, verify as cryptoVerify } from 'node:crypto'

const MAX_WEBHOOK_DEFAULT_BYTES = 1024 * 1024
// PKCS#8 / SPKI DER headers for raw 32-byte Ed25519 keys (RFC 8410)
const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

/**
 * 使用 timingSafeEqual 做常量时间文本比较（经 SHA-256 定长摘要避免长度旁路）。
 * @param {string} a
 * @param {string} b
 */
export function constantTimeEqualText(a, b) {
  const s1 = String(a ?? '')
  const s2 = String(b ?? '')
  if (!s1 || !s2) return false
  const d1 = createHash('sha256').update(s1, 'utf8').digest()
  const d2 = createHash('sha256').update(s2, 'utf8').digest()
  return timingSafeEqual(d1, d2) && s1.length === s2.length
}

/**
 * 校验请求时间戳是否在允许的重放时间窗内（兼容秒级或毫秒级时间戳）。
 * @param {string | number} timestampRaw
 * @param {number} [windowSec]
 * @param {number} [nowMs]
 */
export function isTimestampFresh(timestampRaw, windowSec = 300, nowMs = Date.now()) {
  const n = Number(timestampRaw)
  if (!Number.isFinite(n) || n <= 0) return false
  const ms = n < 1e12 ? n * 1000 : n
  const diff = Math.abs(nowMs - ms)
  return diff <= Math.max(1, windowSec) * 1000
}

/**
 * 严格校检 Webhook 请求体上限，超限抛出带 status=413 的错误。
 * @param {Buffer | string} rawBody
 * @param {number} [maxBytes]
 */
export function assertWebhookBodySize(rawBody, maxBytes = MAX_WEBHOOK_DEFAULT_BYTES) {
  const len = Buffer.isBuffer(rawBody) ? rawBody.length : Buffer.byteLength(String(rawBody || ''), 'utf8')
  if (len > maxBytes) {
    const err = Object.assign(new Error(`Webhook 请求体超出上限（${len} > ${maxBytes} 字节）`), { status: 413 })
    throw err
  }
  return len
}

/**
 * 通用 HMAC-SHA256 / HMAC-SHA1 验签（fail-closed：密钥或签名缺失一律返回 false）。
 * @param {{
 *   secret: string,
 *   payload: string | Buffer,
 *   signature: string,
 *   algorithm?: 'sha256' | 'sha1',
 *   encoding?: 'hex' | 'base64',
 *   prefix?: string,
 * }} opts
 */
export function verifyHmacSignature({ secret, payload, signature, algorithm = 'sha256', encoding = 'hex', prefix = '' }) {
  const key = String(secret || '')
  let sig = String(signature || '').trim()
  if (!key || !sig) return false
  if (prefix) {
    if (!sig.startsWith(prefix)) return false
    sig = sig.slice(prefix.length)
  }
  const digest = createHmac(algorithm, key).update(payload).digest(encoding)
  return constantTimeEqualText(encoding === 'hex' ? digest.toLowerCase() : digest, encoding === 'hex' ? sig.toLowerCase() : sig)
}

/**
 * 企业微信 Webhook 签名校验：sort([token, timestamp, nonce, msgEncrypt]).join('') 的 SHA1 hex。
 * @param {{ token: string, timestamp: string, nonce: string, msgEncrypt?: string, signature: string }} opts
 */
export function verifyWecomSignature({ token, timestamp, nonce, msgEncrypt = '', signature }) {
  const t = String(token || '')
  const sig = String(signature || '').trim().toLowerCase()
  if (!t || !sig || !timestamp || !nonce) return false
  const parts = msgEncrypt ? [t, String(timestamp), String(nonce), String(msgEncrypt)] : [t, String(timestamp), String(nonce)]
  const sorted = parts.sort().join('')
  const digest = createHash('sha1').update(sorted, 'utf8').digest('hex').toLowerCase()
  return constantTimeEqualText(digest, sig)
}

/** @param {Buffer} buf */
function unpadPkcs7(buf, blockSize = 32) {
  if (!buf.length) throw new Error('AES 解密结果为空')
  const pad = buf[buf.length - 1]
  if (pad < 1 || pad > blockSize || pad > buf.length) throw new Error('AES PKCS#7 填充非法')
  for (let i = buf.length - pad; i < buf.length; i++) {
    if (buf[i] !== pad) throw new Error('AES PKCS#7 填充校验失败')
  }
  return buf.subarray(0, buf.length - pad)
}

/** @param {Buffer} buf */
function padPkcs7(buf, blockSize = 32) {
  const rem = buf.length % blockSize
  const pad = rem === 0 ? blockSize : blockSize - rem
  return Buffer.concat([buf, Buffer.alloc(pad, pad)])
}

/** @param {string} encodingAesKey */
function decodeWecomAesKey(encodingAesKey) {
  const raw = String(encodingAesKey || '').trim()
  if (!raw) throw new Error('缺少 EncodingAESKey')
  const key = Buffer.from(`${raw}=`, 'base64')
  if (key.length !== 32) throw new Error('EncodingAESKey 长度非法（解码后必须为 32 字节）')
  return key
}

/**
 * 企业微信 AES-256-CBC 消息解密与 receiveId 校对（RFC / 企业微信回调规范）。
 * @param {{ encodingAesKey: string, cipherBase64: string, expectedReceiveId?: string }} opts
 */
export function decryptWecomAes({ encodingAesKey, cipherBase64, expectedReceiveId = '' }) {
  const key = decodeWecomAesKey(encodingAesKey)
  const iv = key.subarray(0, 16)
  const cipher = Buffer.from(String(cipherBase64 || '').trim(), 'base64')
  if (!cipher.length || cipher.length % 16 !== 0) throw new Error('企业微信密文长度非法')
  const decipher = createDecipheriv('aes-256-cbc', key, iv)
  decipher.setAutoPadding(false)
  const plainPadded = Buffer.concat([decipher.update(cipher), decipher.final()])
  const plain = unpadPkcs7(plainPadded, 32)
  if (plain.length < 20) throw new Error('企业微信明文长度不足')
  const msgLen = plain.readUInt32BE(16)
  if (20 + msgLen > plain.length) throw new Error('企业微信明文长度字段越界')
  const message = plain.subarray(20, 20 + msgLen).toString('utf8')
  const receiveId = plain.subarray(20 + msgLen).toString('utf8')
  if (expectedReceiveId && !constantTimeEqualText(receiveId, expectedReceiveId)) {
    throw new Error('企业微信回调 receiveId 不匹配')
  }
  return { message, receiveId }
}

/**
 * 企业微信 AES-256-CBC 加密（供测试或主动构造加密回包复用）。
 * @param {{ encodingAesKey: string, plainText: string, receiveId?: string, random16?: Buffer }} opts
 */
export function encryptWecomAes({ encodingAesKey, plainText, receiveId = '', random16 }) {
  const key = decodeWecomAesKey(encodingAesKey)
  const iv = key.subarray(0, 16)
  const rnd = random16 && random16.length === 16 ? random16 : randomBytes(16)
  const msgBuf = Buffer.from(String(plainText || ''), 'utf8')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(msgBuf.length, 0)
  const recBuf = Buffer.from(String(receiveId || ''), 'utf8')
  const padded = padPkcs7(Buffer.concat([rnd, lenBuf, msgBuf, recBuf]), 32)
  const cipher = createCipheriv('aes-256-cbc', key, iv)
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64')
}

/**
 * 飞书 / Lark 回调验签：`sha256(timestamp + nonce + encryptKey + rawBody)`。
 * @param {{ encryptKey: string, timestamp: string, nonce: string, rawBody: string, signature: string }} opts
 */
export function verifyFeishuSignature({ encryptKey, timestamp, nonce, rawBody, signature }) {
  const key = String(encryptKey || '')
  const sig = String(signature || '').trim().toLowerCase()
  if (!key || !sig || !timestamp || !nonce) return false
  const digest = createHash('sha256').update(`${timestamp}${nonce}${key}${rawBody}`, 'utf8').digest('hex').toLowerCase()
  return constantTimeEqualText(digest, sig)
}

/**
 * 飞书 / Lark 回调 AES-256-CBC 解密（Key = sha256(encryptKey)，密文前 16 字节为 IV）。
 * @param {{ encryptKey: string, cipherBase64: string }} opts
 */
export function decryptFeishuAes({ encryptKey, cipherBase64 }) {
  const keyStr = String(encryptKey || '')
  if (!keyStr) throw new Error('缺少飞书 Encrypt Key')
  const key = createHash('sha256').update(keyStr, 'utf8').digest()
  const raw = Buffer.from(String(cipherBase64 || '').trim(), 'base64')
  if (raw.length <= 16) throw new Error('飞书密文格式非法')
  const iv = raw.subarray(0, 16)
  const enc = raw.subarray(16)
  const decipher = createDecipheriv('aes-256-cbc', key, iv)
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
}

/**
 * 钉钉 Outgoing Webhook 验签：HMAC-SHA256(secret, "${timestamp}\n${secret}") Base64。
 * @param {{ appSecret: string, timestampMs: string | number, signHeader: string, windowSec?: number, nowMs?: number }} opts
 */
export function verifyDingTalkHmac({ appSecret, timestampMs, signHeader, windowSec = 3600, nowMs = Date.now() }) {
  const secret = String(appSecret || '')
  const sign = String(signHeader || '').trim()
  if (!secret || !sign || !isTimestampFresh(timestampMs, windowSec, nowMs)) return false
  const strToSign = `${timestampMs}\n${secret}`
  const expected = createHmac('sha256', secret).update(strToSign, 'utf8').digest('base64')
  return constantTimeEqualText(expected, sign)
}

/**
 * QQ 官方 Bot Webhook Ed25519 密钥派生（用 botSecret 重复填充为 32 字节种子）。
 * @param {string} botSecret
 */
export function deriveQqBotEd25519Seed(botSecret) {
  let seed = String(botSecret || '')
  if (!seed) throw new Error('缺少 QQ 官方 Bot AppSecret')
  while (Buffer.byteLength(seed, 'utf8') < 32) seed += seed
  return Buffer.from(seed, 'utf8').subarray(0, 32)
}

/**
 * QQ 官方 Bot Webhook Ed25519 验签（同时支持由 AppSecret 派生密钥与签名回调响应生成）。
 * @param {{ botSecret: string, timestamp: string, rawBody: string, signatureHex: string }} opts
 */
export function verifyQqBotEd25519({ botSecret, timestamp, rawBody, signatureHex }) {
  const secret = String(botSecret || '')
  const ts = String(timestamp || '').trim()
  const sigHex = String(signatureHex || '').trim()
  if (!secret || !ts || !sigHex || !/^[0-9a-f]{128}$/i.test(sigHex)) return false
  try {
    const seed = deriveQqBotEd25519Seed(secret)
    const priv = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
    const pub = createPublicKey(priv)
    return cryptoVerify(null, Buffer.from(`${ts}${rawBody}`, 'utf8'), pub, Buffer.from(sigHex, 'hex'))
  } catch {
    return false
  }
}

/**
 * QQ 官方 Bot Webhook 验证回调（op=13）或测试签名生成。
 * @param {{ botSecret: string, timestamp: string, plainToken: string }} opts
 */
export function signQqBotEd25519({ botSecret, timestamp, plainToken }) {
  const seed = deriveQqBotEd25519Seed(botSecret)
  const priv = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: 'der', type: 'pkcs8' })
  return cryptoSign(null, Buffer.from(`${timestamp}${plainToken}`, 'utf8'), priv).toString('hex')
}

/**
 * 校验外部提供 32 字节 hex 公钥时的 Ed25519 签名。
 * @param {{ publicKeyHex: string, message: string | Buffer, signatureHex: string }} opts
 */
export function verifyRawEd25519({ publicKeyHex, message, signatureHex }) {
  const pubHex = String(publicKeyHex || '').trim()
  const sigHex = String(signatureHex || '').trim()
  if (!/^[0-9a-f]{64}$/i.test(pubHex) || !/^[0-9a-f]{128}$/i.test(sigHex)) return false
  try {
    const pub = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(pubHex, 'hex')]),
      format: 'der',
      type: 'spki',
    })
    return cryptoVerify(null, Buffer.isBuffer(message) ? message : Buffer.from(message, 'utf8'), pub, Buffer.from(sigHex, 'hex'))
  } catch {
    return false
  }
}
