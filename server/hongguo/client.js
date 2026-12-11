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
import { signGET, signPOST, DEFAULT_UA } from './sign.js'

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

// 取流走 playback v5 专用签名，本轮未移植；给出明确说明而不是伪装成功。
export async function playEpisode(_seriesId, _episodeId) {
  throw new HongguoError(501, '红果取流需要 playback v5 专用签名（x-argus/x-ladon 的播放变体），尚未移植；列表/搜索/详情已可用')
}

export const __test = { normalizeSeries, normalizeSeriesList, extractPage }
