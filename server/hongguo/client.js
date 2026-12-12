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
import zlib from 'node:zlib'
import { signGET, signPOST, signPlaybackLegacy, signPlaybackV5, DEFAULT_UA } from './sign.js'
import { registerDevice, userAgent as appUserAgent, gzipGoCompatible } from './register.js'

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const DEVICE_FILE = path.join(DATA_DIR, 'hongguo-device.json')
export const API_ORIGIN = 'https://api5-normal-sinfonlinea.fqnovel.com'
const MAX_BODY = 8 * 1024 * 1024
const MAX_REDIRECTS = 3
export const VERSION_NAME = '7.4.3.32'

export class HongguoError extends Error {
  constructor(status, message, code = '') {
    super(message); this.status = status; this.code = code
  }
}
// ---- 设备身份 ------------------------------------------------------------

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
}

async function persistDevice(data) {
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.writeFile(DEVICE_FILE, JSON.stringify(data), { mode: 0o600 })
}

export async function getDevice() {
  const env = process.env.HG_DEVICE_ID ? { deviceId: process.env.HG_DEVICE_ID, installId: process.env.HG_INSTALL_ID || '', ttreq: '' } : null
  if (env?.deviceId) return env
  const saved = await readJson(DEVICE_FILE)
  if (saved?.deviceId) return {
    deviceId: String(saved.deviceId), installId: String(saved.installId || ''),
    cdid: String(saved.cdid || ''), openudid: String(saved.openudid || ''),
    clientudid: String(saved.clientudid || ''), oaid: String(saved.oaid || ''),
    ttreq: String(saved.ttreq || ''), storeRegion: String(saved.storeRegion || ''), storeRegionSrc: String(saved.storeRegionSrc || '')
  }
  return null
}
// 缺少本地设备身份时自动匿名注册（openhongguo 协议的可移植实现），成功后持久化。
let registering = null
export async function ensureDevice() {
  const existing = await getDevice()
  if (existing) return existing
  if (!registering) {
    registering = (async () => {
      const result = await registerDevice({
        requestFn: (url, opts) => request(url, { ...opts, timeout: 20000 })
      })
      await persistDevice(result)
      return result
    })().finally(() => { registering = null })
  }
  return registering
}

export async function saveDevice({ deviceId, installId, cdid, openudid, clientudid, oaid, ttreq, storeRegion, storeRegionSrc }) {
  const id = String(deviceId || '').trim()
  if (!id || /[\r\n\0]/.test(id)) throw httpError(400, 'device_id 不合法')
  const data = { deviceId: id, installId: String(installId || '').trim(), cdid: String(cdid||''), openudid: String(openudid||''), clientudid: String(clientudid||''), oaid: String(oaid||''), ttreq: String(ttreq || ''), storeRegion: String(storeRegion || ''), storeRegionSrc: String(storeRegionSrc || '') }
  await persistDevice(data)
  return { ok: true, deviceId: id }
}

export async function registerNewDevice() {
  const result = await registerDevice({ requestFn: (url, opts) => request(url, { ...opts, timeout: 20000 }) })
  await persistDevice(result)
  return result
}

export async function clearDevice() {
  await fs.unlink(DEVICE_FILE).catch((err) => { if (err.code !== 'ENOENT') throw err })
  return { ok: true }
}
// ---- 出网 ----------------------------------------------------------------

export function request(urlText, { method = 'GET', headers = {}, body = '', timeout = 15000, redirects = 0, direct = false } = {}) {
  return new Promise((resolve, reject) => {
    let url
    try { url = new URL(urlText) } catch { reject(httpError(400, '无法解析的目标地址')); return }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') { reject(httpError(400, '仅允许 http/https')); return }
    assertPublicTarget(url.toString()).then(() => {
      const lib = url.protocol === 'https:' ? https : http
      const req = lib.request(url, {
        method, agent: direct ? undefined : agentFor(url), rejectUnauthorized: !ALLOW_INSECURE_TLS, timeout,
        headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json, text/plain, */*', ...headers }
      }, (res) => {
        const code = res.statusCode || 0
        if (code >= 300 && code < 400 && res.headers.location && redirects < MAX_REDIRECTS) {
          res.resume()
          request(new URL(res.headers.location, url).toString(), { method, headers, body, timeout, redirects: redirects + 1, direct }).then(resolve, reject)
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
// 游客票据 cookie：注册响应下发的 ttreq 必须带回，否则接口返回空/风控。
export function guestCookies(device) {
  if (!device?.ttreq) return ''
  return `passport_csrf_token=; passport_csrf_token_default=; store-region=${device.storeRegion || ''}; store-region-src=${device.storeRegionSrc || ''}; install_id=${device.installId || ''}; ttreq=${device.ttreq}`
}
// 按 openhongguo protocol.DeviceQueryPairs 构造完整设备参数。
export function deviceQueryPairs(d) {
  return [
    ['iid', d.installId || d.deviceId], ['device_id', d.deviceId], ['ac', 'wifi'],
    ['channel', 'xiaomi_8662_64'], ['aid', '8662'], ['app_name', 'novelread'],
    ['cdid', d.cdid || ''], ['version_code', '74332'], ['version_name', VERSION_NAME],
    ['device_platform', 'android'], ['os', 'android'], ['ssmix', 'a'],
    ['device_type', '23127PN0CC'], ['device_brand', 'Xiaomi'], ['language', 'zh'],
    ['os_api', '34'], ['os_version', '14'], ['manifest_version_code', '74332'],
    ['resolution', '1200*2670'], ['dpi', '460'], ['update_version_code', '74332'],
    ['host_abi', 'arm64-v8a'], ['dragon_device_type', 'phone'], ['pv_player', '74332'],
    ['compliance_status', '0'], ['need_personal_recommend', '1'], ['player_so_load', '1'],
    ['is_android_pad_screen', '0'], ['openudid', d.openudid || '']
  ]
}
// 一次已签名请求：用 sign.js 生成 query + 头，GET 直接带 query，POST body 单独签。
async function signedApi(path, extraPairs = [], { method = 'GET', body = '' } = {}) {
  const device = await ensureDevice()
  const nowMs = Date.now()
  const pairs = [...deviceQueryPairs(device), ...extraPairs]
  const bodyBuf = method === 'POST' && body ? Buffer.from(body) : null
  const signed = method === 'POST'
    ? signPOST(path, pairs, nowMs, device.deviceId, VERSION_NAME, bodyBuf)
    : signGET(pairs, nowMs, device.deviceId, VERSION_NAME)
  const url = `${API_ORIGIN}${path}?${signed.query}`
  const headers = {
    ...signed.headers,
    Referer: 'https://www.hongguoduanju.com/',
    'User-Agent': appUserAgent(undefined, '74332'),
    'x-ss-dp': '8662',
    'lc': '101',
    'x-reading-request': `${nowMs}-${crypto.randomInt(0, 2 ** 31)}`,
    ...(guestCookies(device) ? { Cookie: guestCookies(device) } : {})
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
  const id = String(v.series_id_str || v.series_id || raw?.series_id || '')
  if (!id) return null
  return {
    id,
    title: String(v.series_title || v.title || ''),
    cover: firstUrl(v.series_cover || v.thumb_url || v.cover_url || v.thumb_url_list?.[0] || ''),
    desc: String(v.series_intro || v.series_desc || v.abstract || ''),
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

// 递归从 bookmall 的 cell_data 树里提取短剧卡片（兼容 search_tabs 结构）。
export function extractDiscoverPage(json, responseTab = 16) {
  const out = []
  const seen = new Set()
  let hasMore = false
  let continuation = null
  function pickCard(card) {
    if (!card) return
    const id = String(card.series_id ?? card.series_id_str ?? '')
    const title = String(card.series_title || card.title || '')
    if (!id || !title || seen.has(id)) return
    seen.add(id)
    out.push({
      id, title, desc: String(card.series_intro || ''),
      cover: firstUrl(card.series_cover || card.thumb_url || card.cover_url || ''),
      episodes: asInt(card.episode_cnt),
      category: '', score: '', finished: false, tags: [],
      pageUrl: `https://www.hongguoduanju.com/player/${id}`
    })
  }
  function walk(cell) {
    if (!cell) return
    for (const v of (Array.isArray(cell.video_data) ? cell.video_data : [cell.video_data])) {
      if (v?.video_detail) pickCard({ ...v, ...v.video_detail, series_id: v.series_id || v.video_detail.series_id })
      else pickCard(v)
    }
    for (const card of (cell.video_detail?.video_detail_list || [])) pickCard(card)
    for (const nested of (cell.cell_data || [])) walk(nested)
  }
  const tabs = json?.data?.tab_item || json?.search_tabs || []
  for (const tab of tabs) {
    if (tab.tab_type != null && responseTab && Number(tab.tab_type) !== Number(responseTab)) continue
    if (tab.has_more) hasMore = true
    if (tab.session_id) {
      for (const cell of (tab.cell_data || [])) {
        const cid = String(cell.cell_id_str || cell.cell_id || '')
        if (cid && cell.show_type) {
          const next = { cellId: cid, sessionId: String(tab.session_id), showType: String(cell.show_type), tabType: String(tab.tab_type ?? responseTab), clientTemplate: String(tab.client_template || ''), offset: '0' }
          if ((cell.cell_data || []).length) { continuation = next; break }
          if (!continuation) continuation = next
        }
      }
    }
    for (const cell of (tab.cell_data || tab.data || [])) walk(cell)
  }
  return { items: out, hasMore, continuation }
}

export function extractPage(json) {
  const out = []
  const seen = new Set()
  const tabs = json?.search_tabs || []
  function pick(v) {
    const detail = v?.video_detail || {}
    const id = String(v?.series_id || detail.series_id || '')
    const title = String(detail.title || detail.series_title || v?.title || '')
    if (!id || !title || seen.has(id)) return
    seen.add(id)
    out.push({
      id, title, desc: String(detail.intro || detail.desc || ''),
      cover: firstUrl(detail.cover || detail.cover_url || v?.cover || ''),
      episodes: asInt(detail.episode_cnt || v?.episode_cnt),
      category: '', score: '', finished: false, tags: [],
      pageUrl: `https://www.hongguoduanju.com/player/${id}`
    })
    for (const card of (detail.video_detail_list || [])) {
      const cid = String(card.series_id_str || card.series_id || '')
      if (cid && !seen.has(cid)) {
        seen.add(cid)
        out.push({ id: cid, title: String(card.title || ''), desc: String(card.intro || ''), cover: firstUrl(card.cover || ''), episodes: asInt(card.episode_cnt), category: '', score: '', finished: false, tags: [], pageUrl: `https://www.hongguoduanju.com/player/${cid}` })
      }
    }
  }
  for (const tab of tabs) {
    for (const row of (tab.data || [])) {
      for (const v of (Array.isArray(row.video_data) ? row.video_data : [row.video_data])) pick(v)
    }
  }
  return {
    items: out,
    nextCursor: String(tabs.find((t) => t.has_more)?.next_offset || ''),
    hasMore: tabs.some((t) => t.has_more)
  }
}

// cell/change 响应解析：data.cell_view 里是续页卡片。
function extractCellChange(json) {
  const out = [], seen = new Set(), data = json?.data || {}
  function add(card) {
    const id = String(card?.series_id ?? card?.series_id_str ?? '')
    if (!id || seen.has(id) || !card.title && !card.series_title) return
    seen.add(id)
    out.push({ id, title: String(card.series_title || card.title || ''), desc: String(card.series_intro || card.intro || ''), cover: firstUrl(card.series_cover || card.thumb_url || card.cover_url || card.cover || ''), episodes: asInt(card.episode_cnt), category: '', score: '', finished: false, tags: [], pageUrl: `https://www.hongguoduanju.com/player/${id}` })
  }
  function walk(cell) {
    if (!cell) return
    for (const v of (Array.isArray(cell.video_data) ? cell.video_data : [cell.video_data])) {
      add(v?.video_detail ? { ...v, ...v.video_detail, series_id: v.series_id || v.video_detail.series_id } : v)
    }
    for (const c of (cell.video_detail?.video_detail_list || [])) add(c)
    for (const nested of (cell.cell_data || [])) walk(nested)
  }
  walk(data.cell_view)
  return { items: out, hasMore: Boolean(data.has_more), nextOffset: String(data.next_offset || ''), sessionId: String(data.session_id || '') }
}
function encodeContinuation(c) { return Buffer.from(JSON.stringify(c)).toString('base64url') }
function decodeContinuation(s) { try { return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) } catch { return null } }

export async function getFeed({ cursor = '' } = {}) {
  // 首页：bookmall/tab/v 只返回 3 条，需按 SDK 的 DiscoverContinuationTab → cell/change 续页拉满 20 条。
  if (cursor) {
    const c = decodeContinuation(cursor)
    if (c?.cellId) {
      const pairs = deviceQueryPairs(await ensureDevice())
      pairs.push(
        ['cell_id', c.cellId], ['offset', c.offset || '0'], ['limit', '20'],
        ['change_type', '0'], ['tab_type', c.tabType || '16'], ['show_type', c.showType],
        ['client_req_type', '2'], ['session_id', c.sessionId]
      )
      if (c.clientTemplate) pairs.push(['client_template', c.clientTemplate])
      const more = extractCellChange(await signedApi('/reading/bookapi/bookmall/cell/change/v', pairs))
      const next = { ...c, offset: more.nextOffset || c.offset }
      return {
        items: more.items,
        nextCursor: more.hasMore && more.nextOffset ? encodeContinuation(next) : '',
        hasMore: Boolean(more.hasMore && more.nextOffset),
        source: 'api'
      }
    }
  }
  const json = await signedApi('/reading/bookapi/bookmall/tab/v', [
    ['tab_type', '-1'], ['offset', '0'], ['client_req_type', '3'],
    ['bottom_tab_type', '7'], ['bottom_tab_type_list', '7,0,1,2,3,4']
  ])
  const page = extractDiscoverPage(json, 16)
  // 有续页 cell 时，立即拉第一页 20 条合并（SDK 行为）
  if (page.continuation) {
    try {
      const c = page.continuation
      const pairs = deviceQueryPairs(await ensureDevice())
      pairs.push(
        ['cell_id', c.cellId], ['offset', '0'], ['limit', '20'],
        ['change_type', '0'], ['tab_type', c.tabType || '16'], ['show_type', c.showType],
        ['client_req_type', '2'], ['session_id', c.sessionId]
      )
      if (c.clientTemplate) pairs.push(['client_template', c.clientTemplate])
      const more = extractCellChange(await signedApi('/reading/bookapi/bookmall/cell/change/v', pairs))
      const merged = [...page.items]
      const seen = new Set(merged.map((x) => x.id))
      for (const it of more.items) if (!seen.has(it.id)) { seen.add(it.id); merged.push(it) }
      const next = { ...c, offset: more.nextOffset || '20' }
      return { items: merged, nextCursor: more.hasMore && more.nextOffset ? encodeContinuation(next) : '', hasMore: Boolean(more.hasMore), source: 'api' }
    } catch (e) { /* 续页失败则保守返回首页结果 */ }
  }
  return { ...page, items: page.items, nextCursor: '', source: 'api' }
}

export async function searchSeries({ wd, cursor = '' } = {}) {
  if (!wd) throw httpError(400, '缺少搜索关键词')
  const json = await signedApi('/reading/bookapi/search/tab/v', [
    ['query', wd], ['tab_type', '11'], ['count', '20'], ['offset', String(Number(cursor) || 0)],
    ['use_correct', 'true'], ['bookshelf_search_plan', '4'], ['search_source', '1'],
    ['tab_name', 'feed'], ['bookstore_tab', '16'], ['user_is_login', '0']
  ])
  return extractPage(json)
}

export async function getSeriesDetail(id) {
  const sid = String(id || '').trim()
  if (!sid) throw httpError(400, '缺少剧集 id')
  const body = JSON.stringify({ series_id: sid, biz_param: { caller_scene: 'single_col', detail_page_version: 0, from_video_id: '', need_all_video_definition: false, need_mp4_align: false, source: 4, video_id_type: 1 } })
  const json = await signedApi('/novel/player/video_detail/v1/', [], { method: 'POST', body })
  const v = json?.data?.video_data || json?.data || {}
  const item = normalizeSeries(v)
  const episodes = (Array.isArray(v.video_list) ? v.video_list : [])
    .map((e, i) => ({
      id: String(e.vid || e.episode_id || e.video_id || ''),
      index: asInt(e.vid_index) || i + 1,
      title: String(e.title || `第${i + 1}集`),
      duration: asInt(e.duration),
      cover: firstUrl(e.episode_cover || e.cover || '')
    }))
    .filter((e) => e.id)
  return { item, episodes }
}

export const __test = { normalizeSeries, normalizeSeriesList, extractPage, extractDiscoverPage }
