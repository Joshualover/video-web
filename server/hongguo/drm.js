// 红果 CENC 内容密钥派生：按 openhongguo internal/drm/spade.go 语义用纯 JS 重写。
// 播放响应里每条流带 encrypt_info.spade_a（wrapped key），解出 AES-128 hex key 后
// 交给 ffmpeg -decryption_key <hex> 解密 cenc-aes-ctr 加密的 bytevc 流。
import crypto from 'node:crypto'

function hexDigit(c) {
  if (c >= 0x30 && c <= 0x39) return c - 0x30
  if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10
  if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10
  return -1
}
function bits8(v) { let n = 0; while (v) { v &= v - 1; n++ } return n }
function popcount(v) { return bits8(v & 255) + bits8((v >>> 8) & 255) + bits8((v >>> 16) & 255) + bits8((v >>> 24) & 255) }

// 播放器字节置换：v2（app_v2/web_v2）先相邻交换，再做滚动异或/减法。
function scramble(buf, v2) {
  if (v2) {
    const last = buf.length - 1
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const t = buf[i]; buf[i] = buf[i + 1]; buf[i + 1] = t
      if (i === last - 2) break
    }
  }
  let prev = 0x55, cur = 0xfa
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]
    // Go: term := -byte(0x15 + popcount(i))，byte 溢出回绕后按 8 位无符号参与运算
    const term = (-(0x15 + popcount(i))) & 255
    if (i % 2 === 0) {
      buf[i] = v2 ? (((cur ^ b) - prev + term) & 255) : ((term + (cur ^ b)) & 255)
      cur = b
    } else {
      buf[i] = v2 ? (((prev ^ b) - prev + term) & 255) : ((term + (prev ^ b)) & 255)
      prev = b
    }
  }
}

/** 从 base64 spade_a 恢复 AES 内容密钥，返回 { hex, version }。 */
export function deriveKey(spadeA) {
  const raw = Buffer.from(String(spadeA || '').trim(), 'base64')
  if (raw.length < 4) throw new Error('drm: key material too short')
  const marker = (raw[0] ^ raw[1] ^ raw[2]) & 255
  const prefixLen = marker - 0x30
  if (prefixLen < 1 || prefixLen > raw.length) throw new Error('drm: bad marker')
  const outLen = raw.length - marker + 0x2f
  if (outLen < 2 || 1 + outLen > raw.length) throw new Error('drm: bad length')
  const buf = Buffer.from(raw.subarray(1, 1 + outLen))

  const tail = raw.length - prefixLen
  if (tail - 2 < 0 || tail > raw.length) throw new Error('drm: bad tail')
  const b16 = raw[tail - 2], b14 = raw[tail - 1]
  const tag = Buffer.alloc(prefixLen)
  for (let i = 0; i < prefixLen; i++) {
    if (i + tail >= raw.length) throw new Error('drm: bad tag window')
    tag[i] = (b14 ^ b16 ^ raw[i + tail]) & 255
  }
  const tagText = tag.toString('latin1')
  scramble(buf, tagText.startsWith('app_v2') || tagText.startsWith('web_v2'))

  const versionLen = hexDigit(buf[0])
  if (versionLen < 1 || versionLen >= outLen) throw new Error('drm: bad version length')
  const keyLen = outLen - versionLen
  const hexKey = buf.subarray(1, keyLen).toString('latin1')
  if (!hexKey || hexKey.length % 2) throw new Error('drm: bad key length')
  for (let i = 0; i < hexKey.length; i++) {
    if (hexDigit(hexKey.charCodeAt(i)) < 0) throw new Error('drm: bad hex digit')
  }
  return { hex: hexKey.toLowerCase(), version: buf.subarray(keyLen).toString('latin1') }
}

export const __test = { hexDigit, popcount, scramble }
