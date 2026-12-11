// 红果短剧只读适配器：发现 / 搜索 / 剧集详情 / 取流。
//
// 签名层 server/hongguo/sign.js 已与 openhongguo SDK 的真实向量逐字节对齐。
// 设备身份（device_id / install_id）走外部配置：红果的 device_register 请求格式在闭源 SDK 内，
// 未能从参考源码还原，因此由使用者从真机/抓包提供，存 data/hongguo-device.json（0600）。
// 缺少设备身份时给出明确提示，不会伪装成功。
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { agentFor } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, httpError } from '../proxy-core.js'
import crypto from 'node:crypto'
import { signGET, signPOST, signPlaybackLegacy, DEFAULT_UA } from './sign.js'

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const DEVICE_FILE = path.join(DATA_DIR, 'hongguo-device.json')
const API_ORIGIN = 'https://api5-normal-sinfonlinea.fqnovel.com'
const MAX_BODY = 8 * 1024 * 1024
const MAX_REDIRECTS = 3
const VERSION_NAME = '7.3.9.32'

export class HongguoError extends Error {
  constructor(status, message, code = '') {
    super(message); this.status = status; this.code = code
  }
}

// ---- 设备身份 ------------------------------------------------------------

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

export async function getDevice() {
  const env = process.env.HG_DEVICE_ID ? { deviceId: process.env.HG_DEVICE_ID, installId: process.env.HG_INSTALL_ID || '' } : null
  if (env?.deviceId) return env
  const saved = await readJson(DEVICE_FILE)
  if (saved?.deviceId) return { deviceId: String(saved.deviceId), installId: String(saved.installId || '') }
  return null
}

export async function saveDevice({ deviceId, installId }) {
  const id = String(deviceId || '').trim()
  if (!id || /[\r\n\0]/.test(id)) throw httpError(400, 'device_id 不合法')
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.writeFile(DEVICE_FILE, JSON.stringify({ deviceId: id, installId: String(installId || '').trim() }), { mode: 0o600 })
  return { ok: true, deviceId: id }
}

export async function clearDevice() {
  await fs.unlink(DEVICE_FILE).catch((err) => { if (err.code !== 'ENOENT') throw err })
  return { ok: true }
}

// ---- 出网 ----------------------------------------------------------------

function request(urlText, { method = 'GET', headers = {}, body = '', timeout = 15000, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let url
    try { url = new URL(urlText) } catch { reject(httpError(400, '无法解析的目标地址')); return }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') { reject(httpError(400, '仅允许 http/https')); return }
    assertPublicTarget(url.toString()).then(() => {
      const lib = url.protocol === 'https:' ? https : http
      const req = lib.request(url, {
        method, agent: agentFor(url), rejectUnauthorized: !ALLOW_INSECURE_TLS, timeout,
        headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json, text/plain, */*', ...headers }
      }, (res) => {
        const code = res.statusCode || 0
        if (code >= 300 && code < 400 && res.headers.location && redirects < MAX_REDIRECTS) {
          res.resume()
          request(new URL(res.headers.location, url).toString(), { method, headers, body, timeout, redirects: redirects + 1 }).then(resolve, reject)
          return
        }
        const chunks = []; let total = 0
        res.on('data', (c) => { total += c.length; if (total > MAX_BODY) { req.destroy(new Error('响应体超过 8MB 限制')); return } chunks.push(c) })
        res.on('end', () => resolve({ status: code, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
        res.on('error', reject)
      })
      req.on('timeout', () => req.destroy(new Error('请求超时')))
      req.on('error', reject)
      if (body) req.write(body)
      req.end()
    }, reject)
  })
}

// 一次已签名请求：用 sign.js 生成 query + 头，GET 直接带 query，POST body 单独签。
async function signedApi(path, extraPairs = [], { method = 'GET', body = '' } = {}) {
  const device = await getDevice()
  if (!device) {
    throw new HongguoError(401, '缺少设备身份：请从红果真机/抓包获取 device_id、install_id 后在设置里填写（device_register 的精确协议在闭源 SDK 内，本项目无法自动注册）')
  }
  const pairs = [
    ['aid', '8662'], ['device_platform', 'android'], ['device_id', device.deviceId],
    ['iid', device.installId || device.deviceId], ['version_name', VERSION_NAME],
    ['version_code', '74332'], ...extraPairs
  ]
  const bodyBuf = method === 'POST' && body ? Buffer.from(body) : null
  const signed = method === 'POST'
    ? signPOST(path, pairs, Date.now(), device.deviceId, VERSION_NAME, bodyBuf)
    : signGET(path, pairs, Date.now(), device.deviceId, VERSION_NAME)
  const url = `${API_ORIGIN}${path}?${signed.query}`
  const headers = {
    ...signed.headers,
    Referer: 'https://www.hongguoduanju.com/',
    'User-Agent': DEFAULT_UA
  }
  const reply = await request(url, { method, headers, body: bodyBuf ? bodyBuf.toString('utf8') : '' })
  if (reply.status === 429) throw new HongguoError(429, '红果触发限流，请稍后再试')
  if (reply.status === 401 || reply.status === 403) throw new HongguoError(reply.status, '红果拒绝了请求（设备身份或签名无效）')
  if (reply.status !== 200) throw new HongguoError(502, `红果接口返回 HTTP ${reply.status}`)
  if (!reply.text.trim()) throw new HongguoError(502, '红果返回空响应（设备身份/签名未被接受，或触发风控）')
  let json
  try { json = JSON.parse(reply.text) } catch { throw new HongguoError(502, '红果返回了非 JSON 数据（可能要求验证）') }
  if (json?.code && json.code !== 0) throw new HongguoError(502, `红果接口异常（code=${json.code}）：${json.message || ''}`)
  return json
}

// ---- 字段归一化 ----------------------------------------------------------

const firstUrl = (u) => (typeof u === 'string' ? u : '')
const asInt = (v) => Number(v) || 0

export function normalizeSeries(raw) {
  const v = raw?.video_data || raw?.video_detail || raw || {}
  const id = String(v.series_id || v.series_id_str || raw?.series_id || '')
  if (!id) return null
  return {
    id,
    title: String(v.series_title || v.title || ''),
    cover: firstUrl(v.thumb_url || v.cover_url || v.thumb_url_list?.[0] || ''),
    desc: String(v.series_desc || v.abstract || ''),
    category: String(v.category || ''),
    score: String(v.score || ''),
    episodes: asInt(v.episode_cnt),
    finished: asInt(v.series_status) === 1,
    tags: Array.isArray(v.tags) ? v.tags.map(String) : String(v.tags || '').split(',').filter(Boolean),
    pageUrl: `https://www.hongguoduanju.com/player/${id}`
  }
}

export function normalizeSeriesList(items) {
  const seen = new Set(), out = []
  for (const raw of Array.isArray(items) ? items : []) {
    const item = normalizeSeries(raw)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id); out.push(item)
  }
  return out
}

// ---- 取数 ----------------------------------------------------------------

export function extractPage(json) {
  const tabs = json?.search_tabs || []
  const data = tabs.flatMap((t) => (Array.isArray(t.data) ? t.data : []))
  return {
    items: normalizeSeriesList(data),
    nextCursor: String(tabs.find((t) => t.has_more)?.next_offset || ''),
    hasMore: tabs.some((t) => t.has_more)
  }
}

export async function getFeed({ cursor = '' } = {}) {
  const json = await signedApi('/reading/bookapi/search/tab/v', [['book_type', '2'], ['offset', cursor || '0']])
  return extractPage(json)
}

export async function searchSeries({ wd, cursor = '' } = {}) {
  if (!wd) throw httpError(400, '缺少搜索关键词')
  const json = await signedApi('/reading/bookapi/search/tab/v', [
    ['keyword', wd], ['selected_items', ''], ['offset', cursor || '0']
  ])
  return extractPage(json)
}

export async function getSeriesDetail(id) {
  const sid = String(id || '').trim()
  if (!sid) throw httpError(400, '缺少剧集 id')
  const json = await signedApi('/reading/bookapi/video_tab/multi_video_model/v1', [['series_id', sid]])
  const v = json?.data?.video_data || json?.data || {}
  const item = normalizeSeries({ series_id: sid, ...v })
  const episodes = (Array.isArray(json?.data?.episode_list) ? json.data.episode_list : [])
    .map((e, i) => ({
      id: String(e.episode_id || e.video_id || ''),
      index: asInt(e.episode_index) || i + 1,
      title: String(e.episode_title || e.title || `第${i + 1}集`),
      duration: asInt(e.duration)
    }))
    .filter((e) => e.id)
  return { item, episodes }
}

// ---- 播放 URL 解密（0xa8 key_seed 信封）---------------------------------

const URL_SEED_CONSTANTS = Buffer.from([
  0x4d,0xd4,0xc2,0xe6,0xb8,0x31,0x62,0x09,0x0e,0x52,0xb3,0xc7,0xa6,0x73,0x3b,0xa4,
  0x1c,0xb2,0x46,0x2b,0x82,0x9a,0xb5,0x8a,0x19,0x6b,0x39,0xdb,0x57,0x17,0x75,0x24,
  0xf4,0x9b,0xaf,0x7f,0x08,0xe8,0xd6,0x8d,0x26,0xa7,0x2e,0x37,0xc1,0xa9,0x5a,0x2f,
  0x1f,0x05,0xa5,0x18,0x92,0xae,0xf2,0x94,0x97,0x32,0xb6,0x2a,0x38,0xaa,0xdd,0x58
])

function decodeUrlBase64(value) {
  const v = String(value || '').trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return Buffer.from(v, 'base64url')
}

export function decodePlaybackUrl(value, seed) {
  const v = String(value || '').trim()
  if (v.startsWith('https://') || v.startsWith('http://')) return v
  let raw = decodeUrlBase64(v)
  if (!raw.length) throw new HongguoError(502, '播放地址不是可识别的编码数据')
  if (raw[0] === 0xa8) {
    if (raw.length < 20 || raw[2] !== 1 || raw[3] !== 0 || (raw.length - 4) % 16 !== 0) {
      throw new HongguoError(502, '播放地址信封格式无效')
    }
    const seedBytes = decodeUrlBase64(seed)
    if (!seedBytes.length) throw new HongguoError(502, '播放地址缺少 key_seed')
    const first = crypto.createHash('sha512').update(seedBytes).digest()
    const key = crypto.createHash('sha512').update(Buffer.concat([first, URL_SEED_CONSTANTS])).digest()
    const decipher = crypto.createDecipheriv('aes-128-cbc', key.subarray(0, 16), key.subarray(16, 32))
    decipher.setAutoPadding(false)
    let plain = Buffer.concat([decipher.update(raw.subarray(4)), decipher.final()])
    const pad = plain[plain.length - 1]
    if (pad > 0 && pad <= 16) plain = plain.subarray(0, plain.length - pad)
    raw = plain
  }
  const decoded = raw.toString('utf8').replace(/\0+$/, '').trim()
  if (!decoded.startsWith('https://') && !decoded.startsWith('http://')) {
    throw new HongguoError(502, '播放地址解密后不是 HTTP(S) 地址')
  }
  return decoded
}

// 取流：用 playback legacy 签名（Argus 551 + Ladon + medusa v5）请求 video_model。
export async function playEpisode(seriesId, episodeId) {
  const sid = String(seriesId || '').trim()
  const eid = String(episodeId || '').trim()
  if (!sid || !eid) throw httpError(400, '缺少剧集或选集 id')
  const device = await getDevice()
  if (!device) throw new HongguoError(401, '缺少设备身份：请先配置 device_id/install_id')
  const pairs = [
    ['aid', '8662'], ['device_platform', 'android'], ['device_type', '23127PN0CC'],
    ['device_brand', 'Xiaomi'], ['os_version', '14'], ['version_name', VERSION_NAME],
    ['device_id', device.deviceId], ['iid', device.installId || device.deviceId],
    ['series_id', sid]
  ]
  const body = JSON.stringify({ req_type: 1, series_id: sid, video_id: eid, video_id_type: 1 })
  const signed = signPlaybackLegacy('/novel/player/video_model/v1/', pairs, Date.now(), device.deviceId, VERSION_NAME, Buffer.from(body))
  const url = `${API_ORIGIN}/novel/player/video_model/v1/?${signed.query}`
  const reply = await request(url, {
    method: 'POST', body,
    headers: { ...signed.headers, Referer: 'https://www.hongguoduanju.com/', 'User-Agent': DEFAULT_UA }
  })
  if (reply.status !== 200 || !reply.text.trim()) {
    throw new HongguoError(502, `红果取流失败（HTTP ${reply.status}）：可能是设备身份/签名未被接受`)
  }
  const json = JSON.parse(reply.text)
  const data = json?.data || {}
  const seed = String(data.key_seed || '')
  const videoList = Array.isArray(data.video_list) ? data.video_list : (data.dynamic_video?.dynamic_video_list || [])
  const streams = videoList.map((item) => {
    const meta = item.video_meta || item
    const encUrl = item.main_url || item.backup_url || ''
    let playUrl = ''
    try { playUrl = decodePlaybackUrl(encUrl, seed) } catch { playUrl = '' }
    return {
      definition: String(meta.definition || ''),
      quality: String(meta.quality || meta.quality_desc || ''),
      codec: String(meta.codec_type || ''),
      width: Number(meta.vwidth) || 0, height: Number(meta.vheight) || 0,
      playUrl
    }
  }).filter((s) => s.playUrl)
  if (!streams.length) throw new HongguoError(502, '未解析到可播放的流（URL 解密失败或响应无 video_list）')
  streams.sort((a, b) => (b.height || 0) - (a.height || 0))
  return { streams, duration: Number(data.video_duration) || 0 }
}

export const __test = { normalizeSeries, normalizeSeriesList, extractPage }
