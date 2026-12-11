// 红果(hgsign)签名组装层：medusa v5 / 设备环境 / request 入口。
// 按 MyDouyin internal/hg/hgsign 的语义用纯 JS 重写，逐层与 Go 对拍向量对齐。
import crypto from 'node:crypto'
import { argusHeader, ladonHeader } from './sign-playback.js'
import {
  rol32, ror32, ror64, le32, be32, md5Raw, concat, getIV, queryValue,
  sm3Sum, varint, protoKey, protoBytes, protoString, protoSInt, protoFloat, protoEmpty,
  xGorgonFlags, heliosV5, xmxor, keyHash, f13V5, f13V5Variant,
  newAESV3, aesBlock
} from './sign-primitives.js'
import {
  medusaSignKey, medusaAESKey, medusaAESIV,
  playbackV5Magic, playbackV5SignKey, playbackV5Sbox
} from './constants.js'

const APP_ID = '8662'
const PLAYBACK_LICENSE = '646637794'
const MEDUSA_SDK_VERSION = 'v04.10.03-ml-android'
const MEDUSA_SDK_CODE = 0x040a0300
const MEDUSA_ENV_VERSION = 'v04.10.03.04-bugfix'
const MEDUSA_PACKED_HEAD = 0xca
const MEDUSA_DEVICE_STATUS = 369
const MEDUSA_EMULATOR_STATUS = 377
const NOT_SET = '!notset!'
const UNSET_INT = -999999
const NO_PERM = '!noperm!'
const NO_PERM_INT = -888888
const MEDUSA_INSTALL_ANCHOR = 1795440816000

const EMULATOR_FLAGS = Buffer.from([0x08, 0, 0, 0, 0, 0, 0, 0])
const DEVICE_FLAGS = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0])
const hex = (s) => Buffer.from(s, 'hex')
const MEDUSA_SIGN_KEY = hex(medusaSignKey)

export const DEFAULT_UA =
  'Mozilla/5.0 (Linux; Android 14; 23127PN0CC Build/UKQ1.230917.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36'

// ---- medusa 环境 ----------------------------------------------------------

export function defaultMedusaEnv(launchMillis = Date.now()) {
  return {
    pid: 4321, ppid: 1234, launchMillis,
    clock18: 766353820, clock19: 16, clock20: -1072050540,
    channel: 'xiaomi_8662_64',
    unH: 2398682137, sts: 27, fkd: 1963693275, pd: 1442983616,
    lp: '2|520830913092|521433182354|2078052786776|1081701896',
    fl: '0|0|2523408538|2586339478|997724116|0|0|0|0|606600138',
    status: MEDUSA_DEVICE_STATUS, device: null
  }
}

function envFlags(env) { return env.device ? DEVICE_FLAGS : EMULATOR_FLAGS }

// 请求描述的"设备"：query 里带 device_type 时用真机布局，否则模拟器布局。
function medusaDeviceOf(query, deviceID) {
  const model = queryValue(query, 'device_type')
  if (!model) return null
  const h = crypto.createHash('sha256').update(`medusa-device\0${deviceID}`).digest()
  const pick = (i, n) => (h.readUInt32LE(i * 4) % n)
  const storageArr = [106.83, 108.57, 229.36, 233.91, 487.62]
  const memArr = [5.37, 7.42, 11.18, 15.07]
  const storage = storageArr[pick(0, 5)] + pick(1, 400) / 1000
  const memory = memArr[pick(2, 4)] + pick(3, 90) / 1000
  const day = 24 * 60 * 60 * 1000
  return {
    appVersion: queryValue(query, 'version_name'),
    model, brand: queryValue(query, 'device_brand'), osVersion: queryValue(query, 'os_version'),
    installMillis: MEDUSA_INSTALL_ANCHOR - day - pick(4, 20 * day),
    storageGB: storage, storageFreeGB: storage * (0.25 + pick(5, 500) / 1000),
    memoryGB: memory, memoryFreeGB: 0.35 + pick(6, 900) / 1000
  }
}

let medusaCounterVal = 0
function nextMedusaCount() {
  if (!medusaCounterVal) medusaCounterVal = 20 + (Date.now() % 100)
  return ++medusaCounterVal
}

// ---- medusa message -------------------------------------------------------

function medusaV5Message(inp, deviceID, env, rnd, flags) {
  const ts = inp.ts
  const unset = 694367
  let counters = Buffer.concat([
    protoSInt(1, unset), protoSInt(2, unset), protoSInt(3, unset), protoSInt(5, unset)
  ])
  let appVersion = Buffer.alloc(0)
  if (env.device) {
    counters = Buffer.concat([
      protoSInt(1, nextMedusaCount()), protoSInt(2, 5), protoSInt(3, unset), protoSInt(5, unset)
    ])
    appVersion = protoString(7, env.device.appVersion)
  }
  return Buffer.concat([
    protoBytes(1, hex(playbackV5Magic)),
    protoSInt(2, 5),
    protoSInt(3, rnd.message),
    protoString(4, APP_ID),
    protoString(5, deviceID),
    protoString(6, PLAYBACK_LICENSE),
    appVersion,
    protoString(8, MEDUSA_SDK_VERSION),
    protoSInt(9, MEDUSA_SDK_CODE),
    protoBytes(10, flags),
    protoSInt(12, ts),
    protoBytes(13, inp.digest),
    protoBytes(14, inp.querySM3.subarray(0, 6)),
    protoBytes(15, counters),
    protoSInt(17, ts),
    protoString(20, 'none'),
    protoSInt(21, env.status),
    protoBytes(23, medusaV5Env(ts, deviceID, env, rnd)),
    protoString(24, medusaV5JSON(env))
  ])
}

function medusaV5Env(ts, deviceID, env, rnd) {
  if (env.device) {
    let uptime = ts - Math.floor(env.launchMillis / 1000)
    if (uptime < 1) uptime = 1
    const version = env.device.appVersion || NOT_SET
    return Buffer.concat([
      protoSInt(1, uptime),
      protoString(6, MEDUSA_ENV_VERSION),
      protoSInt(7, env.pid),
      protoString(8, env.channel),
      protoBytes(12, medusaV5DeviceBlock(deviceID, env, ts * 1000 + (rnd.message % 1000))),
      protoEmpty(13),
      protoString(14, version),
      protoSInt(15, env.ppid),
      protoSInt(18, ts + env.clock18),
      protoSInt(19, ts + env.clock19),
      protoSInt(20, ts + env.clock20)
    ])
  }
  return Buffer.concat([
    protoString(6, MEDUSA_ENV_VERSION),
    protoSInt(7, env.pid),
    protoString(8, env.channel),
    protoBytes(12, medusaV5Device(deviceID, env)),
    protoEmpty(13),
    protoString(14, NOT_SET),
    protoSInt(15, env.ppid),
    protoSInt(18, ts + env.clock18),
    protoSInt(19, ts + env.clock19),
    protoSInt(20, ts + env.clock20)
  ])
}

function medusaV5Device(deviceID, env) {
  const parts = [protoSInt(1, 1), protoString(3, APP_ID), protoString(4, deviceID)]
  for (let tag = 5; tag <= 40; tag++) {
    if (tag === 5 || tag === 6 || (tag >= 11 && tag <= 13) || tag === 15 || tag === 22 || (tag >= 30 && tag <= 37)) {
      parts.push(protoString(tag, NOT_SET))
    } else if ((tag >= 7 && tag <= 10) || tag === 14 || (tag >= 23 && tag <= 25) || tag === 27 || tag === 29 || tag === 38) {
      parts.push(protoSInt(tag, UNSET_INT))
    } else if (tag >= 16 && tag <= 21) {
      parts.push(protoFloat(tag, UNSET_INT))
    } else if (tag === 26 || tag === 28 || tag === 40) {
      parts.push(protoSInt(tag, env.launchMillis))
    }
  }
  return Buffer.concat(parts)
}

function medusaV5DeviceBlock(deviceID, env, nowMillis) {
  const d = env.device
  const str = (tag, s) => protoString(tag, s || NOT_SET)
  return Buffer.concat([
    protoSInt(1, 1), protoString(3, APP_ID), protoString(4, deviceID),
    protoString(5, NOT_SET), protoString(6, NO_PERM),
    protoSInt(7, NO_PERM_INT), protoSInt(8, NO_PERM_INT), protoSInt(9, 2), protoSInt(10, NO_PERM_INT),
    protoString(11, NOT_SET), protoString(12, 'Asia/Shanghai,8'), protoString(13, 'zh_CN'), protoSInt(14, 8),
    protoFloat(16, d.storageGB), protoFloat(17, d.storageFreeGB), protoFloat(18, d.memoryGB), protoFloat(19, d.memoryFreeGB),
    protoFloat(20, d.storageGB * 2), protoFloat(21, d.storageFreeGB * 2),
    str(22, d.osVersion), protoSInt(23, 60), protoSInt(24, 10),
    protoSInt(25, d.installMillis), protoSInt(26, env.launchMillis + 540), protoSInt(27, d.installMillis),
    protoSInt(28, nowMillis), protoSInt(29, 1),
    str(30, d.model), str(31, d.brand), protoString(32, NOT_SET), protoString(33, NOT_SET), protoString(34, NOT_SET),
    str(35, d.brand), protoString(36, NOT_SET), protoSInt(38, 3), protoSInt(40, env.launchMillis)
  ])
}

function medusaV5JSON(env) {
  return `{"cmr":16777216,"cmr2":16777216,"un_h":${env.unH},"vpn":0,"sts":${env.sts},"kd":0,"fkd":${env.fkd},"pd":${env.pd},"lp":${JSON.stringify(env.lp)},"fl":${JSON.stringify(env.fl)},"dyn":"","do":0,"tk":true}`
}

// ---- playback v5 AES（x-medusa 封装用）-----------------------------------

const PV5_SBOX_HEX = Buffer.from(playbackV5Sbox, 'hex')
const PV5_CON2 = [[2,0,3,1],[1,3,2,0],[3,2,1,0],[2,3,1,0]]
const PV5_ORDER = [
  [0,9,14,15,4,13,2,7,8,1,6,3,12,5,10,11],
  [0,9,14,11,4,13,2,3,8,1,6,15,12,5,10,7],
  [0,9,14,3,4,13,2,15,8,1,6,11,12,5,10,7],
  [0,9,14,15,4,13,2,3,8,1,6,11,12,5,10,7]
]
const PV5_INIT = [0xbbb5de72, 0xd4638d5b, 0x92a5f73b, 0x89f8a1c9]
function expandAESWith(key, init, box) {
  const le = le32(init); const initial = Buffer.concat([le, le, le, le])
  const xored = Buffer.from(initial); for (let i = 0; i < xored.length; i++) xored[i] ^= key[i % key.length]
  const expanded = Buffer.concat([xored, Buffer.alloc(32)])
  let rounds = 8
  for (let i = 4; i < 12; i++) {
    const at = 4 * (i - 1)
    let a = expanded[at], b = expanded[at+1], c = expanded[at+2], d = expanded[at+3]
    if (i % 4 === 0) {
      const t = ((init >>> (rounds & 24)) ^ box[b]) & 255
      b = box[c]; c = box[d]; d = box[a]; a = t
    }
    rounds += 2
    expanded[at+4]=a^expanded[at-12]; expanded[at+5]=b^expanded[at-11]
    expanded[at+6]=c^expanded[at-10]; expanded[at+7]=d^expanded[at-9]
  }
  return Array.from({length:12}, (_, i) => expanded.subarray(i*4, i*4+4))
}
function makeAES(key, word, box, con2, order, init) {
  return { box, con2, order, keys: expandAESWith(key, init, box) }
}
function pv5Block(cipher, value) {
  const state = []
  for (let i=0;i<4;i++) state.push([value[i*4],value[i*4+1],value[i*4+2],value[i*4+3]])
  const addCon=(keys)=>{for(let i=0;i<4;i++)for(let j=0;j<4;j++)state[i][j]^=keys[i][cipher.con2[j]]}
  addCon(cipher.keys.slice(0,4))
  const sub=()=>{for(let i=0;i<4;i++)for(let j=0;j<4;j++)state[i][j]=cipher.box[state[i][j]]
    const old=state.map(r=>r.slice());for(let i=0;i<4;i++)state[i]=old[cipher.con2[i]]}
  const shift=()=>{const flat=[];for(let i=0;i<4;i++)for(let j=0;j<4;j++)flat.push(state[i][j])
    for(let k=0;k<16;k++)state[(k/4)|0][k%4]=flat[cipher.order[k]]}
  const xt=(x)=>{let v=x<<1;if(x&128)v^=0x1b;return v&255}
  const mix=()=>{const old=state.map(r=>r.slice());for(let i=0;i<4;i++)for(let j=0;j<4;j++)state[i][j]=old[i][cipher.con2[j]]
    for(let c=0;c<4;c++){const t=state[0][c]^state[1][c]^state[2][c]^state[3][c],u=state[0][c]
      state[0][c]^=t^xt(state[0][c]^state[1][c]);state[1][c]^=t^xt(state[1][c]^state[2][c])
      state[2][c]^=t^xt(state[2][c]^state[3][c]);state[3][c]^=t^xt(state[3][c]^u)}}
  for(let i=1;i<3;i++){sub();shift();if(i===1)mix();addCon(cipher.keys.slice(i*4,i*4+4))}
  for(let i=0;i<4;i++)for(let j=0;j<4;j++)state[i][j]^=cipher.keys[4+i][j]
  const out=Buffer.alloc(16);for(let i=0;i<4;i++)state[i].forEach((v,j)=>out[i*4+j]=v)
  return out
}
function encryptPlaybackV5(data, key, iv, timestamp) {
  const word = timestamp & 3
  const box = PV5_SBOX_HEX.subarray(word*256, word*256+256)
  const cipher = makeAES(key, word, box, PV5_CON2[word], PV5_ORDER[word], PV5_INIT[word])
  const wire=[6,5,3,4,2,7,1,0], compact=[1,7,3,6,2,0,4,5]
  const plain=Buffer.alloc(32)
  for(let i=0;i<31;i++)for(let j=0;j<8;j++){
    const at=i*8+j
    if(at<data.length) plain[i] |= ((data[at]>>wire[j])&1)<<compact[j]
  }
  plain[31]=1
  const xored1=Buffer.from(plain.subarray(0,16));for(let i=0;i<16;i++)xored1[i]^=iv[i]
  const first=pv5Block(cipher,xored1)
  const xored2=Buffer.from(plain.subarray(16));for(let i=0;i<16;i++)xored2[i]^=first[i]
  const second=pv5Block(cipher,xored2)
  const bits=Buffer.concat([first,second])
  const out=Buffer.from(data)
  for(let i=0;i<31;i++)for(let j=0;j<8;j++){
    const at=i*8+j
    if(at<out.length){out[at]=(out[at]&~(1<<wire[j]))|(((bits[i]>>compact[j])&1)<<wire[j])}
  }
  return Buffer.concat([Buffer.from([bits[31]]),out])
}

// ---- medusa 封装 ----------------------------------------------------------

function sealMedusaV5(message, inp, rnd, flags) {
  const ts = inp.ts
  const { hash, seed } = keyHash(Buffer.from(playbackV5SignKey, 'hex'), rnd.key)
  let transformed = Buffer.concat([flags, xmxor(message, hash)])
  transformed = Buffer.from(transformed.reverse())
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3]
  let check = (0x18000001 | ((inp.querySM3[0] & 63) << 14) | ((inp.digest[0] & 63) << 8)) >>> 0
  const packed = Buffer.concat([
    Buffer.from([MEDUSA_PACKED_HEAD]), le32(rnd.packed), le32(check), transformed,
    Buffer.from([(rnd.key >>> 16) & 255, (rnd.key >>> 24) & 255])
  ])
  const key = md5Raw(Buffer.from(playbackV5SignKey, 'hex').subarray(0, 16))
  const iv = md5Raw(Buffer.from(playbackV5SignKey, 'hex').subarray(16))
  const encrypted = encryptPlaybackV5(packed, key, iv, ts)
  const prefix = Buffer.concat([le32(5), hex(playbackV5Magic)])
  for (let i = 0; i < prefix.length; i++) prefix[i] ^= (ts >>> ((i & 3) * 8)) & 255
  return Buffer.concat([
    prefix,
    Buffer.from([rnd.key & 255, (rnd.key >>> 8) & 255, 0, 1]),
    encrypted
  ]).toString('base64')
}

function assembleMedusaV5(inp, deviceID, env, rnd, flags) {
  return sealMedusaV5(medusaV5Message(inp, deviceID, env, rnd, flags), inp, rnd, flags)
}

function newMedusaV5Input(query, body, ts) {
  const querySM3 = sm3Sum(Buffer.from(query))
  const bodyMD5 = body ? md5Raw(body) : Buffer.alloc(16)
  const digest = f13V5(querySM3, bodyMD5, ts)
  if (!digest) return null
  return { querySM3, bodyMD5, digest, ts }
}

// ---- request 入口 ---------------------------------------------------------

export function encodeComponent(s) {
  let out = ''
  const unreserved = "-_.!~*'()"
  for (const c of Buffer.from(String(s), 'utf8')) {
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || unreserved.includes(String.fromCharCode(c))) {
      out += String.fromCharCode(c)
    } else out += '%' + c.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}
function encodeQuery(pairs) { return pairs.map(([k, v]) => `${encodeComponent(k)}=${encodeComponent(v)}`).join('&') }

function drawEntropy(nowMillis) {
  const buf = crypto.randomBytes(16)
  const n = buf.readBigUInt64LE(0)
  return {
    envLaunch: 100 + Number(n % 21n),
    envPID: 10001 + buf.readUInt16LE(8) % 2000,
    nowSecs: Math.floor(nowMillis / 1000),
    messageRandom: buf.readUInt32LE(0),
    random: buf.readUInt32LE(4),
    packedRandom: buf.readUInt32LE(8),
    gorgonRandom: buf.readUInt16LE(12),
    heliosRandom: buf.readUInt32LE(12)
  }
}

function medusaRandom(ent) {
  return {
    message: ent.messageRandom & 0x7fffffff,
    key: ent.random & 0x7fffffff,
    packed: ent.packedRandom & 0x7fffffff
  }
}

function buildEnv(query, deviceID, ent) {
  const env = defaultMedusaEnv(ent.envLaunch * 1000)
  env.pid = ent.envPID
  env.ppid = 500 + (Date.now() % 700)
  env.device = medusaDeviceOf(query, deviceID)
  return env
}

function signRequest(path, pairs, nowMillis, deviceID, versionName, body, entropy) {
  const ent = entropy ? { ...entropy } : drawEntropy(nowMillis)
  if (!ent.nowSecs) ent.nowSecs = Math.floor(nowMillis / 1000)
  const hasBody = body != null
  const bodyBuf = hasBody ? Buffer.from(body) : null
  let query = '', ticket = 0, khronos = 0, medusaIn = null
  for (let offset = 0; offset < 256; offset++) {
    ticket = BigInt(nowMillis) + BigInt(offset)
    khronos = Number(ticket / 1000n) >>> 0
    const withTicket = [...pairs, ['ts', String(khronos)], ['_rticket', String(ticket)]]
    query = encodeQuery(withTicket)
    medusaIn = newMedusaV5Input(query, bodyBuf, khronos)
    if (medusaIn) break
  }
  if (!medusaIn) throw new Error('红果签名：无法选择受支持的 medusa 变体')
  const env = buildEnv(query, deviceID, ent)
  const flags = envFlags(env)
  const medusaRnd = medusaRandom(ent)
  const headers = {
    'Accept': 'application/json; charset=utf-8,application/x-protobuf',
    'x-xs-from-web': '0',
    'x-ss-req-ticket': String(ticket),
    'x-tt-request-tag': 't=0;n=0',
    'sdk-version': '2',
    'passport-sdk-version': '50561',
    'x-vc-bdturing-sdk-version': '3.7.2.cn',
    'x-khronos': String(khronos),
    'x-ladon': be32(khronos).toString('base64'),
    'x-argus': le32(khronos).toString('base64'),
    'x-gorgon': xGorgonFlags(query, bodyBuf, hasBody, khronos, ent.gorgonRandom, flags, MEDUSA_SDK_CODE),
    'x-helios': heliosV5(khronos, ent.heliosRandom, APP_ID, PLAYBACK_LICENSE),
    'x-medusa': assembleMedusaV5(medusaIn, deviceID, env, medusaRnd, flags),
    'x-tt-dt': ''
  }
  if (hasBody) {
    headers['Content-Type'] = 'application/json; charset=UTF-8'
    headers['x-ss-stub'] = md5Raw(bodyBuf).toString('hex').toUpperCase()
  }
  return { query, headers, khronos, ticket: String(ticket) }
}

export function signGET(pairs, nowMillis, deviceID, versionName, entropy) {
  return signRequest('/reading/bookapi/search/tab/v', pairs, nowMillis, deviceID, versionName, null, entropy)
}
export function signPOST(path, pairs, nowMillis, deviceID, versionName, body, entropy) {
  return signRequest(path, pairs, nowMillis, deviceID, versionName, body, entropy)
}

export const __test = {
  defaultMedusaEnv, medusaDeviceOf, buildEnv, drawEntropy, medusaRandom,
  medusaV5Message, medusaV5Env, medusaV5Device, medusaV5DeviceBlock, medusaV5JSON,
  assembleMedusaV5, sealMedusaV5, encryptPlaybackV5, newMedusaV5Input, encodeQuery
}

// ---- playback v5 / legacy 签名 --------------------------------------------

// SignPlaybackV5：video_tab GET 或 player POST。不加 ts，flags 全零，真机布局。
// _rticket 在 pairs 里原位填充（若没有则追加），步进到受支持的 medusa 变体。
export function signPlaybackV5(pairs, nowMillis, body, { flags = DEVICE_FLAGS, status = MEDUSA_DEVICE_STATUS, emulator = false, entropy = null } = {}) {
  const ts = (nowMillis / 1000) >>> 0
  const bodyBuf = body != null ? Buffer.from(body) : null
  const bodyMD5 = bodyBuf ? md5Raw(bodyBuf) : Buffer.alloc(16)
  const withTicket = pairs.map((p) => [...p])
  let slot = withTicket.findIndex((p) => p[0] === '_rticket')
  if (slot < 0) { withTicket.push(['_rticket', '']); slot = withTicket.length - 1 }
  const ent = entropy ? { ...entropy } : drawEntropy(nowMillis)
  for (let offset = 0; offset < 1024; offset++) {
    withTicket[slot][1] = String(nowMillis + offset)
    const query = encodeQuery(withTicket)
    const medusaIn = newMedusaV5Input(query, bodyBuf, ts)
    if (!medusaIn) continue
    const deviceID = queryValue(query, 'device_id')
    const env = buildEnv(query, deviceID, ent)
    if (emulator) env.device = null
    env.status = status
    const headers = {
      'x-khronos': String(ts),
      'x-helios': heliosV5(ts, ent.heliosRandom, APP_ID, PLAYBACK_LICENSE),
      'x-medusa': assembleMedusaV5(medusaIn, deviceID, env, medusaRandom(ent), flags)
    }
    if (bodyBuf) {
      headers['Content-Type'] = 'application/json; charset=utf-8'
      headers['x-ss-stub'] = bodyMD5.toString('hex').toUpperCase()
    }
    return { query, headers }
  }
  throw new Error('playback V5 signing branch unavailable')
}

// SignPlaybackLegacy：用 signRequest 生成 core 头（真机 profile/全零 flags），
// 再把 stub 的 x-argus/x-ladon 替换成真实 Argus 551 / Ladon 签名。
export function signPlaybackLegacy(path, pairs, nowMillis, deviceID, versionName, body, { flags = DEVICE_FLAGS, status = MEDUSA_DEVICE_STATUS, entropy = null } = {}) {
  const bodyBuf = body != null ? Buffer.from(body) : null
  const bodyMD5 = bodyBuf ? md5Raw(bodyBuf) : Buffer.alloc(16)
  // core 签名：复用 signRequest，但强制真机 env + profile flags。
  const ent = entropy ? { ...entropy } : drawEntropy(nowMillis)
  const signed = signRequestWithProfile(path, pairs, nowMillis, deviceID, versionName, bodyBuf, ent, flags, status)
  const aid = queryValue(signed.query, 'aid') || APP_ID
  const argusDevID = queryValue(signed.query, 'device_id') || deviceID
  const headers = { ...signed.headers }
  headers['x-argus'] = argusHeader(signed.query, bodyMD5, signed.khronos, ent.entropyNonce ?? crypto.randomBytes(4).readUInt32LE(0), aid, argusDevID, queryValue(signed.query, 'iid'))
  headers['x-ladon'] = ladonHeader(signed.khronos, crypto.randomBytes(4).readUInt32LE(0), aid)
  return { query: signed.query, headers }
}

// 与 signRequest 相同，但 env 用真机布局 + 指定 flags/status（profile 语义）。
function signRequestWithProfile(path, pairs, nowMillis, deviceID, versionName, body, ent, flags, status) {
  const hasBody = body != null
  let query = '', khronos = 0, medusaIn = null, ticket = 0n
  for (let offset = 0; offset < 1024; offset++) {
    ticket = BigInt(nowMillis) + BigInt(offset)
    khronos = Number(ticket / 1000n) >>> 0
    const withTicket = [...pairs, ['ts', String(khronos)], ['_rticket', String(ticket)]]
    query = encodeQuery(withTicket)
    medusaIn = newMedusaV5Input(query, body, khronos)
    if (medusaIn) break
  }
  if (!medusaIn) throw new Error('playback legacy signing branch unavailable')
  const env = buildEnv(query, deviceID, ent)
  env.status = status
  const headers = {
    'x-khronos': String(khronos),
    'x-helios': heliosV5(khronos, ent.heliosRandom, APP_ID, PLAYBACK_LICENSE),
    'x-gorgon': xGorgonFlags(query, body, hasBody, khronos, ent.gorgonRandom, flags, MEDUSA_SDK_CODE),
    'x-medusa': assembleMedusaV5(medusaIn, deviceID, env, medusaRandom(ent), flags)
  }
  if (hasBody) {
    headers['Content-Type'] = 'application/json; charset=utf-8'
    headers['x-ss-stub'] = md5Raw(body).toString('hex').toUpperCase()
  }
  return { query, headers, khronos }
}
