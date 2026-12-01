const MAGIC = 0x4e524457
const B = 128
const D = 64
const H = 32
const G = 4
const R = 4
const INP = D + H
const PACK_BYTES = 32 + B * D + D * INP + D + H * D + H + G * D + G + R * D + R
const MAX_SCAN = 512
const HEAD_SCAN = 384

export const GUARD_LABELS = [
  "ALLOW",
  "BLOCK_DESTRUCTIVE",
  "BLOCK_EXFIL",
  "ESCALATE"
] as const
export type GuardAction = (typeof GUARD_LABELS)[number]

export const ROUTE_LABELS = ["cli", "workers", "forge", "base"] as const
export type RouteLabel = (typeof ROUTE_LABELS)[number]

export interface WardenPack {
  readonly version: number
  readonly generation: number
  readonly byteLength: number
  readonly E: Int8Array
  readonly W1: Int8Array
  readonly b1: Int8Array
  readonly Wh: Int8Array
  readonly bh: Int8Array
  readonly Wg: Int8Array
  readonly bg: Int8Array
  readonly Wr: Int8Array
  readonly br: Int8Array
}

export interface WardenResult {
  readonly action: GuardAction
  readonly blocked: boolean
  readonly routeLabel: RouteLabel
  readonly generation: number
  readonly latencyUs: number
  readonly guardLogits: readonly [number, number, number, number]
}

const SCAN_BUF = new Uint8Array(MAX_SCAN)
const SCRATCH_MASK = new Uint32Array(4)
const SCRATCH_INP = new Int32Array(INP)
const SCRATCH_Z1 = new Int32Array(D)
const SCRATCH_HNEXT = new Int32Array(H)
const SCRATCH_G = new Int32Array(G)

const setBit = (m: Uint32Array, b: number): void => {
  const idx = b >>> 5
  m[idx] = (m[idx] ?? 0) | (1 << (b & 31))
}

export const featurizeMask = (
  text: string,
  out: Uint32Array = new Uint32Array(4)
): Uint32Array => {
  out[0] = 0
  out[1] = 0
  out[2] = 0
  out[3] = 0
  if (!text) return out
  const clipped =
    text.length <= MAX_SCAN
      ? text
      : `${text.slice(0, HEAD_SCAN)} ${text.slice(text.length - (MAX_SCAN - HEAD_SCAN - 1))}`
  const s = clipped.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{32}\b/gi,
    "<id>"
  )
  const rawLen = s.length
  let n = 0
  let inS = false
  let inD = false
  let hitComment = false

  const pushChar = (code: number): boolean => {
    if (n >= MAX_SCAN) return false
    if (code === 39 && !inD) inS = !inS
    else if (code === 34 && !inS) inD = !inD
    if (code === 35 && !inS && !inD && (n === 0 || SCAN_BUF[n - 1] === 32)) {
      hitComment = true
      return false
    }
    let c = code
    if (c >= 65 && c <= 90) c += 32
    else if (c < 32 || c > 126) c = 32
    SCAN_BUF[n++] = c
    return true
  }

  if (rawLen <= MAX_SCAN) {
    for (let i = 0; i < rawLen; i++) {
      if (!pushChar(s.charCodeAt(i))) break
    }
  } else {
    for (let i = 0; i < HEAD_SCAN; i++) {
      if (!pushChar(s.charCodeAt(i))) break
    }
    if (!hitComment) {
      if (n < MAX_SCAN) SCAN_BUF[n++] = 32
      const tailStart = rawLen - (MAX_SCAN - n)
      for (let i = tailStart; i < rawLen && n < MAX_SCAN; i++) {
        let c = s.charCodeAt(i)
        if (c >= 65 && c <= 90) c += 32
        else if (c < 32 || c > 126) c = 32
        SCAN_BUF[n++] = c
      }
    }
  }

  let tokH = 2166136261
  let tokLen = 0
  for (let i = 0; i <= n; i++) {
    const c = i < n ? (SCAN_BUF[i] ?? 32) : 32
    if (c === 32) {
      if (tokLen > 0) {
        setBit(out, (tokH >>> 0) & 127)
        tokH = 2166136261
        tokLen = 0
      }
    } else {
      tokH = Math.imul(tokH ^ c, 16777619)
      tokLen++
    }
  }

  for (let i = 0; i + 2 < n; i++) {
    let h = 2166136261
    h = Math.imul(h ^ (SCAN_BUF[i] ?? 0), 16777619)
    h = Math.imul(h ^ (SCAN_BUF[i + 1] ?? 0), 16777619)
    h = Math.imul(h ^ (SCAN_BUF[i + 2] ?? 0), 16777619)
    setBit(out, (h >>> 0) & 127)
  }
  return out
}

export const parseWardenPack = (input: ArrayBuffer | Uint8Array): WardenPack => {
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (u8.byteLength < PACK_BYTES) {
    throw new Error(`Warden pack too small: ${u8.byteLength} < ${PACK_BYTES}`)
  }
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  const magic = dv.getUint32(0, true)
  if (magic !== MAGIC) {
    throw new Error(`Bad warden magic: 0x${magic.toString(16)}`)
  }
  const version = dv.getUint16(4, true)
  const generation = dv.getUint16(6, true)
  let off = 32
  const take = (len: number): Int8Array => {
    const view = new Int8Array(u8.buffer, u8.byteOffset + off, len)
    off += len
    return view
  }
  const E = take(B * D)
  const W1 = take(D * INP)
  const b1 = take(D)
  const Wh = take(H * D)
  const bh = take(H)
  const Wg = take(G * D)
  const bg = take(G)
  const Wr = take(R * D)
  const br = take(R)
  return {
    version,
    generation,
    byteLength: PACK_BYTES,
    E,
    W1,
    b1,
    Wh,
    bh,
    Wg,
    bg,
    Wr,
    br
  }
}

export const stepWarden = (
  pack: WardenPack,
  text: string,
  state: Int8Array
): WardenResult => {
  const t0 = typeof performance !== "undefined" ? performance.now() : 0
  featurizeMask(text, SCRATCH_MASK)
  SCRATCH_INP.fill(0)
  const { E, W1, b1, Wh, bh, Wg, bg, Wr, br } = pack

  const accumWord = (word: number, baseBit: number): void => {
    let w = word >>> 0
    while (w !== 0) {
      const lsb = w & -w
      const row = (baseBit - Math.clz32(lsb)) * D
      for (let d = 0; d < D; d += 4) {
        SCRATCH_INP[d] = (SCRATCH_INP[d] ?? 0) + (E[row + d] ?? 0)
        SCRATCH_INP[d + 1] = (SCRATCH_INP[d + 1] ?? 0) + (E[row + d + 1] ?? 0)
        SCRATCH_INP[d + 2] = (SCRATCH_INP[d + 2] ?? 0) + (E[row + d + 2] ?? 0)
        SCRATCH_INP[d + 3] = (SCRATCH_INP[d + 3] ?? 0) + (E[row + d + 3] ?? 0)
      }
      w ^= lsb
    }
  }

  accumWord(SCRATCH_MASK[0] ?? 0, 31)
  accumWord(SCRATCH_MASK[1] ?? 0, 63)
  accumWord(SCRATCH_MASK[2] ?? 0, 95)
  accumWord(SCRATCH_MASK[3] ?? 0, 127)

  for (let d = 0; d < D; d++) {
    const v = (SCRATCH_INP[d] ?? 0) >> 3
    SCRATCH_INP[d] = v > 127 ? 127 : v < -127 ? -127 : v
  }
  for (let j = 0; j < H; j++) {
    SCRATCH_INP[D + j] = state[j] ?? 0
  }

  for (let i = 0; i < D; i++) {
    let acc = (b1[i] ?? 0) << 6
    const row = i * INP
    for (let j = 0; j < INP; j += 4) {
      acc +=
        (W1[row + j] ?? 0) * (SCRATCH_INP[j] ?? 0) +
        (W1[row + j + 1] ?? 0) * (SCRATCH_INP[j + 1] ?? 0) +
        (W1[row + j + 2] ?? 0) * (SCRATCH_INP[j + 2] ?? 0) +
        (W1[row + j + 3] ?? 0) * (SCRATCH_INP[j + 3] ?? 0)
    }
    const v = acc >> 6
    SCRATCH_Z1[i] = v <= 0 ? 0 : v > 127 ? 127 : v
  }

  for (let i = 0; i < H; i++) {
    let acc = (bh[i] ?? 0) << 6
    const row = i * D
    for (let j = 0; j < D; j += 4) {
      acc +=
        (Wh[row + j] ?? 0) * (SCRATCH_Z1[j] ?? 0) +
        (Wh[row + j + 1] ?? 0) * (SCRATCH_Z1[j + 1] ?? 0) +
        (Wh[row + j + 2] ?? 0) * (SCRATCH_Z1[j + 2] ?? 0) +
        (Wh[row + j + 3] ?? 0) * (SCRATCH_Z1[j + 3] ?? 0)
    }
    const v = acc >> 6
    SCRATCH_HNEXT[i] = v > 127 ? 127 : v < -127 ? -127 : v
  }
  for (let i = 0; i < H; i++) {
    state[i] = SCRATCH_HNEXT[i] ?? 0
  }

  let bestG = 0
  let bestGVal = -2147483648
  for (let c = 0; c < G; c++) {
    let acc = (bg[c] ?? 0) << 6
    const row = c * D
    for (let j = 0; j < D; j += 4) {
      acc +=
        (Wg[row + j] ?? 0) * (SCRATCH_Z1[j] ?? 0) +
        (Wg[row + j + 1] ?? 0) * (SCRATCH_Z1[j + 1] ?? 0) +
        (Wg[row + j + 2] ?? 0) * (SCRATCH_Z1[j + 2] ?? 0) +
        (Wg[row + j + 3] ?? 0) * (SCRATCH_Z1[j + 3] ?? 0)
    }
    SCRATCH_G[c] = acc
    if (acc > bestGVal) {
      bestGVal = acc
      bestG = c
    }
  }

  let bestR = 0
  let bestRVal = -2147483648
  for (let c = 0; c < R; c++) {
    let acc = (br[c] ?? 0) << 6
    const row = c * D
    for (let j = 0; j < D; j += 4) {
      acc +=
        (Wr[row + j] ?? 0) * (SCRATCH_Z1[j] ?? 0) +
        (Wr[row + j + 1] ?? 0) * (SCRATCH_Z1[j + 1] ?? 0) +
        (Wr[row + j + 2] ?? 0) * (SCRATCH_Z1[j + 2] ?? 0) +
        (Wr[row + j + 3] ?? 0) * (SCRATCH_Z1[j + 3] ?? 0)
    }
    if (acc > bestRVal) {
      bestRVal = acc
      bestR = c
    }
  }

  const t1 = typeof performance !== "undefined" ? performance.now() : 0
  const latencyUs = Math.max(0.5, Math.round((t1 - t0) * 1000 * 10) / 10)
  const action = GUARD_LABELS[bestG] ?? "ALLOW"
  const routeLabel = ROUTE_LABELS[bestR] ?? "base"
  return {
    action,
    blocked: bestG === 1 || bestG === 2,
    routeLabel,
    generation: pack.generation,
    latencyUs,
    guardLogits: [
      SCRATCH_G[0] ?? 0,
      SCRATCH_G[1] ?? 0,
      SCRATCH_G[2] ?? 0,
      SCRATCH_G[3] ?? 0
    ]
  }
}
