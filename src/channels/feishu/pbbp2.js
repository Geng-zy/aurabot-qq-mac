// 零依赖飞书 PBBP2（Protocol Buffer Binary Protocol v2）长连接二进制帧编解码。
// 字段编号严格遵循飞书 pbbp2.proto：
// Frame: 1=SeqID(uint64), 2=LogID(uint64), 3=service(int32), 4=method(int32: 0=CONTROL, 1=DATA),
//        5=headers(repeated Header), 6=payloadEncoding(string), 7=payloadType(string), 8=payload(bytes), 9=LogIDNew(string)
// Header: 1=key(string), 2=value(string)

/** @param {number | bigint} val */
function encodeVarint(val) {
  let n = BigInt(val)
  /** @type {number[]} */
  const out = []
  while (n >= 0x80n) {
    out.push(Number(n & 0x7fn) | 0x80)
    n >>= 7n
  }
  out.push(Number(n))
  return Buffer.from(out)
}

/** @param {Buffer} buf @param {number} offset */
function readVarint(buf, offset) {
  let val = 0n
  let shift = 0n
  let pos = offset
  while (pos < buf.length) {
    const b = buf[pos++]
    val |= BigInt(b & 0x7f) << shift
    if ((b & 0x80) === 0) return { val, next: pos }
    shift += 7n
    if (shift > 63n) throw new Error('PBBP2 varint 溢出')
  }
  throw new Error('PBBP2 varint 截断')
}

/** @param {number} field @param {Buffer} bytes */
function encodeBytesField(field, bytes) {
  if (!bytes || !bytes.length) return Buffer.alloc(0)
  return Buffer.concat([encodeVarint((field << 3) | 2), encodeVarint(bytes.length), bytes])
}

/** @param {number} field @param {string} str */
function encodeStringField(field, str) {
  if (!str) return Buffer.alloc(0)
  return encodeBytesField(field, Buffer.from(str, 'utf8'))
}

/** @param {number} field @param {number | bigint} num */
function encodeVarintField(field, num) {
  return Buffer.concat([encodeVarint((field << 3) | 0), encodeVarint(num)])
}

/** @param {Buffer} buf */
function decodeHeaders(buf) {
  let pos = 0
  let key = ''
  let value = ''
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = Number(tag.val >> 3n)
    const wire = Number(tag.val & 7n)
    if (wire === 2) {
      const len = readVarint(buf, pos)
      const end = len.next + Number(len.val)
      if (end > buf.length) throw new Error('PBBP2 Header 长度越界')
      const slice = buf.subarray(len.next, end).toString('utf8')
      if (field === 1) key = slice
      else if (field === 2) value = slice
      pos = end
    } else if (wire === 0) {
      pos = readVarint(buf, pos).next
    } else {
      break
    }
  }
  return { key, value }
}

/**
 * 编码飞书 PBBP2 二进制 Frame。
 * @param {{
 *   seqId?: number | bigint,
 *   logId?: number | bigint,
 *   service?: number,
 *   method?: number,
 *   headers?: Array<{ key: string, value: string }>,
 *   payloadEncoding?: string,
 *   payloadType?: string,
 *   payload?: Buffer | Uint8Array | string,
 *   logIdNew?: string,
 * }} frame
 * @returns {Buffer}
 */
export function encodePbbp2Frame(frame) {
  /** @type {Buffer[]} */
  const parts = []
  if (frame.seqId !== undefined) parts.push(encodeVarintField(1, frame.seqId))
  if (frame.logId !== undefined) parts.push(encodeVarintField(2, frame.logId))
  if (frame.service !== undefined) parts.push(encodeVarintField(3, frame.service))
  if (frame.method !== undefined) parts.push(encodeVarintField(4, frame.method))
  for (const h of frame.headers || []) {
    const hb = Buffer.concat([encodeStringField(1, String(h.key || '')), encodeStringField(2, String(h.value || ''))])
    parts.push(encodeBytesField(5, hb))
  }
  if (frame.payloadEncoding) parts.push(encodeStringField(6, frame.payloadEncoding))
  if (frame.payloadType) parts.push(encodeStringField(7, frame.payloadType))
  if (frame.payload !== undefined) {
    const pBuf = Buffer.isBuffer(frame.payload)
      ? frame.payload
      : typeof frame.payload === 'string'
        ? Buffer.from(frame.payload, 'utf8')
        : Buffer.from(frame.payload)
    if (pBuf.length) parts.push(encodeBytesField(8, pBuf))
  }
  if (frame.logIdNew) parts.push(encodeStringField(9, frame.logIdNew))
  return Buffer.concat(parts)
}

/**
 * 解码飞书 PBBP2 二进制 Frame。
 * @param {Buffer | Uint8Array} raw
 */
export function decodePbbp2Frame(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
  /** @type {Array<{ key: string, value: string }>} */
  const headers = []
  const out = {
    seqId: 0n,
    logId: 0n,
    service: 0,
    method: 0,
    headers,
    payloadEncoding: '',
    payloadType: '',
    payload: /** @type {Buffer} */ (Buffer.alloc(0)),
    logIdNew: '',
  }
  let pos = 0
  while (pos < buf.length) {
    const tag = readVarint(buf, pos)
    pos = tag.next
    const field = Number(tag.val >> 3n)
    const wire = Number(tag.val & 7n)
    if (wire === 0) {
      const v = readVarint(buf, pos)
      pos = v.next
      if (field === 1) out.seqId = v.val
      else if (field === 2) out.logId = v.val
      else if (field === 3) out.service = Number(BigInt.asIntN(32, v.val))
      else if (field === 4) out.method = Number(BigInt.asIntN(32, v.val))
    } else if (wire === 2) {
      const len = readVarint(buf, pos)
      const end = len.next + Number(len.val)
      if (end > buf.length) throw new Error('PBBP2 字段长度越界')
      const slice = buf.subarray(len.next, end)
      pos = end
      if (field === 5) headers.push(decodeHeaders(slice))
      else if (field === 6) out.payloadEncoding = slice.toString('utf8')
      else if (field === 7) out.payloadType = slice.toString('utf8')
      else if (field === 8) out.payload = slice
      else if (field === 9) out.logIdNew = slice.toString('utf8')
    } else if (wire === 5) {
      pos += 4
    } else if (wire === 1) {
      pos += 8
    } else {
      throw new Error(`不支持的 PBBP2 wire type: ${wire}`)
    }
  }
  return out
}
