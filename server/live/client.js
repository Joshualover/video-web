// 聚合直播只读客户端：B站 + 抖音 + 用户自填 HLS/FLV。
// 语义参考 MyDouyin internal/live、internal/bili、internal/dy（Apache-2.0），
// 按本项目 Node/Express 结构重写，不引入 Go 代码。
import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { agentFor } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, httpError } from '../proxy-core.js'

export const BILI_API = 'https://api.live.bilibili.com'
export const BILI_REFERER = 'https://live.bilibili.com/'
export const DY_ORIGIN = 'https://live.douyin.com'
export const DY_REFERER = 'https://live.douyin.com/'
export const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
const DY_API = 'https://www.douyin.com'
const TTWID_REGISTER = 'https://ttwid.bytedance.com/ttwid/union/register/'
const DY_BASE_QUERY =
  'device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1&version_code=190500&version_name=19.5.0&cookie_enabled=true&screen_width=1920&screen_height=1080&browser_language=zh-CN&browser_platform=Win32&browser_name=Chrome&browser_version=130.0.0.0&browser_online=true&engine_name=Blink&engine_version=130.0.0.0&os_name=Windows&os_version=10&cpu_core_num=8&device_memory=8&platform=PC'
const MAX_BODY = 6 * 1024 * 1024
let ttwidCache = ''

const firstUrl = (value) => {
  const list = Array.isArray(value?.url_list) ? value.url_list : []
  return list.find((item) => /^https?:\/\//i.test(item)) || ''
}
const numOrZero = (value) => {
  if (typeof value === 'string' && /[\d.]+\s*万/.test(value)) {
    return Math.floor(Number.parseFloat(value) * 10000)
  }
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

export function request(urlText, { method = 'GET', headers = {}, body = '', timeout = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    let url
    try {
      url = new URL(urlText)
    } catch {
      reject(httpError(400, '无法解析的目标地址'))
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      reject(httpError(400, '仅允许 http/https 链接'))
      return
    }
    assertPublicTarget(url.toString()).then(() => {
      const lib = url.protocol === 'https:' ? https : http
      const req = lib.request(
        url,
        {
          method,
          agent: agentFor(url),
          rejectUnauthorized: !ALLOW_INSECURE_TLS,
          timeout,
          headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', ...headers }
        },
        (res) => {
          const code = res.statusCode || 0
          if (code >= 300 && code < 400 && res.headers.location) {
            res.resume()
            request(new URL(res.headers.location, url).toString(), { method, headers, body, timeout }).then(
              resolve,
              reject
            )
            return
          }
          const chunks = []
          let total = 0
          res.on('data', (chunk) => {
            total += chunk.length
            if (total > MAX_BODY) {
              req.destroy(new Error('响应体超过 6MB 限制'))
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () =>
            resolve({ status: code, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') })
          )
          res.on('error', reject)
        }
      )
      req.on('timeout', () => req.destroy(new Error('请求超时')))
      req.on('error', reject)
      if (body) req.write(body)
      req.end()
    }, reject)
  })
}

async function getJson(urlText, options = {}) {
  const reply = await request(urlText, options)
  if (reply.status < 200 || reply.status >= 300) throw httpError(502, `上游返回 HTTP ${reply.status}`)
  try {
    return JSON.parse(reply.text)
  } catch {
    throw httpError(502, '上游返回了非 JSON 数据')
  }
}

export function queryEscape(value) {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+')
}

function randomString(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  let out = ''
  for (let i = 0; i < length; i += 1) out += chars[crypto.randomInt(chars.length)]
  return out
}

export function normalizeRoom(raw, { idPrefix = '' } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id ?? raw.roomid ?? raw.room_id ?? '').trim()
  if (!id) return null
  return {
    id: `${idPrefix}${id}`,
    platform: String(raw.platform || 'custom'),
    title: String(raw.title || '').replace(/<[^>]+>/g, '').trim(),
    author: String(raw.author ?? raw.uname ?? raw.nickname ?? '').trim(),
    cover: String(raw.cover || raw.keyframe || raw.pic || '').replace(/^http:/, 'https:'),
    streamUrl: String(raw.streamUrl || '').trim(),
    viewerCount: numOrZero(raw.viewerCount ?? raw.online ?? raw.user_count_str),
    pageUrl: String(raw.pageUrl || '').trim()
  }
}

export function normalizeRooms(list, options = {}) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const room = normalizeRoom(raw, options)
    if (!room || seen.has(room.id)) continue
    seen.add(room.id)
    out.push(room)
  }
  return out
}

export function normalizeBiliRoom(raw) {
  const roomId = String(raw?.roomid ?? raw?.room_id ?? '').trim()
  if (!roomId) return null
  return normalizeRoom({
    id: roomId,
    platform: 'bilibili',
    title: raw.title,
    author: raw.uname,
    cover: raw.cover || raw.keyframe || raw.pic,
    viewerCount: raw.online,
    pageUrl: `${BILI_REFERER}${roomId}`
  })
}

export function normalizeBiliPlayUrl(json) {
  if (!json || json.code !== 0) throw httpError(502, `B站取流失败（code=${json?.code ?? 'unknown'}）`)
  const data = json.data || {}
  if (data.live_status !== undefined && Number(data.live_status) !== 1) {
    throw httpError(409, '主播未开播')
  }
  const durl = Array.isArray(data.durl) ? data.durl : []
  const flvUrl = String(durl[0]?.url || '').trim()
  const hlsUrl = String(data.hls_url || '').trim()
  const streamUrl = (flvUrl || hlsUrl).replace(/^http:/, 'https:')
  if (!streamUrl) throw httpError(404, '该直播间当前没有可用流（可能已下播）')
  return {
    streamUrl,
    protocol: flvUrl ? 'flv' : 'hls',
    quality: Number(data.quality) || 0,
    formats: [...new Set(durl.map((entry) => entry?.format).filter(Boolean))]
  }
}

export function parseBiliRecommend(json) {
  if (Number(json?.code) !== 0) throw httpError(502, `B站推荐列表失败（code=${json?.code ?? 'unknown'}）`)
  const data = Array.isArray(json?.data)
    ? json.data
    : [
        ...(json?.data?.recommend_room_list || []),
        ...(json?.data?.ranking_list || []),
        ...(json?.data?.list || [])
      ]
  return normalizeRooms(data.map(normalizeBiliRoom))
}

export async function getBiliRooms() {
  let lastError = null
  for (const endpoint of [
    '/xlive/web-interface/v1/webMain/getList?platform=web',
    '/x/web-interface/live/room/popular?page=1&page_size=30',
    '/room/v1/Region/getList'
  ]) {
    try {
      const json = await getJson(`${BILI_API}${endpoint}`, { headers: { Referer: BILI_REFERER } })
      const rooms = parseBiliRecommend(json)
      if (rooms.length) return rooms
    } catch (err) {
      lastError = err
    }
  }
  throw lastError || httpError(502, 'B站未返回直播间')
}

export async function getBiliRoomsBySearch(keyword) {
  const query = new URLSearchParams({ search_type: 'live_room', keyword, page: '1' })
  const json = await getJson(`${BILI_API}/x/web-interface/search/type?${query}`, {
    headers: { Referer: 'https://search.bilibili.com/' }
  })
  if (Number(json?.code) !== 0) throw httpError(502, `B站搜索失败（code=${json?.code ?? 'unknown'}）`)
  return normalizeRooms((json?.data?.result || []).map(normalizeBiliRoom))
}

export async function getBiliStream(id) {
  const query = new URLSearchParams({ cid: String(id), qn: '80', platform: 'h5' })
  const json = await getJson(`${BILI_API}/room/v1/Room/playUrl?${query}`, {
    headers: { Referer: `${BILI_REFERER}${id}` }
  })
  return normalizeBiliPlayUrl(json)
}

async function ensureTtwid() {
  if (ttwidCache) return ttwidCache
  try {
    const reply = await request(TTWID_REGISTER, {
      method: 'POST',
      headers: { Referer: 'https://www.douyin.com/', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        region: 'cn',
        aid: 1768,
        needFid: false,
        service: 'www.douyin.com',
        union: true,
        cbUrlProtocol: 'https'
      })
    })
    const raw = Array.isArray(reply.headers['set-cookie'])
      ? reply.headers['set-cookie'].join('; ')
      : String(reply.headers['set-cookie'] || '')
    const match = raw.match(/(?:^|;\s*)ttwid=([^;]+)/)
    if (match) ttwidCache = `ttwid=${match[1]}`
  } catch {
    // 匿名设备标识非必需，取流失败时由上层给出明确提示。
  }
  return ttwidCache
}

async function douyinApi(path, extra, { origin = DY_API, referer = DY_REFERER } = {}) {
  const fp = `verify_${Date.now().toString(36)}_${randomString(24)}`
  const query = `${DY_BASE_QUERY}&verifyFp=${queryEscape(fp)}&fp=${queryEscape(fp)}&${extra}&msToken=${queryEscape(randomString(107))}`
  const cookie = `${await ensureTtwid()}; __ac_nonce=${randomString(21)}`.replace(/^; /, '')
  const reply = await request(`${origin}${path}?${query}`, {
    headers: { Referer: referer, Cookie: cookie }
  })
  if (reply.status !== 200) throw httpError(502, `抖音接口返回 HTTP ${reply.status}`)
  if (reply.headers['x-vc-bdturing-parameters'] !== undefined) {
    throw httpError(452, '抖音要求验证，暂无法读取直播数据')
  }
  let json
  try {
    json = JSON.parse(reply.text)
  } catch {
    throw httpError(502, '抖音返回了非 JSON 数据')
  }
  const nil = json?.search_nil_info || {}
  if (nil.type === 'verify_check' || nil.item === 'verify_check') {
    throw httpError(452, '抖音要求验证，暂无法读取直播数据')
  }
  if (Number(json?.status_code) !== 0) {
    throw httpError(452, `抖音接口状态异常（status_code=${json?.status_code ?? 'unknown'}）`)
  }
  return json
}

export function pickDouyinHls(stream) {
  const urls = [
    firstUrl(stream?.hls_pull_url),
    ...Object.values(stream?.hls_pull_url_map || {}).map(firstUrl),
    ...Object.values(stream?.sdk?.pull?.options?.qualities || []).map(firstUrl),
    ...Object.values(stream?.flv_pull_url || {}).map(firstUrl)
  ]
  return urls.find((url) => /^https?:\/\//i.test(url)) || ''
}

export function parseDouyinRoom(raw, { onAir = false } = {}) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  const status = Number(data?.status ?? data?.room_status)
  if (![0, 2].includes(status) || (onAir && status !== 0)) return null
  const streamUrl = pickDouyinHls(data.stream_url)
  const roomId = String(data?.owner?.web_rid || data?.id_str || '').trim()
  if (!roomId || !streamUrl) return null
  return normalizeRoom(
    {
      id: roomId,
      platform: 'douyin',
      title: data.title,
      author: data.owner?.nickname,
      cover: firstUrl(data.cover) || firstUrl(data.owner?.avatar_thumb),
      streamUrl,
      viewerCount: data.stats?.user_count_str,
      pageUrl: `${DY_ORIGIN}/${roomId}`
    },
    { idPrefix: 'douyin:' }
  )
}

export function parseDouyinSearch(json) {
  const rooms = []
  for (const entry of json?.data || []) {
    const raw = entry?.lives?.rawdata || entry?.rawdata || entry?.aweme_info
    if (!raw) continue
    try {
      const room = parseDouyinRoom(raw, { onAir: true })
      if (room) rooms.push(room)
    } catch {
      // 单条卡片解析失败不影响其它结果。
    }
  }
  return normalizeRooms(rooms)
}

export function parseDouyinRecommend(json) {
  const rawList = json?.data?.data || json?.data?.list || json?.data || []
  const rooms = []
  for (const raw of Array.isArray(rawList) ? rawList : []) {
    try {
      const room = parseDouyinRoom(raw?.rawdata || raw, { onAir: true })
      if (room) rooms.push(room)
    } catch {
      // 忽略坏卡片。
    }
  }
  return normalizeRooms(rooms)
}

export function parseDouyinEnter(json) {
  if (Number(json?.status_code) !== 0) {
    throw httpError(502, `抖音取流失败（status_code=${json?.status_code ?? 'unknown'}）`)
  }
  const data = json?.data || {}
  if (Number(data.room_status) !== 0) throw httpError(409, '主播未开播')
  for (const raw of Array.isArray(data.data) ? data.data : []) {
    try {
      const room = parseDouyinRoom(raw)
      if (room) return room
    } catch {
      // 继续尝试下一张卡片。
    }
  }
  throw httpError(404, '抖音未返回可用流')
}

export async function getDouyinRooms(keyword = '') {
  const extra = keyword
    ? `search_channel=aweme_live&keyword=${queryEscape(keyword)}&search_source=normal_search&query_correct_type=1&is_filter_search=0&offset=0&count=15&list_type=single`
    : 'count=15&refresh_index=1'
  const path = keyword ? '/aweme/v1/web/live/search/' : '/aweme/v1/web/live/list/'
  try {
    const json = await douyinApi(path, extra)
    const rooms = keyword ? parseDouyinSearch(json) : parseDouyinRecommend(json)
    if (!rooms.length) throw httpError(404, '抖音未返回直播间')
    return rooms
  } catch (err) {
    err.douyinUnavailable = true
    throw err
  }
}

export async function getDouyinStream(id) {
  const query = `aid=6383&app_name=douyin_web&live_id=1&device_platform=web&language=zh-CN&enter_from=web_live&cookie_enabled=true&screen_width=1920&screen_height=1080&browser_language=zh-CN&browser_platform=Win32&browser_name=Chrome&browser_version=130.0.0.0&web_rid=${queryEscape(id)}`
  const json = await douyinApi('/webcast/room/web/enter/', query, {
    origin: DY_ORIGIN,
    referer: `${DY_ORIGIN}/${id}`
  })
  const room = parseDouyinEnter(json)
  return { streamUrl: room.streamUrl, protocol: 'hls' }
}

export async function getRooms({ platform = 'all', keyword = '' } = {}) {
  const warnings = []
  const rooms = []
  if (platform === 'all' || platform === 'bilibili') {
    try {
      rooms.push(...(keyword ? await getBiliRoomsBySearch(keyword) : await getBiliRooms()))
    } catch (err) {
      if (platform !== 'all') throw err
      warnings.push(`B站直播间加载失败：${err.message}`)
    }
  }
  if (platform === 'all' || platform === 'douyin') {
    try {
      rooms.push(...(await getDouyinRooms(keyword)))
    } catch (err) {
      if (platform !== 'all') throw err
      warnings.push(`抖音直播间加载失败：${err.message}（可改用「自填源」或 B站）`)
    }
  }
  return { rooms: normalizeRooms(rooms), warnings }
}

export async function getStream(platform, id) {
  if (platform === 'bilibili') return getBiliStream(id)
  if (platform === 'douyin') return getDouyinStream(id)
  throw httpError(400, '不支持的平台')
}

export const __test = {
  normalizeRoom,
  normalizeRooms,
  normalizeBiliRoom,
  normalizeBiliPlayUrl,
  parseBiliRecommend,
  parseDouyinSearch,
  parseDouyinEnter,
  pickDouyinHls
}
