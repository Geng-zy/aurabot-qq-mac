// 零依赖 ISO/IEC 18004 Byte 模式二维码 SVG 编码器（Version 1–10，纠错等级 L）。
// 用于在未提供上游图片 DataURL 时，为 core.qr 会话生成可扫描的 data:image/svg+xml;base64 图像。

/**
 * Version 1–10（ECC L）容量与 RS 分块参数：
 * [总码字, 数据码字, 每块纠错码字, 组1块数, 组1数据码字, 组2块数, 组2数据码字, 校正图形坐标]
 * @type {Array<[number, number, number, number, number, number, number, number[]]>}
 */
const QR_VERSIONS = [
  [26, 19, 7, 1, 19, 0, 0, []],
  [44, 34, 10, 1, 34, 0, 0, [6, 18]],
  [70, 55, 15, 1, 55, 0, 0, [6, 22]],
  [100, 80, 20, 1, 80, 0, 0, [6, 26]],
  [134, 108, 26, 1, 108, 0, 0, [6, 30]],
  [172, 136, 18, 2, 68, 0, 0, [6, 34]],
  [196, 156, 20, 2, 78, 0, 0, [6, 22, 38]],
  [242, 194, 24, 2, 97, 0, 0, [6, 24, 42]],
  [292, 232, 30, 2, 116, 0, 0, [6, 26, 46]],
  [346, 274, 18, 2, 68, 2, 69, [6, 28, 50]],
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x = x & 0x80 ? ((x << 1) ^ 0x11d) & 0xff : (x << 1)
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]
}

/** @param {number} a @param {number} b */
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]])

/** @param {number} degree */
function rsGenerator(degree) {
  let gen = [1]
  for (let i = 0; i < degree; i++) {
    const next = Array.from({ length: gen.length + 1 }, () => 0)
    const factor = GF_EXP[i]
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j]
      next[j + 1] ^= gfMul(gen[j], factor)
    }
    gen = next
  }
  return gen
}

/** @param {number[]} data @param {number} ecLen */
function rsCompute(data, ecLen) {
  const gen = rsGenerator(ecLen)
  const buf = [...data, ...Array.from({ length: ecLen }, () => 0)]
  for (let i = 0; i < data.length; i++) {
    const coef = buf[i]
    if (coef === 0) continue
    for (let j = 0; j < gen.length; j++) {
      buf[i + j] ^= gfMul(gen[j], coef)
    }
  }
  return buf.slice(data.length)
}

/** @param {number} len */
function pickVersion(len) {
  for (let i = 0; i < QR_VERSIONS.length; i++) {
    const v = i + 1
    const dataCap = QR_VERSIONS[i][1]
    const hdrBytes = v < 10 ? 2 : 3
    if (len <= dataCap - hdrBytes) return v
  }
  return 0
}

/** @param {Uint8Array} bytes @param {number} ver */
function buildCodewords(bytes, ver) {
  const [, dataTotal, ecLen, g1Count, g1Size, g2Count, g2Size] = QR_VERSIONS[ver - 1]
  /** @type {number[]} */
  const bits = []
  const pushBits = (/** @type {number} */ val, /** @type {number} */ width) => {
    for (let i = width - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  pushBits(0b0100, 4) // Byte mode
  pushBits(bytes.length, ver < 10 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)
  const capBits = dataTotal * 8
  pushBits(0, Math.min(4, Math.max(0, capBits - bits.length)))
  while (bits.length % 8 !== 0) bits.push(0)
  /** @type {number[]} */
  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]
    data.push(v)
  }
  const pad = [0xec, 0x11]
  for (let idx = 0; data.length < dataTotal; idx++) data.push(pad[idx % 2])

  /** @type {number[][]} */
  const dataBlocks = []
  /** @type {number[][]} */
  const ecBlocks = []
  let off = 0
  for (let i = 0; i < g1Count; i++) {
    const blk = data.slice(off, off + g1Size)
    off += g1Size
    dataBlocks.push(blk)
    ecBlocks.push(rsCompute(blk, ecLen))
  }
  for (let i = 0; i < g2Count; i++) {
    const blk = data.slice(off, off + g2Size)
    off += g2Size
    dataBlocks.push(blk)
    ecBlocks.push(rsCompute(blk, ecLen))
  }

  /** @type {number[]} */
  const interleaved = []
  const maxD = Math.max(g1Size, g2Size)
  for (let i = 0; i < maxD; i++) {
    for (const blk of dataBlocks) if (i < blk.length) interleaved.push(blk[i])
  }
  for (let i = 0; i < ecLen; i++) {
    for (const blk of ecBlocks) interleaved.push(blk[i])
  }
  return interleaved
}

/** @param {number} val @param {number} dataBits @param {number} poly @param {number} mask */
function bchEncode(val, dataBits, poly, mask) {
  let rem = val << (dataBits === 5 ? 10 : 12)
  const polyShift = dataBits === 5 ? 10 : 12
  const totalBits = dataBits === 5 ? 15 : 18
  for (let i = totalBits - 1; i >= polyShift; i--) {
    if ((rem >>> i) & 1) rem ^= poly << (i - polyShift)
  }
  return ((val << polyShift) | rem) ^ mask
}

/** @param {number} maskId @param {number} r @param {number} c */
function maskBit(maskId, r, c) {
  switch (maskId) {
    case 0: return ((r + c) & 1) === 0
    case 1: return (r & 1) === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return ((Math.floor(r / 2) + Math.floor(c / 3)) & 1) === 0
    case 5: return ((r * c) & 1) + ((r * c) % 3) === 0
    case 6: return ((((r * c) & 1) + ((r * c) % 3)) & 1) === 0
    default: return ((((r + c) & 1) + ((r * c) % 3)) & 1) === 0
  }
}

/** @param {Uint8Array[]} grid */
function penaltyScore(grid) {
  const n = grid.length
  let score = 0
  let dark = 0
  for (let r = 0; r < n; r++) {
    let runR = 0
    let lastR = -1
    let runC = 0
    let lastC = -1
    for (let c = 0; c < n; c++) {
      const vr = grid[r][c]
      if (vr) dark++
      if (vr === lastR) runR++
      else { if (runR >= 5) score += 3 + (runR - 5); runR = 1; lastR = vr }
      const vc = grid[c][r]
      if (vc === lastC) runC++
      else { if (runC >= 5) score += 3 + (runC - 5); runC = 1; lastC = vc }
      if (r < n - 1 && c < n - 1 && vr === grid[r][c + 1] && vr === grid[r + 1][c] && vr === grid[r + 1][c + 1]) {
        score += 3
      }
    }
    if (runR >= 5) score += 3 + (runR - 5)
    if (runC >= 5) score += 3 + (runC - 5)
  }
  const finderA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0]
  const finderB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1]
  for (let r = 0; r < n; r++) {
    for (let c = 0; c <= n - 11; c++) {
      let ma1 = true; let mb1 = true; let ma2 = true; let mb2 = true
      for (let k = 0; k < 11; k++) {
        if (grid[r][c + k] !== finderA[k]) ma1 = false
        if (grid[r][c + k] !== finderB[k]) mb1 = false
        if (grid[c + k][r] !== finderA[k]) ma2 = false
        if (grid[c + k][r] !== finderB[k]) mb2 = false
      }
      if (ma1 || mb1) score += 40
      if (ma2 || mb2) score += 40
    }
  }
  const pct = (dark * 100) / (n * n)
  const k = Math.floor(Math.abs(pct - 50) / 5)
  return score + k * 10
}

/**
 * 为文本内容构建二维布尔矩阵（不含四周 quiet zone）。
 * 超出 Version 10 容量（> 271 UTF-8 字节）返回 null。
 * @param {string} text
 * @returns {boolean[][] | null}
 */
export function buildQrMatrix(text) {
  const bytes = Buffer.from(String(text || ''), 'utf8')
  const ver = pickVersion(bytes.length)
  if (!ver) return null
  const n = ver * 4 + 17
  const codewords = buildCodewords(bytes, ver)
  const alignCoords = QR_VERSIONS[ver - 1][7]

  const base = Array.from({ length: n }, () => new Uint8Array(n))
  const reserved = Array.from({ length: n }, () => new Uint8Array(n))
  const setFunc = (/** @type {number} */ r, /** @type {number} */ c, /** @type {number} */ val) => {
    base[r][c] = val
    reserved[r][c] = 1
  }
  const placeFinder = (/** @type {number} */ top, /** @type {number} */ left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= n || c < 0 || c >= n) continue
        const inCore = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const onDark = inCore && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6
          || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        )
        setFunc(r, c, onDark ? 1 : 0)
      }
    }
  }
  placeFinder(0, 0)
  placeFinder(0, n - 7)
  placeFinder(n - 7, 0)

  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0 ? 1 : 0)
    setFunc(i, 6, i % 2 === 0 ? 1 : 0)
  }
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      if (reserved[ar][ac]) continue
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const onDark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunc(ar + dr, ac + dc, onDark ? 1 : 0)
        }
      }
    }
  }
  // 保留格式信息占位（稍后按最佳 mask 填入）与 dark module
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserved[8][i] = 1
    if (!reserved[i][8]) reserved[i][8] = 1
  }
  for (let i = n - 8; i < n; i++) {
    reserved[8][i] = 1
    reserved[i][8] = 1
  }
  setFunc(n - 8, 8, 1)

  if (ver >= 7) {
    const vBits = bchEncode(ver, 6, 0x1f25, 0)
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1
      const a = Math.floor(i / 3)
      const b = n - 11 + (i % 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  // 数据比特按蛇形自右下向上填入未保留区域
  /** @type {number[]} */
  const dataBits = []
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) dataBits.push((cw >>> i) & 1)
  }
  let bitIdx = 0
  let dir = -1
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < n; step++) {
      const r = dir === -1 ? n - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (reserved[r][c]) continue
        base[r][c] = bitIdx < dataBits.length ? dataBits[bitIdx++] : 0
      }
    }
    dir *= -1
  }

  let bestMask = 0
  let bestScore = Infinity
  let bestGrid = base
  for (let mask = 0; mask < 8; mask++) {
    const grid = base.map((row) => new Uint8Array(row))
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!reserved[r][c] && maskBit(mask, r, c)) grid[r][c] ^= 1
      }
    }
    // Format ECC L = 0b01 -> 5-bit (0b01 << 3) | mask
    const fmt = bchEncode((0b01 << 3) | mask, 5, 0x537, 0x5412)
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >>> i) & 1
      if (i < 6) grid[8][i] = bit
      else if (i < 8) grid[8][i + 1] = bit
      else grid[8][n - 15 + i] = bit

      if (i < 8) grid[n - 1 - i][8] = bit
      else if (i === 8) grid[7][8] = bit
      else grid[14 - i][8] = bit
    }
    const sc = penaltyScore(grid)
    if (sc < bestScore) {
      bestScore = sc
      bestMask = mask
      bestGrid = grid
    }
  }
  void bestMask
  return bestGrid.map((row) => Array.from(row, (v) => v === 1))
}

/**
 * 将 URL 或文本编码为自带白底静区的 SVG DataURL；超长时返回空串降级。
 * @param {string} text
 * @returns {string}
 */
export function encodeQrSvgDataUrl(text) {
  const s = String(text || '').trim()
  if (!s) return ''
  const matrix = buildQrMatrix(s)
  if (!matrix) return ''
  const n = matrix.length
  const margin = 4
  const size = n + margin * 2
  /** @type {string[]} */
  const paths = []
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) paths.push(`M${c + margin},${r + margin}h1v1h-1z`)
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#ffffff"/><path d="${paths.join('')}" fill="#0f172a"/></svg>`
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
}
