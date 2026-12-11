// TikTok Web API 只读客户端：For You / 搜索 / 视频详情。
// 语义参考 MyDouyin internal/tiktok（Apache-2.0），按 Node/Web 场景重写：
// 统一走 VOD_HTTP_PROXY、X-Bogus 本地签名、Cookie 不落进前端。
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { agentFor, proxyStatus } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, httpError } from '../proxy-core.js'
import { DEFAULT_UA, signXBogus } from './sign.js'
import { CHANNELS } from './constants.js'

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const COOKIE_FILE = path.join(DATA_DIR, 'tiktok.json')
const API_ORIGIN = 'https://www.tiktok.com'
const MAX_BODY = 8 * 1024 * 1024
const MAX_REDIRECTS = 3
const MAX_COOKIE_LENGTH = 32 * 1024

const BASE_QUERY =
  'aid=1988&app_language=en&app_name=tiktok_web&browser_language=en-US' +
  '&browser_name=Mozilla&browser_online=true&browser_platform=Win32' +
  '&cookie_enabled=true&device_platform=web_pc&os=windows' +
  '&priority_region=US&region=US&tz_name=America/New_York'

function queryEscape(value) {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+')
}

export function normalizeCookie(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (text.length > MAX_COOKIE_LENGTH || /[\r\n\u0000]/.test(text)) {
    throw httpError(400, 'Cookie 格式不对：超过 32KB 或包含控制字符')
  }
  if (text.startsWith('[')) {
    let list
    try {
      list = JSON.parse(text)
    } catch {
      throw httpError(400, 'Cookie JSON 无法解析')
    }
    if (!Array.isArray(list) || list.length > 200) throw httpError(400, 'Cookie JSON 格式不对')
    return list
      .filter((item) => item && item.name && !/[;=\r\n]/.test(String(item.name)))
      .map((item) => `${item.name}=${String(item.value ?? '').replace(/[;\r\n]/g, '')}`)
      .join('; ')
  }
  if (!text.includes('=')) throw httpError(400, 'Cookie 格式不对')
  return text.replace(/^Cookie:\s*/i, '')
}

function cookieValue(cookie, name) {
  for (const part of String(cookie).split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return ''
}

async function readCookieFile() {
  try {
    const stat = await fs.stat(COOKIE_FILE)
    if (stat.size > MAX_COOKIE_LENGTH) throw httpError(400, 'Cookie 文件超过 32KB')
    return JSON.parse(await fs.readFile(COOKIE_FILE, 'utf8'))
  } catch (err) {
    if (err?.code === 'ENOENT') return null
    throw err
  }
}

export async function getCookieConfig() {
  const fromEnv = normalizeCookie(process.env.TIKTOK_COOKIE || '')
  if (fromEnv) return { cookie: fromEnv, source: 'env' }
  const saved = await readCookieFile()
  if (saved?.cookie) return { cookie: normalizeCookie(saved.cookie), source: 'file' }
  return null
}

export async function saveCookie(raw) {
  const cookie = normalizeCookie(raw)
  if (!cookie) throw httpError(400, 'Cookie 不能为空')
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.writeFile(COOKIE_FILE, JSON.stringify({ cookie }), { mode: 0o600 })
  return { ok: true }
}

export async function clearCookie() {
  await fs.unlink(COOKIE_FILE).catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
  return { ok: true }
}

export function requireProxy() {
  if (proxyStatus().enabled && agentFor(`${API_ORIGIN}/`)) return
  throw httpError(
    503,
    'TikTok 需要海外出口：请配置 VOD_HTTP_PROXY（例如 http://127.0.0.1:7890），未配置代理时不会直连以免静默失败'
  )
}

function request(urlText, { method = 'GET', headers = {}, body = '', timeout = 20000, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let url
    try {
      url = new URL(urlText)
    } catch {
      reject(httpError(400, '无法解析的 TikTok 地址'))
      return
    }
    assertPublicTarget(url.toString()).then(
      () => {
        const lib = url.protocol === 'https:' ? https : http
        const req = lib.request(
          url,
          {
            method,
            agent: agentFor(url),
            rejectUnauthorized: !ALLOW_INSECURE_TLS,
            timeout,
            headers: {
              'User-Agent': DEFAULT_UA,
              Accept: 'application/json, text/plain, */*',
              'Accept-Language': 'en-US,en;q=0.9',
              ...headers
            }
          },
          (res) => {
            const status = res.statusCode || 0
            if (status >= 300 && status < 400 && res.headers.location && redirects < MAX_REDIRECTS) {
              res.resume()
              request(new URL(res.headers.location, url).toString(), { method, headers, body, timeout, redirects: redirects + 1 }).then(resolve, reject)
              return
            }
            const chunks = []
            let total = 0
            res.on('data', (chunk) => {
              total += chunk.length
              if (total > MAX_BODY) req.destroy(new Error('TikTok 响应超过 8MB'))
              else chunks.push(chunk)
            })
            res.on('end', () =>
              resolve({ status, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') })
            )
            res.on('error', reject)
          }
        )
        req.on('timeout', () => req.destroy(new Error('TikTok 请求超时')))
        req.on('error', reject)
        if (body) req.write(body)
        req.end()
      },
      reject
    )
  })
}

function signedUrl(apiPath, extra) {
  const query = extra ? `${BASE_QUERY}&${extra}` : BASE_QUERY
  const signature = signXBogus(query, DEFAULT_UA)
  return `${API_ORIGIN}${apiPath}?${query}&X-Bogus=${queryEscape(signature)}`
}

async function api(apiPath, extra = '') {
  requireProxy()
  const saved = await getCookieConfig()
  const cookie = saved?.cookie || 'ttwid=1'
  const reply = await request(signedUrl(apiPath, extra), {
    headers: { Referer: `${API_ORIGIN}/`, Cookie: cookie }
  })
  if (reply.status === 429) throw httpError(429, 'TikTok 触发限流，请稍后再试')
  if (reply.status === 401 || reply.status === 403) {
    throw httpError(452, 'TikTok 拒绝访问或要求人机验证：请更新 Cookie / 更换出口 IP 后重试')
  }
  if (reply.status !== 200) throw httpError(502, `TikTok 接口返回 HTTP ${reply.status}`)
  if (!reply.text.trim()) throw httpError(452, 'TikTok 返回空响应，通常是风控验证或签名被拒')
  if (/^\s*</.test(reply.text) || /text\/html/i.test(reply.headers['content-type'] || '')) {
    throw httpError(452, 'TikTok 返回了验证页面，请更新 Cookie / 更换出口 IP 后重试')
  }
  let json
  try {
    json = JSON.parse(reply.text)
  } catch {
    throw httpError(502, 'TikTok 返回了非 JSON 数据')
  }
  const code = Number(json?.statusCode ?? json?.status_code ?? 0)
  if (code !== 0) {
    const message = json.statusMsg || json.status_msg || '未知错误'
    if (/captcha|verify|风控/i.test(message)) throw httpError(452, `TikTok 要求人机验证：${message}`)
    throw httpError(502, `TikTok 接口状态异常：${message}`)
  }
  return json
}

function firstHttpUrl(value) {
  if (Array.isArray(value)) return value.find((item) => /^https?:\/\//.test(String(item))) || ''
  return /^https?:\/\//.test(String(value || '')) ? String(value) : ''
}

function pickPlayUrl(item) {
  const video = item?.video || {}
  const gears = Array.isArray(video.bitrateInfo) ? video.bitrateInfo : []
  let fallback = firstHttpUrl(video.playAddr) || firstHttpUrl(video.downloadAddr)
  let best = ''
  let bestSize = 0
  for (const gear of gears) {
    const url = firstHttpUrl(gear?.PlayAddr?.UrlList || gear?.playAddr?.urlList)
    if (!url) continue
    if (!fallback) fallback = url
    const size = Number(gear?.PlayAddr?.DataSize ?? gear?.playAddr?.dataSize) || 0
    if (size > bestSize) {
      best = url
      bestSize = size
    }
  }
  return best || fallback
}

export function normalizeItem(raw) {
  if (!raw?.id) return null
  const video = raw.video || {}
  const stats = raw.statsV2 || raw.stats || {}
  const playUrl = pickPlayUrl(raw)
  if (!playUrl) return null
  return {
    id: String(raw.id),
    desc: String(raw.desc || ''),
    author: String(raw.author?.nickname || raw.author?.uniqueId || ''),
    avatar: firstHttpUrl(raw.author?.avatarThumb || raw.author?.avatarMedium),
    cover: firstHttpUrl(video.cover) || firstHttpUrl(video.originCover) || firstHttpUrl(video.dynamicCover),
    playUrl,
    duration: Number(video.duration) || 0,
    likes: Number(stats.diggCount) || 0,
    comments: Number(stats.commentCount) || 0,
    pageUrl: `${API_ORIGIN}/@${raw.author?.uniqueId || 'user'}/video/${raw.id}`
  }
}

export function normalizeItems(list) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const item = normalizeItem(raw)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

export function normalizeSearchEntries(entries) {
  const list = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry?.item) list.push(entry.item)
    if (entry?.aweme_info) list.push(entry.aweme_info)
    if (Array.isArray(entry?.aweme_list)) list.push(...entry.aweme_list)
  }
  return normalizeItems(list)
}

export async function getFeed({ cursor = '', path = '' } = {}) {
  const selected = path && /^\/api\/[\w/]+$/.test(path) ? path : '/api/recommend/item_list/'
  const extra = selected.includes('explore')
    ? 'count=16&categoryType=120'
    : `count=15&from_page=fyp${cursor ? `&cursor=${queryEscape(cursor)}` : ''}`
  let json = await api(selected, extra)
  let items = normalizeItems(json.itemList || json.aweme_list)
  let usedPath = selected
  if (!items.length && selected === '/api/recommend/item_list/') {
    usedPath = '/api/explore/item_list/'
    json = await api(usedPath, 'count=16&categoryType=120')
    items = normalizeItems(json.itemList || json.aweme_list)
  }
  if (!items.length) {
    throw httpError(452, `TikTok ${usedPath} 返回空列表：接口失效、需要登录或触发风控；可用 /api/tiktok/video?id= 单独取流验证`)
  }
  return { items, nextCursor: String(json.cursor || ''), hasMore: Boolean(json.hasMore), path: usedPath }
}

export async function searchVideos({ keyword, offset = 0 } = {}) {
  if (!keyword) throw httpError(400, '缺少搜索关键词')
  const json = await api('/api/search/general/full/', `keyword=${queryEscape(keyword)}&offset=${offset}&count=12`)
  const next = Number(json.cursor) || 0
  const items = normalizeSearchEntries(json.data)
  return {
    items,
    nextCursor: next > offset ? String(next) : '',
    hasMore: Number(json.has_more) > 0 && next > offset
  }
}

export async function getVideo(id) {
  if (!id || !/^[\w-]+$/.test(String(id))) throw httpError(400, '视频 ID 非法')
  const json = await api('/api/item/detail/', `itemId=${queryEscape(id)}`)
  const item = normalizeItem(json?.itemInfo?.itemStruct)
  if (!item) throw httpError(502, 'TikTok 视频详情没有可用播放地址')
  return item
}

export { CHANNELS }
export const __test = { BASE_QUERY, normalizeCookie, normalizeItem, normalizeSearchEntries, signedUrl }
