// TikTok X-Bogus：按 MyDouyin internal/sign/tiktok 的语义用纯 JS 重写。
// 输入 query 是不含 X-Bogus 的查询串，ts 为 Unix 秒；ts=0 时取当前时间。
import crypto from 'node:crypto'

const ALPHABET = 'Dkdpgh4ZKsQB80/Mfvw36XI1R25-WUAlEi7NLboqYTOPuzmFjJnryx9HVGcaStCe'
const CANVAS = 536919696

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export function doubleMd5(input) {
  return crypto.createHash('md5').update(crypto.createHash('md5').update(input).digest()).digest()
}

// 参考实现的 RC4 下标按 uint8 回绕；这里全部显式取模，保证 Node/浏览器口径一致。
export function rc4(key, data) {
  const box = new Uint8Array(256)
  for (let i = 0; i < 256; i += 1) box[i] = i
  let j = 0
  for (let i = 0; i < 256; i += 1) {
    j = (j + box[i] + key[i % key.length]) >>> 0 & 0xff
    const tmp = box[i]
    box[i] = box[j]
    box[j] = tmp
  }
  const out = Buffer.alloc(data.length)
  let i = 0
  j = 0
  for (let k = 0; k < data.length; k += 1) {
    i = (i + 1) & 0xff
    j = (j + box[i]) & 0xff
    const tmp = box[i]
    box[i] = box[j]
    box[j] = tmp
    out[k] = data[k] ^ box[(box[i] + box[j]) & 0xff]
  }
  return out
}

export function signXBogus(query, userAgent = DEFAULT_UA, ts = 0) {
  const timestamp = ts || Math.floor(Date.now() / 1000)
  const unsignedTimestamp = timestamp >>> 0
  const queryHash = doubleMd5(Buffer.from(String(query), 'utf8'))
  const bodyHash = doubleMd5(Buffer.alloc(0))
  const uaEncrypted = rc4(Buffer.from([0, 1, 14]), Buffer.from(String(userAgent), 'utf8'))
  const uaHash = crypto.createHash('md5').update(uaEncrypted.toString('base64')).digest()

  const payload = Buffer.alloc(19)
  payload[0] = 64
  payload[1] = 0
  payload[2] = 1
  payload[3] = 14
  payload[4] = queryHash[14]
  payload[5] = queryHash[15]
  payload[6] = bodyHash[14]
  payload[7] = bodyHash[15]
  payload[8] = uaHash[14]
  payload[9] = uaHash[15]
  payload.writeUInt32BE(unsignedTimestamp, 10)
  payload.writeUInt32BE(CANVAS, 14)
  let checksum = 0
  for (let i = 0; i < 18; i += 1) checksum ^= payload[i]
  payload[18] = checksum

  const encoded = rc4(Buffer.from([0xff]), payload)
  const raw = Buffer.alloc(21)
  raw[0] = 2
  raw[1] = 0xff
  encoded.copy(raw, 2)
  let out = ''
  for (let i = 0; i < raw.length; i += 3) {
    const value = (raw[i] << 16) | (raw[i + 1] << 8) | raw[i + 2]
    out += ALPHABET[(value >>> 18) & 63]
    out += ALPHABET[(value >>> 12) & 63]
    out += ALPHABET[(value >>> 6) & 63]
    out += ALPHABET[value & 63]
  }
  return out
}
