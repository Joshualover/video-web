// 红果 playback legacy 签名：Argus 551（Simon-64/128 + AES-CBC）与 Ladon（ARX）。
// 按 MyDouyin internal/hg/hgsign 语义重写，用 golden vectors 逐字节对齐。
import crypto from 'node:crypto'
import { sm3Sum, le32, ror64, md5Raw, protoKey, varint, queryValue } from './sign-primitives.js'

// ---- Argus 551 / Ladon（playback legacy）----------------------------------

const ARGUS_SIGN_KEY = Buffer.from('fc78e0a9657a0c748ce51559903ccf03510e51d3cff232d71343e88a321c5304', 'hex')
const ARGUS_AES_KEY = Buffer.from('d31e3718288a1027baab59f146a09a9c', 'hex')
const ARGUS_AES_IV = Buffer.from('ea180a0336ed352fcd24e4d50018ae54', 'hex')
const ARGUS_MASK = Buffer.from([0xf2, 0xf7, 0xfc, 0xff, 0xf2, 0xf7, 0xfc, 0xff])
const ARGUS_TAIL = Buffer.from([0xea, 0xfb, 0x2c, 0xfe, 0x85, 0x68, 0x51, 0x91, 0x54])
const PLAYBACK_LICENSE_ID = '1611921764'

const rol64 = (v, n) => { const k = BigInt(n & 63); return k === 0n ? BigInt.asUintN(64, BigInt(v)) : BigInt.asUintN(64, (BigInt(v) << k) | (BigInt.asUintN(64, BigInt(v)) >> (64n - k))) }
function pkcs7(data) { const pad = 16 - (data.length % 16); return Buffer.concat([Buffer.from(data), Buffer.alloc(pad, pad)]) }
function pbVarint(tag, v) { return Buffer.concat([protoKey(tag, 0), varint(v)]) }
function pbBytes(tag, body) { return Buffer.concat([protoKey(tag, 2), varint(body.length), Buffer.from(body)]) }
function pbString(tag, s) { return pbBytes(tag, Buffer.from(String(s), 'utf8')) }

// Simon-64/128 密钥编排与加密
function simonKeySchedule() {
  const k = new Array(72).fill(0n)
  for (let i = 0; i < 4; i++) k[i] = ARGUS_SIGN_KEY.readBigUInt64LE(i * 8)
  const z = 0x3dc94c3a046d678bn
  for (let i = 4; i < 72; i++) {
    let x = ror64(k[i - 1], 3) ^ k[i - 3]
    x = x ^ ror64(x, 1)
    k[i] = (~k[i - 4]) ^ x ^ ((z >> BigInt((i - 4) % 62)) & 1n) ^ 3n
    k[i] = BigInt.asUintN(64, k[i])
  }
  return k
}
function simonEncrypt(plain) {
  const keys = simonKeySchedule()
  for (let at = 0; at < plain.length; at += 16) {
    let a = plain.readBigUInt64LE(at), b = plain.readBigUInt64LE(at + 8)
    for (const rk of keys) {
      const na = b
      const nb = BigInt.asUintN(64, a ^ ((rol64(b, 1) & rol64(b, 8)) ^ rol64(b, 2) ^ rk))
      a = na; b = nb
    }
    plain.writeBigUInt64LE(a, at); plain.writeBigUInt64LE(b, at + 8)
  }
}

// AES-128-CBC 加密（Node crypto）
function aesCbcEncrypt(data) {
  const cipher = crypto.createCipheriv('aes-128-cbc', ARGUS_AES_KEY, ARGUS_AES_IV)
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(data), cipher.final()])
}

export function argusHeader(query, bodyMD5, ts, nonce, aid, deviceID, installID) {
  const bodyHash = sm3Sum(Buffer.from(bodyMD5))
  const queryBytes = query ? Buffer.from(query) : Buffer.alloc(16)
  const queryHash = sm3Sum(queryBytes)
  const counters = Buffer.concat([pbVarint(1, 1), pbVarint(2, 1), pbVarint(3, 1), pbVarint(7, 0xc792eccc)])
  const device = Buffer.concat([pbString(1, 'NX551J'), pbVarint(2, 8196), pbVarint(4, 0x80e0d800)])
  const bean = Buffer.concat([
    pbVarint(1, 1077940818), pbVarint(2, 2), pbVarint(3, nonce),
    pbString(4, aid), pbString(5, deviceID), pbString(6, PLAYBACK_LICENSE_ID),
    pbString(7, queryValue(query, 'version_name')), pbString(8, 'v04.04.05-ov-android'),
    pbVarint(9, 134744640), pbBytes(10, Buffer.alloc(8)), pbVarint(11, 0), pbVarint(12, BigInt(ts) << 1n),
    pbBytes(13, bodyHash.subarray(0, 6)), pbBytes(14, queryHash.subarray(0, 6)),
    pbBytes(15, counters), pbString(16, installID), pbString(20, 'none'),
    pbVarint(21, 738), pbBytes(23, device), pbVarint(25, 2)
  ])
  const plain = pkcs7(bean)
  simonEncrypt(plain)
  let frame = Buffer.concat([ARGUS_MASK, plain, ARGUS_TAIL])
  for (let i = ARGUS_MASK.length; i < frame.length; i++) frame[i] ^= ARGUS_MASK[i % ARGUS_MASK.length]
  frame = Buffer.from(frame.reverse())
  frame = pkcs7(Buffer.concat([frame, Buffer.from([0x61, 0x6f])]))
  frame = aesCbcEncrypt(frame)
  return Buffer.concat([Buffer.from([0xf2, 0x81]), frame]).toString('base64')
}

export function ladonHeader(ts, nonce, aid) {
  const seed = le32(nonce)
  const digest = md5Raw(Buffer.concat([seed, Buffer.from(aid)]))
  const hexKey = Buffer.from(digest.toString('hex'), 'ascii')
  let k = hexKey.readBigUInt64LE(0)
  const pending = [hexKey.readBigUInt64LE(8), hexKey.readBigUInt64LE(16), hexKey.readBigUInt64LE(24)]
  const keys = []
  for (let i = 0; i < 34; i++) {
    keys.push(k)
    const x = BigInt.asUintN(64, (ror64(pending[0], 8) + k) ^ BigInt(i))
    pending[0] = pending[1]; pending[1] = pending[2]; pending[2] = x
    k = BigInt.asUintN(64, x ^ rol64(k, 3))
  }
  const plain = pkcs7(Buffer.from(`${ts}-${PLAYBACK_LICENSE_ID}-${aid}`))
  for (let at = 0; at < plain.length; at += 16) {
    let a = plain.readBigUInt64LE(at), b = plain.readBigUInt64LE(at + 8)
    for (const rk of keys) {
      const nb = BigInt.asUintN(64, rk ^ (a + ror64(b, 8)))
      const na = BigInt.asUintN(64, nb ^ rol64(a, 3))
      a = na; b = nb
    }
    plain.writeBigUInt64LE(a, at); plain.writeBigUInt64LE(b, at + 8)
  }
  return Buffer.concat([seed, plain]).toString('base64')
}

