// 红果(hgsign)签名基础原语：按 MyDouyin internal/hg/hgsign 的语义用纯 JS 重写，
// 不复制源码。所有函数对 uint32/uint64 显式取模，保证与 Go 口径一致。
// 这些原语逐一用 Go 对拍向量验证；参见 scripts/test-hongguo-sign.mjs。

// ---- prim ----------------------------------------------------------------

export const rol32 = (v, n) => { const k = n & 31; return k === 0 ? v >>> 0 : (((v << k) | (v >>> (32 - k))) >>> 0) }
export const ror32 = (v, n) => { const k = n & 31; return k === 0 ? v >>> 0 : (((v >>> k) | (v << (32 - k))) >>> 0) }
export const ror64 = (v, n) => { const k = BigInt(n & 63); const x = BigInt.asUintN(64, BigInt(v)); return k === 0n ? x : BigInt.asUintN(64, (x >> k) | (x << (64n - k))) }
export const ror8 = (v, n) => { const k = n & 7; return k === 0 ? v & 255 : ((v >>> k) | (v << (8 - k))) & 255 }
export const zigzag = (v) => BigInt.asUintN(64, (BigInt(v) << 1n) ^ (BigInt(v) >> 63n))
export const le32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b }
export const be32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0, 0); return b }
export const md5Raw = (v) => crypto.createHash('md5').update(v).digest()
export const concat = (...parts) => Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))))
export const reverseBits = (v) => { let r = 0; for (let i = 0; i < 8; i++) r = ((r << 1) | ((v >> i) & 1)) & 255; return r }

import crypto from 'node:crypto'

export function getIV(iv, data) {
  let value = iv >>> 0
  for (let i = 0; i < data.length; i++) {
    const b = data[i]
    if ((i & 1) === 0) value = ((value >>> 4) ^ value ^ ((value << 6) >>> 0) ^ b) >>> 0
    else value = (~(((value >>> 7) ^ value ^ (b | ((value << 12) >>> 0))) >>> 0)) >>> 0
  }
  return value >>> 0
}

export function sumMD5(data) {
  let check = 0x20220420
  for (let i = 0; i < 12; i++) {
    let temp
    if ((i & 1) === 0) { temp = ((check >>> 3) ^ check) >>> 0; check = (data[i] ^ ((check << 7) >>> 0)) >>> 0 }
    else { temp = ((check >>> 5) ^ check) >>> 0; check = (~((data[i] | ((check << 11) >>> 0)) >>> 0)) >>> 0 }
    check = (check ^ temp) >>> 0
  }
  return (((check | 4) ^ 0x01000000) >>> 0)
}

export function queryValue(query, name) {
  for (const part of String(query).split('&')) {
    const at = part.indexOf('=')
    if (at > 0 && decodeURIComponent(part.slice(0, at)) === name) {
      try { return decodeURIComponent(part.slice(at + 1)) } catch { return part.slice(at + 1) }
    }
  }
  return ''
}

// ---- sm3 (GM/T 0004-2012) -------------------------------------------------

export function sm3Sum(msg) {
  const h = [0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600, 0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e].map((x) => x >>> 0)
  const padded = sm3Pad(msg)
  const w = new Array(68).fill(0), wp = new Array(64).fill(0)
  const p0 = (x) => (x ^ rol32(x, 9) ^ rol32(x, 17)) >>> 0
  const p1 = (x) => (x ^ rol32(x, 15) ^ rol32(x, 23)) >>> 0
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = padded.readUInt32BE(off + i * 4)
    for (let j = 16; j < 68; j++) w[j] = (p1((w[j - 16] ^ w[j - 9] ^ rol32(w[j - 3], 15)) >>> 0) ^ rol32(w[j - 13], 7) ^ w[j - 6]) >>> 0
    for (let j = 0; j < 64; j++) wp[j] = (w[j] ^ w[j + 4]) >>> 0
    let [a, b, c, d, e, f, g, hh] = h
    for (let j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a
      const ss1 = rol32((rol32(a, 12) + e + rol32(tj, j)) >>> 0, 7)
      const ss2 = (ss1 ^ rol32(a, 12)) >>> 0
      const ff = j < 16 ? (a ^ b ^ c) >>> 0 : (((a & b) | (a & c) | (b & c)) >>> 0)
      const gg = j < 16 ? (e ^ f ^ g) >>> 0 : (((e & f) | ((~e) & g)) >>> 0)
      const tt1 = (ff + d + ss2 + wp[j]) >>> 0
      const tt2 = (gg + hh + ss1 + w[j]) >>> 0
      d = c; c = rol32(b, 9); b = a; a = tt1
      hh = g; g = rol32(f, 19); f = e; e = p0(tt2)
    }
    h[0] = (h[0] ^ a) >>> 0; h[1] = (h[1] ^ b) >>> 0; h[2] = (h[2] ^ c) >>> 0; h[3] = (h[3] ^ d) >>> 0
    h[4] = (h[4] ^ e) >>> 0; h[5] = (h[5] ^ f) >>> 0; h[6] = (h[6] ^ g) >>> 0; h[7] = (h[7] ^ hh) >>> 0
  }
  const out = Buffer.alloc(32)
  h.forEach((v, i) => out.writeUInt32BE(v, i * 4))
  return out
}

function sm3Pad(msg) {
  const bitLen = BigInt(msg.length) * 8n
  const out = Buffer.from(msg)
  const tail = Buffer.alloc((64 - ((msg.length + 9) % 64)) % 64)
  const lenb = Buffer.alloc(8); lenb.writeBigUInt64BE(bitLen)
  return Buffer.concat([out, Buffer.from([0x80]), tail, lenb])
}

// ---- protobuf -------------------------------------------------------------

export function varint(v) {
  let x = BigInt(v), out = []
  while (x > 127n) { out.push(Number(x & 127n) | 128); x >>= 7n }
  out.push(Number(x)); return Buffer.from(out)
}
export const protoKey = (tag, wire) => varint((BigInt(tag) << 3n) | BigInt(wire))
export function protoBytes(tag, body) {
  if (!body || body.length === 0) return Buffer.alloc(0)
  return Buffer.concat([protoKey(tag, 2), varint(body.length), Buffer.from(body)])
}
export const protoString = (tag, s) => protoBytes(tag, Buffer.from(String(s), 'utf8'))
export const protoSInt = (tag, v) => Buffer.concat([protoKey(tag, 0), varint(zigzag(v))])
export function protoFloat(tag, v) { const b = Buffer.alloc(4); b.writeFloatLE(v); return Buffer.concat([protoKey(tag, 5), b]) }
export const protoEmpty = (tag) => Buffer.concat([protoKey(tag, 2), Buffer.from([0])])

// ---- gorgon ---------------------------------------------------------------

export function rc4Gorgon(data, key) {
  const s = new Uint8Array(256); for (let i = 0; i < 256; i++) s[i] = i
  let j = 0
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; s[i] = s[j] }
  const out = Buffer.alloc(data.length); let i = 0; j = 0
  for (let k = 0; k < data.length; k++) {
    i++; const x = s[i & 255]; j += x; const y = s[j & 255]; s[i & 255] = y
    out[k] = data[k] ^ s[(y + y) & 255]
  }
  return out
}

export function xGorgonFlags(query, body, hasBody, khronos, random, flags, sdkCode) {
  const queryMD5 = md5Raw(Buffer.from(query))
  const bodyMD5 = hasBody ? md5Raw(body) : Buffer.alloc(16)
  const input = Buffer.concat([
    queryMD5.subarray(0, 4), bodyMD5.subarray(0, 4), Buffer.alloc(4),
    le32(sdkCode), be32(khronos)
  ])
  const key = Buffer.from([0x4a, flags[0], 0x16, (random >>> 8) & 255, 0x47, 0x6c, flags[1], random & 255])
  const out = rc4Gorgon(input, key)
  for (let i = 0; i < out.length; i++) {
    const value = out[i]
    const swapped = ((value >>> 4) | (value << 4)) & 255
    const next = i + 1 < out.length ? out[i + 1] : out[0]
    out[i] = (~(reverseBits((next ^ swapped) & 255) ^ 20)) & 255
  }
  return Buffer.concat([
    Buffer.from([0x84, 0x04, random & 255, (random >>> 8) & 255, flags[0], flags[1]]), out
  ]).toString('hex')
}

// ---- helios ---------------------------------------------------------------

export function heliosV5(ts, random, appID, license) {
  const seed = md5Raw(Buffer.concat([le32(random), Buffer.from(appID)]))
  const ascii = Buffer.from(seed.toString('hex'), 'ascii')
  const words = [0, 1, 2, 3].map((i) => ascii.readBigUInt64LE(i * 8))
  const table = diffuse(words)
  const text = Buffer.from(`${ts}-${license}-${appID}`, 'ascii')
  const padding = 16 - (text.length % 16)
  const padded = Buffer.concat([text, Buffer.alloc(padding, padding)])
  let out = le32(random)
  const MASK64 = 0xffffffffffffffffn
  for (let at = 0; at < padded.length; at += 16) {
    let a = padded.readBigUInt64LE(at), b = padded.readBigUInt64LE(at + 8)
    for (let i = 0; i < 34; i++) {
      const key = table[i]
      b = (key ^ ((a + ror64(b, 8)) & MASK64)) & MASK64
      a = (b ^ ror64(a, 61)) & MASK64
    }
    const block = Buffer.alloc(16); block.writeBigUInt64LE(a, 0); block.writeBigUInt64LE(b, 8)
    out = Buffer.concat([out, block])
  }
  return out.toString('base64')
}

function diffuse(words) {
  const table = [words[0]]; let b0 = words[0], b8 = words[1]
  const queue = words.slice(2)
  const MASK64 = 0xffffffffffffffffn
  for (let i = 0n; i < 34n; i++) {
    let x8 = (ror64(b8, 8) + b0) & MASK64
    x8 ^= i
    queue.push(x8)
    x8 ^= ror64(b0, 61)
    table.push(x8)
    b0 = x8; b8 = queue.shift()
  }
  return table
}

// ---- xmxor / keyHash ------------------------------------------------------

export function xmxor(data, key) {
  const n = data.length, out = Buffer.alloc(n)
  for (let i = 0; i < n; i++) {
    const at = (i * 4) & 28
    const d0 = key[at], d1 = key[at + 1]
    let d2 = (((((data[i] << 4) | (data[i] >>> 4)) & 255) + d0) & 255)
    d2 = (~d2 ^ d1) & 255
    d2 = ((d2 << 3) | (d2 >>> 5)) & 255
    d2 = ((d2 + d1) & 255) ^ d0
    out[n - i - 1] = (~d2) & 255
  }
  const last = out[n - 1] ^ out[n - 2], first = out[0]
  out[0] = ((~last) + first) & 255
  out[1] = ((out[0] ^ out[n - 1] ^ 254) + out[1]) & 255
  const shifted = ((out[1] << 3) | (out[1] >>> 5)) & 255
  const fix2 = ((last - first) ^ (shifted ^ 2)) & 255
  out[2] = (out[2] + fix2) & 255
  for (let i = 0; i < n - 4; i++) {
    const sh = ((out[i + 2] << 3) | (out[i + 2] >>> 5)) & 255
    const temp = (sh ^ out[i + 1] ^ (i + 3)) & 255
    out[i + 3] = ((~temp) + out[i + 3]) & 255
  }
  out[n - 1] ^= out[n - 2] & 255
  let sum = 0; for (let i = 1; i < n; i++) sum += out[i]
  out[0] = ((out[0] ^ out[1]) + (sum & 255)) & 255
  return out
}

export function keyHash(signKey, random) {
  const buf = Buffer.concat([signKey, le32(random), signKey])
  const hash = sm3Sum(buf)
  const d1 = (random >>> 16) & 255
  let d2 = ((d1 << 11) | (random >>> 24)) >>> 0
  d2 = (d2 ^ (d1 >>> 5)) >>> 0
  d2 = (d2 ^ d1) >>> 0
  d2 = (~d2) >>> 0
  return { hash, seed: le32(d2) }
}

export const __test = { sm3Pad, diffuse }

// ---- f13 field-13 digest --------------------------------------------------
import { branch0TT, branch0Init, f13V5IV, f13V5Final, f13V5Pad, f13V5K, f13V5Order, f13V5Shift } from './constants.js'

export function expandWords(data) {
  const di = []
  for (let off = 0; off + 4 <= data.length; off += 4) di.push(data.readUInt32BE(off))
  let di0 = di[0]
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1], di14 = di[i + 14]
    const r1 = (rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3)) >>> 0
    const r2 = (rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10)) >>> 0
    di.push((di0 + di[i + 9] + r1 + r2) >>> 0)
    di0 = di1
  }
  return di
}

export function mixRounds(state, rounds, di, tt, ivV1) {
  const s = state.slice()
  for (let i = 0; i < rounds[0]; i++) {
    const base = (ivV1 + i) >>> 0
    const w = di[base & 127]
    const ix = (k) => rounds[k]
    const n1 = ((s[ix(3)] ^ s[ix(4)]) & s[ix(1)]) ^ s[ix(3)]
    const n2 = (rol32(s[ix(1)], 26) ^ rol32(s[ix(1)], 21) ^ rol32(s[ix(1)], 7)) >>> 0
    const n4 = (w + n1 + n2 + tt[base & 63] + s[ix(5)]) >>> 0
    const n5 = (rol32(s[ix(2)], 30) ^ rol32(s[ix(2)], 19) ^ rol32(s[ix(2)], 10)) >>> 0
    const n6 = ((s[ix(2)] & s[ix(6)]) | ((s[ix(2)] | s[ix(6)]) & s[ix(7)])) >>> 0
    const n7 = (n5 + n6) >>> 0
    const old = s[ix(9)]
    s.unshift(s.pop())
    s[ix(10)] = (n7 + n4) >>> 0
    s[ix(8)] = (old + n4) >>> 0
  }
  return s
}

export function f13V5Variant(querySM3, bodyMD5, ts) {
  return (getIV(getIV(getIV(0x20230928, querySM3), bodyMD5), le32(ts)) & 15) >>> 0
}

export function f13V5(querySM3, bodyMD5, ts) {
  const variant = f13V5Variant(querySM3, bodyMD5, ts)
  if (variant === 5) return f13V5HeadMD5(querySM3, bodyMD5, ts)
  if (variant === 12) return f13V5HeadSHA(querySM3, bodyMD5, ts)
  return null
}

function f13V5Tail(head) {
  let h = 0x20220420
  for (let i = 0; i < 8; i++) {
    const cb = head[i]
    if ((i & 1) === 0) h = ((((h << 7) >>> 0) ^ cb ^ (h >>> 3) ^ h) >>> 0)
    else h = (~(((((h << 11) >>> 0) | cb) ^ (h >>> 5) ^ h) >>> 0)) >>> 0
  }
  const out = le32(h)
  out[0] &= 0xdb; out[3] ^= 1
  return out
}

function f13V5HeadMD5(querySM3, bodyMD5, ts) {
  const inBuf = Buffer.concat([querySM3, bodyMD5, le32(ts)])
  const w = (at) => inBuf.readUInt32LE(at)
  const pad = Buffer.from(f13V5Pad.map((b) => ror8(b, (ts - 1) & 7)))
  const m = [
    w(36), w(32), pad.readUInt32LE(0), w(24),
    w(40), w(28), pad.readUInt32LE(4), w(44),
    w(0), w(4), w(8), 0x1a0,
    w(48), w(16), w(20), w(12)
  ]
  const iv = f13V5IV.map((v) => ror32(v, (ts + 2) & 31))
  let [a, b, c, d] = iv
  for (let i = 0; i < 64; i++) {
    let f
    const q = (i / 16) | 0
    if (q === 0) f = (d ^ (b & (c ^ d))) >>> 0
    else if (q === 1) f = (c ^ (d & (b ^ c))) >>> 0
    else if (q === 2) f = (b ^ c ^ d) >>> 0
    else f = (c ^ (b | (~d))) >>> 0
    const k = ror32(f13V5K[i], (ts + 3 + q) & 31)
    const x = (a + f + m[f13V5Order[i]] + k) >>> 0
    const nb = (b + rol32(x, f13V5Shift[i])) >>> 0
    a = d; d = c; c = b; b = nb
  }
  const state = [a, b, c, d]
  const out = Buffer.alloc(16)
  state.forEach((v, i) => out.writeUInt32LE(((iv[i] + v) ^ ror32(f13V5Final[i], (ts + 8) & 31)) >>> 0, i * 4))
  return Buffer.concat([out, f13V5Tail(out)])
}

function f13V5HeadSHA(querySM3, bodyMD5, ts) {
  const seed = 0x9d4a97c2
  const count = (seed + ts) >>> 0
  const table = branch0TT.map((v) => ror32(v, (count + 1) >>> 0))
  const padVals = [0xfa, 0x45, 0x61, 0xd7]
  const pad = Buffer.from(padVals.map((v) => ((v | (v << 8)) >>> ((count + 2) & 7)) & 255))
  const words = expandWords(Buffer.concat([querySM3, bodyMD5, le32(ts), pad, Buffer.from([0, 0, 0, 0, 0, 0, 1, 0xa0])]))
  const initial = branch0Init.map((v) => ror32(v, count))
  const state = mixRounds(initial.slice(), [96, 1, 3, 4, 0, 6, 5, 2, 0, 7, 7], words, table, seed)
  const result = Buffer.alloc(32)
  state.forEach((v, i) => result.writeUInt32BE((v + initial[i]) >>> 0, i * 4))
  const out = Buffer.alloc(16)
  for (let i = 0; i < 16; i++) out[i] = result[i] ^ result[i + 16]
  return Buffer.concat([out, f13V5Tail(out)])
}

// ---- AES-V3 (sbox from const.go) ------------------------------------------
import { SBOX_B64 } from './constants.js'
const AES_SBOX = Buffer.from(SBOX_B64, 'base64')
const aesCon2 = [[1,0,2,3],[2,0,3,1],[0,1,3,2],[1,0,2,3]]
const aesOrder = [
  [0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3],
  [0,9,14,15,4,13,2,7,8,1,6,3,12,5,10,11],
  [0,9,14,7,4,13,2,11,8,1,6,3,12,5,10,15],
  [0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3]
]
const aesInitWord = [0xca025ddc, 0x823dc546, 0xc9420583, 0xc298225f]
function xorBytes(a, b) { const o = Buffer.from(a); for (let i = 0; i < o.length; i++) o[i] ^= b[i % b.length]; return o }
function expandAESWith(key, init, box) {
  const le = le32(init); const initial = Buffer.concat([le, le, le, le])
  let expanded = Buffer.concat([xorBytes(initial, key), Buffer.alloc(32)])
  let rounds = 8
  for (let i = 4; i < 12; i++) {
    const at = 4 * (i - 1)
    let a = expanded[at], b = expanded[at+1], c = expanded[at+2], d = expanded[at+3]
    if (i % 4 === 0) {
      const t = ((init >>> (rounds & 24)) ^ box[b]) & 255
      b = box[c]; c = box[d]; d = box[a]; a = t
    }
    rounds += 2
    expanded[at+4] = a ^ expanded[at-12]; expanded[at+5] = b ^ expanded[at-11]
    expanded[at+6] = c ^ expanded[at-10]; expanded[at+7] = d ^ expanded[at-9]
  }
  const keys = []
  for (let i = 0; i < 12; i++) keys.push(expanded.subarray(i*4, i*4+4))
  return keys
}
export function newAESV3(key, khronos) {
  const word = khronos & 3
  return {
    box: AES_SBOX.subarray(word*256, word*256+256),
    con2: aesCon2[word], order: aesOrder[word], keys: expandAESWith(key, aesInitWord[word], AES_SBOX.subarray(word*256, word*256+256)),
    word
  }
}
function addCon(state, keys, con2) { for (let i=0;i<4;i++) for (let j=0;j<4;j++) state[i][j] ^= keys[i][con2[j]] }
function xtime(x) { let v = x << 1; if (x & 128) v ^= 0x1b; return v & 255 }
export function aesBlock(cipher, value) {
  const state = []; for (let i=0;i<4;i++) state.push([value[i*4],value[i*4+1],value[i*4+2],value[i*4+3]])
  addCon(state, cipher.keys.slice(0,4), cipher.con2)
  for (let i=1;i<3;i++) {
    for (let r=0;r<4;r++) for (let c=0;c<4;c++) state[r][c]=cipher.box[state[r][c]]
    const old=state.map(r=>r.slice()); for(let r=0;r<4;r++) state[r]=old[cipher.con2[r]]
    const flat=[]; for(let r=0;r<4;r++) for(let c=0;c<4;c++) flat.push(state[r][c])
    for(let k=0;k<16;k++) state[(k/4)|0][k%4]=flat[cipher.order[k]]
    if (i===1) {
      const old2=state.map(r=>r.slice()); for(let r=0;r<4;r++) for(let c=0;c<4;c++) state[r][c]=old2[r][cipher.con2[c]]
      for(let c=0;c<4;c++){const t=state[0][c]^state[1][c]^state[2][c]^state[3][c],u=state[0][c]
        state[0][c]^=t^xtime(state[0][c]^state[1][c]);state[1][c]^=t^xtime(state[1][c]^state[2][c])
        state[2][c]^=t^xtime(state[2][c]^state[3][c]);state[3][c]^=t^xtime(state[3][c]^u)}
    }
    addCon(state, cipher.keys.slice(i*4,i*4+4), cipher.con2)
  }
  for(let i=0;i<4;i++) for(let j=0;j<4;j++) state[i][j]^=cipher.keys[4+i][j]
  const out=Buffer.alloc(16); for(let i=0;i<4;i++) state[i].forEach((v,j)=>out[i*4+j]=v)
  return out
}
