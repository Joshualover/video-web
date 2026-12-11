// B站只读 Web API 客户端：游客设备指纹、WBI 签名、推荐/热门/搜索/详情/取流。
// 语义参考 MyDouyin internal/bili（Apache-2.0），用纯 JS 重写，不引入 Go 代码。
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import http from 'node:http'
import https from 'node:https'
import { agentFor } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, httpError } from '../proxy-core.js'
import { clearWbiCache, ensureWbiKey, signWbi, wbiEncodeQuery } from './sign.js'

const BASE_URL = 'https://api.bilibili.com'
const REFERER = 'https://www.bilibili.com/'
const SEARCH_REFERER = 'https://search.bilibili.com/'
const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const DEVICE_FILE = path.join(DATA_DIR, 'bilibili-device.json')
const COOKIE_FILE = path.join(DATA_DIR, 'bilibili.json')
const MAX_JSON_BYTES = 8 * 1024 * 1024
const MAX_COOKIE_BYTES = 32 * 1024

export class BiliError extends Error {
  constructor(code, message, status = 502) {
    super(message)
    this.code = code
    this.status = status
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function int(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0
  const raw = String(value ?? '').trim()
  if (!raw || raw === '-' || raw === '--') return 0
  const plain = Number(raw)
  if (Number.isFinite(plain)) return Math.trunc(plain)
  const match = raw.match(/^([\d.]+)\s*万$/)
  return match ? Math.trunc(Number(match[1]) * 10000) : 0
}

function text(value) {
  return String(value ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim()
}

function imageUrl(value) {
  const raw = String(value || '')
  if (!raw) return ''
  if (raw.startsWith('//')) return `https:${raw}`
  return raw.startsWith('http://') ? `https://${raw.slice(7)}` : raw
}

function duration(value) {
  const raw = String(value ?? '')
  if (raw.includes(':')) {
    return raw.split(':').map(Number).reduce((total, part) => total * 60 + (Number.isFinite(part) ? part : 0), 0)
  }
  return int(value)
}

function cleanCookie(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  if (Buffer.byteLength(raw, 'utf8') > MAX_COOKIE_BYTES) throw httpError(400, 'Cookie 不能超过 32KB')
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw)) throw httpError(400, 'Cookie 不能包含控制字符')
  return raw.trim()
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

async function writeJson(file, value) {
  await fs.mkdir(DATA_DIR, { recursive: true })
  const temp = `${file}.tmp`
  await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 })
  await fs.rename(temp, file)
}

export async function getCookieConfig() {
  const fromEnv = cleanCookie(process.env.BILIBILI_COOKIE || '')
  if (fromEnv) return { cookie: fromEnv, source: 'env' }
  const saved = await readJson(COOKIE_FILE)
  const cookie = cleanCookie(saved?.cookie || '')
  return cookie ? { cookie, source: 'file' } : null
}

export async function saveCookie(raw) {
  const cookie = cleanCookie(raw)
  if (!cookie) throw httpError(400, 'Cookie 不能为空')
  await writeJson(COOKIE_FILE, { cookie })
  return { ok: true, configured: true }
}

export async function clearCookie() {
  await fs.unlink(COOKIE_FILE).catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
  return { ok: true, configured: false }
}

async function ensureBuvid() {
  const saved = await readJson(DEVICE_FILE)
  if (saved?.buvid3) return { buvid3: saved.buvid3, buvid4: saved.buvid4 || '' }
  let reply
  try {
    reply = await request(`${BASE_URL}/x/frontend/finger/spi`, { referer: REFERER })
  } catch {
    return { buvid3: '', buvid4: '' }
  }
  const data = reply.json?.data || {}
  if (reply.json?.code !== 0 || !data.b_3) return { buvid3: '', buvid4: '' }
  const device = { buvid3: data.b_3, buvid4: data.b_4 || '' }
  await writeJson(DEVICE_FILE, device).catch(() => {})
  return device
}

async function cookieHeader({ withCookie = true } = {}) {
  const device = await ensureBuvid()
  const parts = []
  if (device.buvid3) parts.push(`buvid3=${device.buvid3}`)
  if (device.buvid4) parts.push(`buvid4=${device.buvid4}`)
  if (withCookie) {
    const session = await getCookieConfig()
    if (session?.cookie) parts.push(session.cookie)
  }
  return parts.join('; ')
}

function request(urlText, { query = null, referer = REFERER, cookie = '', timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    let url
    try {
      url = new URL(urlText)
      if (query) {
        for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
      }
    } catch {
      reject(httpError(400, 'B站接口地址非法'))
      return
    }
    assertPublicTarget(url.toString()).then(
      () => {
        const lib = url.protocol === 'https:' ? https : http
        const req = lib.request(
          url,
          {
            method: 'GET',
            agent: agentFor(url),
            rejectUnauthorized: !ALLOW_INSECURE_TLS,
            timeout,
            headers: {
              'User-Agent': DEFAULT_UA,
              Accept: 'application/json, text/plain, */*',
              'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
              Referer: referer,
              ...(cookie ? { Cookie: cookie } : {})
            }
          },
          (res) => {
            const chunks = []
            let size = 0
            res.on('data', (chunk) => {
              size += chunk.length
              if (size <= MAX_JSON_BYTES) chunks.push(chunk)
            })
            res.on('end', () => {
              const status = res.statusCode || 0
              const raw = Buffer.concat(chunks).toString('utf8')
              if (status === 412) return resolve({ status, json: { code: -412, message: 'HTTP 412' }, raw })
              if (status < 200 || status >= 300) {
                return reject(new BiliError(status, `B站接口返回 HTTP ${status}`, 502))
              }
              if (raw.trim().startsWith('<')) {
                return resolve({ status, json: { code: -352, message: '返回了验证页面' }, raw })
              }
              try {
                resolve({ status, json: raw ? JSON.parse(raw) : {}, raw })
              } catch {
                reject(new BiliError(-1, 'B站接口返回了非 JSON 数据'))
              }
            })
            res.on('error', reject)
          }
        )
        req.on('timeout', () => req.destroy(new Error('B站接口请求超时')))
        req.on('error', reject)
        req.end()
      },
      reject
    )
  })
}

function apiError(code, message) {
  if (code === -412) return new BiliError(code, 'B站限流（-412），请稍后再试', 429)
  if (code === -352) return new BiliError(code, '触发B站风控（-352），请稍后再试', 429)
  if (code === -403) return new BiliError(code, 'B站拒绝访问（-403），请稍后重试', 403)
  return new BiliError(code, `B站接口错误（${code}）：${message || '未知错误'}`)
}

async function api(path, params = {}, { sign = false, referer = REFERER, withCookie = true } = {}) {
  const cookie = await cookieHeader({ withCookie })
  let refreshedWbi = false
  for (let attempt = 0; attempt <= 2; attempt += 1) {
    let query = params
    if (sign) {
      const key = await ensureWbiKey(
        async () => {
          const nav = await request(`${BASE_URL}/x/web-interface/nav`, { referer, cookie })
          return nav.json
        },
        { force: refreshedWbi }
      )
      query = signWbi(params, key)
    }
    const reply = await request(`${BASE_URL}${path}`, { query, referer, cookie })
    const code = Number(reply.json?.code || 0)
    if (code === 0) return reply.json?.data ?? {}
    if (code === -412 && attempt < 2) {
      await sleep((attempt + 1) * 1500)
      continue
    }
    if (sign && !refreshedWbi && (code === -352 || code === -403)) {
      refreshedWbi = true
      clearWbiCache()
      continue
    }
    throw apiError(code, reply.json?.message || reply.json?.msg)
  }
  throw apiError(-412, '重试后仍被限流')
}

export function normalizeVideo(raw, extra = {}) {
  const item = raw || {}
  const author = item.owner?.name || item.author || item.name || ''
  const bvid = String(item.bvid || '').trim()
  return {
    id: int(item.aid || item.id || bvid),
    bvid,
    cid: int(item.cid),
    title: text(item.title),
    cover: imageUrl(item.pic || item.cover),
    author: text(author),
    avatar: imageUrl(item.owner?.face || item.upic || item.face),
    duration: duration(item.duration),
    views: int(item.stat?.view ?? item.play),
    likes: int(item.stat?.like ?? item.like),
    desc: text(item.desc || item.description),
    pages: Array.isArray(item.pages) ? item.pages.map(normalizePage) : [],
    playUrl: '',
    qualities: [],
    pageUrl: bvid ? `https://www.bilibili.com/video/${bvid}/` : '',
    ...extra
  }
}

function normalizePage(page, index) {
  const raw = page || {}
  return {
    cid: int(raw.cid),
    index: int(raw.page) || index + 1,
    part: text(raw.part) || `P${index + 1}`,
    duration: duration(raw.duration),
    width: int(raw.dimension?.width),
    height: int(raw.dimension?.height)
  }
}

function listPayload(data, keys) {
  for (const key of keys) {
    if (Array.isArray(data?.[key])) return data[key]
  }
  return []
}

export async function getFeed({ kind = 'recommend', page = 1 } = {}) {
  const feedPage = Math.max(1, int(page) || 1)
  let data
  let hasMore = feedPage < 10
  if (kind === 'popular') {
    data = await api('/x/web-interface/popular', { pn: feedPage, ps: 20 })
    hasMore = !data?.no_more
  } else {
    data = await api('/x/web-interface/wbi/index/top/feed/rcmd', {
      version: 1,
      feed_version: 'V8',
      homepage_ver: 1,
      ps: 20,
      fresh_idx: feedPage,
      brush: feedPage,
      fresh_type: 4
    }, { sign: true })
  }
  const items = listPayload(data, kind === 'popular' ? ['list'] : ['item'])
    .filter((item) => !item?.goto || item.goto === 'av')
    .map((item) => normalizeVideo(item))
    .filter((item) => item.bvid && item.title)
  return { items, page: feedPage, hasMore }
}

export async function searchVideos({ keyword, page = 1 } = {}) {
  const wd = String(keyword || '').trim()
  if (!wd) throw httpError(400, '缺少搜索关键词')
  const targetPage = Math.max(1, int(page) || 1)
  const data = await api('/x/web-interface/wbi/search/type', {
    search_type: 'video',
    keyword: wd,
    page: targetPage
  }, { sign: true, referer: SEARCH_REFERER })
  const items = listPayload(data, ['result'])
    .map((item) => normalizeVideo(item))
    .filter((item) => item.bvid && item.title)
  return { items, page: targetPage, hasMore: targetPage < int(data?.numPages || 1) }
}

export async function getDetail(bvid) {
  const id = String(bvid || '').trim()
  if (!id) throw httpError(400, '缺少 bvid')
  const data = await api('/x/web-interface/wbi/view', { bvid: id }, {
    sign: true,
    referer: `https://www.bilibili.com/video/${id}/`
  })
  const video = normalizeVideo(data)
  const pages = listPayload(data, ['pages']).map(normalizePage)
  return { ...video, pages, cid: video.cid || pages[0]?.cid || 0 }
}

export async function getPlay({ bvid, cid, qn } = {}) {
  const id = String(bvid || '').trim()
  const pageCid = int(cid)
  if (!id || !pageCid) throw httpError(400, '缺少 bvid 或 cid')
  const config = await getCookieConfig()
  const preferred = int(qn) || 0
  const useHighQuality = Boolean(config) || preferred >= 80
  const query = {
    bvid: id,
    cid: pageCid,
    qn: preferred || (useHighQuality ? 80 : 64),
    fnval: 1,
    fnver: 0,
    fourk: 0
  }
  const data = await api('/x/player/wbi/playurl', query, {
    sign: true,
    referer: `https://www.bilibili.com/video/${id}/`
  })
  const durl = listPayload(data, ['durl'])[0] || {}
  const qualityMap = { 16: '360P', 32: '480P', 64: '720P', 74: '720P60', 80: '1080P', 116: '1080P+', 120: '4K' }
  const quality = int(data.quality) || query.qn
  const accepted = Array.isArray(data.accept_quality)
    ? data.accept_quality.filter((value) => int(value) <= 80).map((value) => ({ qn: int(value), label: qualityMap[int(value)] || `${int(value)}` }))
    : []
  if (!accepted.some((item) => item.qn === quality)) accepted.unshift({ qn: quality, label: qualityMap[quality] || `${quality}` })
  return {
    playUrl: String(durl.url || ''),
    qualities: accepted,
    quality,
    qualityLabel: qualityMap[quality] || `${quality}`,
    timelength: int(data.timelength),
    format: text(data.format)
  }
}

export function encodeQueryForTest(params) {
  return wbiEncodeQuery(params)
}
