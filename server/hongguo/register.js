// 红果匿名设备注册：按 openhongguo SDK 的 protocol/register.go + tt_encrypt.go 语义重写。
// 全程可移植（gzip + SHA512 + AES-CBC + JSON 排序），不依赖 native signer。
import crypto from 'node:crypto'
import zlib from 'node:zlib'

const TT_CONSTANT = Buffer.from('4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58', 'hex')
const TT_PREFIX = Buffer.from('3176c9b6d71579d7e82179c9e7cbde787b54d541bad3b15f2e8fed92293fa25a', 'hex')
const DEFAULT_DEVICE = {
  brand: 'Xiaomi', model: '23127PN0CC', osVersion: '14', osApi: 34,
  build: 'UKQ1.230804.001', resolution: '1200*2670', dpi: 460, channel: 'xiaomi_8662_64'
}
const BOOTSTRAP_ORDER = [
  'display_name','update_version_code','manifest_version_code','app_version_minor','aid','channel',
  'package','app_version','version_code','os','os_version','os_api','device_model','device_brand',
  'device_manufacturer','cpu_abi','language','timezone','access','region','tz_name','tz_offset',
  'cdid','openudid','clientudid','ipv6_list','sim_serial_number','oaid','oaid_may_support','req_id',
  'device_platform','guest_mode','is_system_app','sdk_flavor','device_id','install_id'
]

// uuid(b) 与 Go 一致：安装 v4 版本/变体位，输出标准 8-4-4-4-12 格式。
function uuid(b) {
  const id = Buffer.from(b.subarray(0, 16))
  id[6] = (id[6] & 0x0f) | 0x40
  id[8] = (id[8] & 0x3f) | 0x80
  const h = id.toString('hex')
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`
}

export function newAnonymousProfile(entropy = crypto.randomBytes(72)) {
  const raw = Buffer.from(entropy)
  if (raw.length < 72) throw new Error('需要至少 72 字节熵')
  // OpenUDID 是 8 字节 hex（raw[16:24]），其余是 uuid。
  return {
    cdid: uuid(raw.subarray(0, 16)),
    openudid: raw.subarray(16, 24).toString('hex'),
    clientudid: uuid(raw.subarray(24, 40)),
    oaid: uuid(raw.subarray(40, 56)),
    reqid: uuid(raw.subarray(56, 72)),
    device: { ...DEFAULT_DEVICE }
  }
}

export function userAgent(device = DEFAULT_DEVICE, versionCode = '73932') {
  const d = device || DEFAULT_DEVICE
  return `com.phoenix.read/${versionCode} (Linux; U; Android ${d.osVersion}; zh_CN; ${d.model}; Build/${d.build}; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)`
}

function registerHeader(profile, generatedAtMs) {
  const d = profile.device || DEFAULT_DEVICE
  const oaidIssued = BigInt(generatedAtMs) - 200n
  return {
    display_name: '红果免费短剧', update_version_code: 73932, manifest_version_code: 73932,
    app_version_minor: '7.3.9.32', aid: 8662, channel: d.channel, package: 'com.phoenix.read',
    app_version: '7.3.9.32', version_code: 73932, os: 'Android', os_version: d.osVersion,
    os_api: d.osApi, device_model: d.model, device_brand: d.brand, device_manufacturer: d.brand,
    cpu_abi: 'arm64-v8a', language: 'zh', timezone: 8, access: 'wifi', region: 'CN',
    tz_name: 'Asia/Shanghai', tz_offset: 28800, cdid: profile.cdid, openudid: profile.openudid,
    clientudid: profile.clientudid, ipv6_list: [], sim_serial_number: [],
    // Go json.Marshal 对 map key 排序；这里按字母序排列以逐字节一致。
    oaid: { hw_id_version_code: '0', id: profile.oaid, is_track_limited: 'false', query_times: '1', req_id: profile.oaid, take_ms: '6', time: String(oaidIssued) },
    oaid_may_support: true, req_id: profile.reqid, device_platform: 'android', guest_mode: 0,
    is_system_app: 0, sdk_flavor: 'china', device_id: '0', install_id: '0'
  }
}

function marshalOrdered(header) {
  const keys = BOOTSTRAP_ORDER.filter((k) => k in header)
  Object.keys(header).filter((k) => !keys.includes(k)).sort().forEach((k) => keys.push(k))
  const parts = keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(header[k])}`)
  return `{${parts.join(',')}}`
}

// Go gzip.Header: ModTime=generatedAt.UTC(), OS=255。手动写 10 字节 gzip 头，
// 再用 deflateRaw 生成压缩数据 + CRC32 + 长度。
function gzipWithHeader(data, generatedAtMs) {
  const header = Buffer.alloc(10)
  header[0] = 0x1f; header[1] = 0x8b; header[2] = 8; header[3] = 0
  const mtime = Math.floor(generatedAtMs / 1000) >>> 0
  header.writeUInt32LE(mtime, 4)
  header[8] = 0; header[9] = 255 // XFL=0, OS=255 (unknown)
  const deflated = zlib.deflateRawSync(data)
  const tail = Buffer.alloc(8)
  tail.writeUInt32LE(crc32(data) >>> 0, 0)
  tail.writeUInt32LE(data.length >>> 0, 4)
  return Buffer.concat([header, deflated, tail])
}

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

// TTEncrypt：可移植的 tt-data 信封（74 63 05 10 00 00 + prefix + AES-CBC）。
export function ttEncrypt(input) {
  const prefixHash = crypto.createHash('sha512').update(TT_PREFIX).digest()
  const keyIv = crypto.createHash('sha512').update(Buffer.concat([prefixHash, TT_CONSTANT])).digest()
  const digest = crypto.createHash('sha512').update(input).digest()
  const plain = Buffer.concat([digest, input])
  const pad = 16 - (plain.length % 16)
  const padded = Buffer.concat([plain, Buffer.alloc(pad, pad)])
  const cipher = crypto.createCipheriv('aes-128-cbc', keyIv.subarray(0, 16), keyIv.subarray(16, 32))
  cipher.setAutoPadding(false)
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()])
  return Buffer.concat([Buffer.from([0x74,0x63,0x05,0x10,0x00,0x00]), TT_PREFIX, encrypted])
}

// 构造完整注册请求体（对拍 openhongguo protocol.BuildRegisterBody）。
export function buildRegisterBody(profile, generatedAtMs = Date.now()) {
  const header = registerHeader(profile, generatedAtMs)
  const plain = Buffer.from(`{"magic_tag":"ss_app_log","header":${marshalOrdered(header)},"_gen_time":${JSON.stringify(generatedAtMs)}}`, 'utf8')
  return ttEncrypt(gzipWithHeader(plain, generatedAtMs))
}

export function contentMd5(body) {
  return crypto.createHash('md5').update(body).digest('hex').toUpperCase()
}

// Go 兼容的 gzip（OS=255、mtime=0）：取流 body 必须与 SDK gzipBytes 字节一致。
export function gzipGoCompatible(data) { return gzipWithHeader(data, 0) }

export const __test = { uuid, registerHeader, marshalOrdered, gzipWithHeader, crc32 }

// ---- 注册请求 ------------------------------------------------------------

const REGISTER_HOST = 'log5-applog-lq.fqnovel.com'
const REGISTER_PATH = '/service/2/device_register/'

// 发起匿名设备注册，返回 { deviceId, installId, ttreq, storeRegion, ... }。
// 依赖注入 requestFn(url, {method,headers,body}) -> {status,headers,text}，便于测试。
export async function registerDevice({ requestFn, profile = newAnonymousProfile(), now = Date.now() } = {}) {
  if (!requestFn) throw new Error('registerDevice 需要 requestFn')
  const body = buildRegisterBody(profile, now)
  const url = `https://${REGISTER_HOST}${REGISTER_PATH}?req_id=${encodeURIComponent(profile.reqid)}&tt_data=a`
  const headers = {
    'User-Agent': userAgent(profile.device),
    'Content-Type': 'application/octet-stream;tt-data=a',
    'log-encode-type': 'gzip',
    'sdk-version': '2',
    'passport-sdk-version': '5051452',
    'x-vc-bdturing-sdk-version': '4.0.3.cn',
    'x-ss-dp': '8662',
    'X-SS-STUB': contentMd5(body)
  }
  const reply = await requestFn(url, { method: 'POST', headers, body })
  if (reply.status !== 200 || !reply.text) {
    throw new Error(`红果设备注册失败（HTTP ${reply.status}）`)
  }
  let json
  try { json = JSON.parse(reply.text) } catch { throw new Error('红果设备注册返回非 JSON') }
  const deviceId = String(json?.device_id_str ?? json?.device_id ?? '')
  const installId = String(json?.install_id_str ?? json?.install_id ?? '')
  if (!deviceId || deviceId === '0' || !installId || installId === '0') {
    throw new Error(`红果设备注册未返回有效身份（${json?.description || json?.message || '未知原因'}）`)
  }
  // 从 Set-Cookie 提取 ttreq 等服务端下发的游客票据。
  const setCookie = reply.headers?.['set-cookie']
  const cookies = {}
  for (const line of (Array.isArray(setCookie) ? setCookie : [setCookie].filter(Boolean))) {
    const m = String(line).match(/(?:^|;\s*)(ttreq|store-region|store-region-src)=([^;]*)/g)
    if (m) for (const pair of m) {
      const clean = pair.replace(/^;\s*/, '').trim()
      const at = clean.indexOf('=')
      if (at > 0) cookies[clean.slice(0, at).trim()] = clean.slice(at + 1).trim()
    }
  }
  return {
    deviceId, installId,
    cdid: profile.cdid, openudid: profile.openudid, clientudid: profile.clientudid, oaid: profile.oaid,
    ttreq: cookies['ttreq'] || '', storeRegion: cookies['store-region'] || '', storeRegionSrc: cookies['store-region-src'] || ''
  }
}
