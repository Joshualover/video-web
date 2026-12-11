// 抖音 web 接口的 a_bogus 签名：按公开算法语义重写的纯 JS 实现。
//
// 参考的是 MyDouyin 的 internal/sign（Apache-2.0），那份又源自 Evil0ctal 的
// Douyin_TikTok_Download_API（同样 Apache-2.0）。这里只复刻算法，不引入 Go 运行时：
// SM3(GB/T 32905) → 定长字段置换 → 噪声展开 → 变体 RC4 → 自定义字母表 base64。
//
// 签名里的随机字节只用于「看起来像浏览器」，不参与服务端校验的可复现部分；
// 测试时可通过 randomInt 注入确定性序列。
import crypto from 'node:crypto'

const SALT = 'dhzx'
const PAYLOAD_KEY = 0xd3
const PAGE_ID = 6241
const AID = 6383
const FORTNIGHT_EPOCH = 1_721_836_800_000
const BROWSER_INFO = '1920|947|1920|1032|1920|1032|1920|1080|Win32'
const ALPHABET_S3 = 'ckdp1h4ZKsUB80/Mfvw36XIgR25+WQAlEi7NLboqYTOPuzmFjJnryx9HVGDaStCe'
const ALPHABET_S4 = 'Dkdpgh2ZmsQB80/MfvV36XI1R45-WUAlEixNLwoqYTOPuzKFjJnry79HbGcaStCe'
const NOISE_MASKS = [0x91, 0x42, 0x2c]
const DATA_MASKS = [0x6e, 0xbd, 0xd3]
const FIELD_ORDER = [
  34, 44, 56, 61, 73, 29, 70, 45, 35, 49, 38, 66, 51, 68, 28, 48, 64, 47, 30, 71,
  26, 55, 31, 69, 59, 40, 62, 63, 27, 72, 41, 74, 57, 52, 42, 39, 33, 67, 53, 43,
  65, 46, 36, 24, 60, 32, 79, 80, 84, 85
]

const rotl = (x, n) => (((x << n) | (x >>> (32 - n))) >>> 0)

// SM3：Go 标准库没有，自建一份。输入/输出都是原始字节（不是 hex 字符串）。
export function sm3(input) {
  const msg = input instanceof Uint8Array ? input : Buffer.from(input, 'utf8')
  const padded = Buffer.alloc(Math.ceil((msg.length + 9) / 64) * 64)
  msg.copy?.(padded, 0) ?? padded.set(msg, 0)
  padded[msg.length] = 0x80
  padded.writeBigUInt64BE(BigInt(msg.length) * 8n, padded.length - 8)

  const state = [
    0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
    0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e
  ]
  const w = new Array(68).fill(0)
  const p1 = (x) => (x ^ rotl(x, 15) ^ rotl(x, 23)) >>> 0
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = padded.readUInt32BE(off + i * 4)
    for (let j = 16; j < 68; j++) {
      w[j] = (p1((w[j - 16] ^ w[j - 9] ^ rotl(w[j - 3], 15)) >>> 0) ^ rotl(w[j - 13], 7) ^ w[j - 6]) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = state
    for (let j = 0; j < 64; j++) {
      let t = 0x79cc4519
      let ff = (a ^ b ^ c) >>> 0
      let gg = (e ^ f ^ g) >>> 0
      if (j >= 16) {
        t = 0x7a879d8a
        ff = ((a & b) | (a & c) | (b & c)) >>> 0
        gg = ((e & f) | (~e & g)) >>> 0
      }
      const ss1 = rotl((rotl(a, 12) + e + rotl(t, j % 32)) >>> 0, 7)
      const ss2 = (ss1 ^ rotl(a, 12)) >>> 0
      const tt1 = (ff + d + ss2 + (w[j] ^ w[j + 4])) >>> 0
      const tt2 = (gg + h + ss1 + w[j]) >>> 0
      d = c
      c = rotl(b, 9)
      b = a
      a = tt1
      h = g
      g = rotl(f, 19)
      f = e
      e = (tt2 ^ rotl(tt2, 9) ^ rotl(tt2, 17)) >>> 0
    }
    const next = [a, b, c, d, e, f, g, h]
    for (let i = 0; i < 8; i++) state[i] = (state[i] ^ next[i]) >>> 0
  }
  const out = Buffer.alloc(32)
  state.forEach((v, i) => out.writeUInt32BE(v, i * 4))
  return out
}

export function digestTwice(text) {
  return sm3(sm3(text + SALT))
}

// SDK 按 UTF-16 单元算长度：> U+00FF 的单元写入两个大端字节。
export function jsBytes(text) {
  const out = []
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit & 0xff00) out.push(unit >> 8)
    out.push(unit & 0xff)
  }
  return out
}

function canaryOf(digest, sentinel, offset, fallback) {
  for (let i = offset; i < digest.length; i++) if (digest[i] !== sentinel) return digest[i]
  return fallback
}

function itoa(n) {
  return String(Math.trunc(n))
}

function le(fields, first, value, count) {
  for (let i = 0; i < count; i++) fields[first + i] = Math.floor(value / 256 ** i) % 256
}

// 50 个标量字段，L 编号与 SDK 的变换表一一对应。
export function fields(query, body, now, userAgent, browserInfo = BROWSER_INFO) {
  const qd = digestTwice(query)
  const bd = digestTwice(body)
  // UA 先按 SDK 的 UTF-16 口径取字节、过一遍变体 RC4 与自定义 base64，再做 SM3
  const uaSeed = rc4(Buffer.from([0, 1, 14]), Buffer.from(jsBytes(userAgent.trim())))
  const uaDigest = sm3(Buffer.from(b64(uaSeed, ALPHABET_S3), 'utf8'))

  const f = new Array(86).fill(0)
  f[24] = 41
  f[26] = Math.floor((now - FORTNIGHT_EPOCH) / (1000 * 60 * 60 * 24 * 14)) % 256
  f[27] = 6
  f[28] = 3
  f[35] = 1
  f[36] = 0
  f[38] = 0x21
  f[39] = 0
  f[66] = 3
  const info = Buffer.from(jsBytes(browserInfo))
  f[79] = info.length
  f[80] = info.length >> 8
  const tail = Buffer.from(jsBytes(itoa((now + 3) & 0xff) + ','))
  f[84] = tail.length
  f[85] = tail.length >> 8

  le(f, 29, now, 6)
  le(f, 44, 14, 4)
  le(f, 40, 0, 4)
  le(f, 60, now - 1, 6)
  le(f, 67, PAGE_ID, 4)
  le(f, 71, AID, 4)

  const chain = (d, slots, i0, i1, canary) => {
    f[slots[0]] = d[i0]
    f[slots[1]] = d[i1]
    f[slots[2]] = canaryOf(d, canary[1], canary[0], canary[2])
  }
  chain(qd, [48, 49, 51], 9, 18, [3, 11, 12])
  chain(bd, [52, 53, 55], 10, 19, [4, 8, 9])
  chain(uaDigest, [56, 57, 59], 11, 21, [5, 12, 13])
  return f
}

// SDK 的 RC4：S 盒倒序初始化，密钥编排带乘法。
export function rc4(key, data) {
  const box = new Array(256)
  for (let i = 0; i < 256; i++) box[255 - i] = i
  let j = 0
  for (let i = 0; i < 256; i++) {
    j = (j * box[i] + j + key[i % key.length]) % 256
    ;[box[i], box[j]] = [box[j], box[i]]
  }
  const out = Buffer.alloc(data.length)
  let i = 0
  j = 0
  for (let n = 0; n < data.length; n++) {
    i = (i + 1) % 256
    j = (j + box[i]) % 256
    ;[box[i], box[j]] = [box[j], box[i]]
    out[n] = data[n] ^ box[(box[i] + box[j]) % 256]
  }
  return out
}

export function b64(data, alphabet = ALPHABET_S4) {
  let out = ''
  for (let off = 0; off < data.length; off += 3) {
    const size = Math.min(3, data.length - off)
    const v = (data[off] << 16) | ((data[off + 1] || 0) << 8) | (data[off + 2] || 0)
    const shifts = [18, 12, 6, 0]
    for (let i = 0; i <= size; i++) out += alphabet[(v >>> shifts[i]) & 0x3f]
  }
  while (out.length % 4) out += '='
  return out
}

function maskPair(a, b, low, high, randomInt) {
  const noise = randomInt(65535)
  if (low < 0) low = noise & 0xff
  if (high < 0) high = (noise >> 8) & 0xff
  return [
    (low & 0xaa) | (a & 0x55),
    (low & 0x55) | (a & 0xaa),
    (high & 0xaa) | (b & 0x55),
    (high & 0x55) | (b & 0xaa)
  ]
}

function expandNoise(body, randomInt) {
  const out = []
  for (let off = 0; off < body.length; off += 3) {
    const group = body.slice(off, off + 3)
    if (group.length < 3) {
      out.push(group[0])
      if (group.length > 1 && group[1] !== 0) out.push(group[1])
      continue
    }
    const noise = randomInt(1000) & 0xff
    for (let i = 0; i < 3; i++) out.push((noise & NOISE_MASKS[i]) | (group[i] & DATA_MASKS[i]))
    out.push((group[0] & NOISE_MASKS[0]) | (group[1] & NOISE_MASKS[1]) | (group[2] & NOISE_MASKS[2]))
  }
  return out
}

// query 为已拼好但不含 a_bogus 的查询串，body 为 POST 表单体（GET 传空串）。
export function signAbogus(query, body = '', options = {}) {
  const now = options.now ?? Date.now()
  const userAgent = options.userAgent || DEFAULT_UA
  const browserInfo = options.browserInfo || BROWSER_INFO
  const randomInt = options.randomInt || ((max) => crypto.randomInt(max))
  const f = fields(query, body, now, userAgent, browserInfo)

  const version = maskPair(1, 0, -1, -1, randomInt)
  let noise = randomInt(240)
  if (noise > 109) noise += (noise % 2) + 1
  version.push(...maskPair(1, 0, noise & 0xff, (randomInt(255) & 0x4d) | 0xb2, randomInt))

  let checksum = 0
  for (const b of version) checksum ^= b
  const plain = []
  for (const n of FIELD_ORDER) {
    checksum ^= f[n]
    plain.push(f[n])
  }
  plain.push(...jsBytes(browserInfo), ...jsBytes(itoa((now + 3) & 0xff) + ','), checksum)

  const header = maskPair(3, 82, -1, randomInt(40), randomInt)
  const sealed = rc4(Buffer.from([PAYLOAD_KEY]), Buffer.from([...version, ...expandNoise(plain, randomInt)]))
  return b64(Buffer.from([...header, ...sealed]))
}

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
