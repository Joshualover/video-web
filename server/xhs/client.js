// 小红书 Web 只读适配器：推荐流 / 搜索 / 笔记详情，字段归一化。
//
// 语义自建（MyDouyin 参考源码无小红书模式）：走 edith.xiaohongshu.com 的 Web API，
// 带 Cookie + sign.js 的占位签名。签名未被站点接受时会返回可读错误，而不是伪装成功。
// 写入操作（点赞/收藏/评论）不在范围内。
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { agentFor } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, httpError } from '../proxy-core.js'
import { DEFAULT_UA, signHeaders } from './sign.js'

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const COOKIE_FILE = path.join(DATA_DIR, 'xiaohongshu.json')
export const BRIDGE_FILE = path.join(DATA_DIR, 'xhs-bridge.json')
export const BRIDGE_MAX_AGE_MS = 24 * 60 * 60 * 1000 // 缓存 24 小时
const API_ORIGIN = 'https://edith.xiaohongshu.com'
const MAX_BODY = 8 * 1024 * 1024
const MAX_REDIRECTS = 3

export const CHANNELS = [
  { id: 'recommend', title: '推荐' },
  { id: 'follow', title: '关注' }
]

export class XhsError extends Error {
  constructor(status, message, code = '') {
    super(message)
    this.status = status
    this.code = code
  }
}

// ---- Cookie --------------------------------------------------------------

function normalizeCookie(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  if (text.length > 32768 || /[\r\n\0]/.test(text)) {
    throw httpError(400, 'Cookie 格式不对：过长或含控制字符')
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
  return text
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

export async function getCookieConfig() {
  const fromEnv = normalizeCookie(process.env.XHS_COOKIE || '')
  if (fromEnv) return { cookie: fromEnv }
  const saved = await readJson(COOKIE_FILE)
  if (saved?.cookie) return { cookie: normalizeCookie(saved.cookie) }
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

// ---- 出网 ----------------------------------------------------------------

function request(urlText, { method = 'GET', headers = {}, body = '', timeout = 15000, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let url
    try {
      url = new URL(urlText)
    } catch {
      reject(httpError(400, '无法解析的目标地址'))
      return
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      reject(httpError(400, '仅允许 http/https'))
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
          headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json, text/plain, */*', ...headers }
        },
        (res) => {
          const code = res.statusCode || 0
          if (code >= 300 && code < 400 && res.headers.location && redirects < MAX_REDIRECTS) {
            res.resume()
            request(new URL(res.headers.location, url).toString(), { method, headers, body, timeout, redirects: redirects + 1 }).then(resolve, reject)
            return
          }
          const chunks = []
          let total = 0
          res.on('data', (chunk) => {
            total += chunk.length
            if (total > MAX_BODY) {
              req.destroy(new Error('响应体超过 8MB 限制'))
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => resolve({ status: code, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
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

// POST 接口的业务参数放 body；sign.js 对 method+path+body 一起签名。
async function api(endpoint, { method = 'GET', body = '' } = {}) {
  const saved = await getCookieConfig()
  if (!saved) {
    throw new XhsError(401, '需要登录态：请先在设置里粘贴小红书 Cookie（游客接口已被站点关闭）')
  }
  const cookieHeader = saved.cookie
  const signature = signHeaders(method, endpoint, body, cookieHeader)
  const reply = await request(`${API_ORIGIN}${endpoint}`, {
    method,
    body,
    headers: {
      Referer: 'https://www.xiaohongshu.com/',
      Origin: 'https://www.xiaohongshu.com',
      Cookie: cookieHeader,
      ...signature,
      ...(method === 'POST' ? { 'Content-Type': 'application/json; charset=UTF-8' } : {})
    }
  })
  if (reply.status === 429) throw new XhsError(429, '小红书触发限流，请稍后再试')
  if (reply.status === 401 || reply.status === 403) {
    throw new XhsError(reply.status, '小红书拒绝了请求（签名或登录态无效）：骨架签名不等价于站点真实算法')
  }
  if (reply.status !== 200) throw new XhsError(502, `小红书接口返回 HTTP ${reply.status}`)
  if (!reply.text.trim()) {
    throw new XhsError(502, '小红书返回空响应（签名或登录态被拒），这与签名骨架的限制一致')
  }
  let json
  try {
    json = JSON.parse(reply.text)
  } catch {
    throw new XhsError(502, '小红书返回了非 JSON 数据（可能要求验证）')
  }
  if (json?.success === false || json?.code) {
    const msg = json.msg || json.message || '接口返回异常'
    throw new XhsError(502, `小红书接口异常：${msg}`)
  }
  return json?.data ?? json
}

// ---- 字段归一化 ----------------------------------------------------------

function firstUrl(addr) {
  if (typeof addr === 'string') return addr
  if (Array.isArray(addr)) {
    for (const item of addr) {
      const url = firstUrl(item)
      if (url) return url
    }
    return ''
  }
  if (Array.isArray(addr?.url_list)) return addr.url_list.find((u) => /^https?:/.test(u)) || ''
  if (addr?.url) return addr.url
  if (addr?.url_default) return addr.url_default
  return ''
}

/**
 * 归一化一条笔记（图文或视频）。
 * 小红书笔记结构：{ id, note_card: { title, desc, type, user, cover, image_list, video, interact_info } }
 */
export function normalizeNote(raw) {
  const card = raw?.note_card || raw || {}
  const noteId = raw?.id || card.note_id || card.id || ''
  if (!noteId) return null
  const type = card.type === 'video' ? 'video' : 'normal'
  const imageList = Array.isArray(card.image_list)
    ? card.image_list.map((im) => firstUrl(im)).filter(Boolean)
    : []
  const coverUrl = firstUrl(card.cover) || imageList[0] || ''
  const video = card.video || {}
  const stream = video.media?.stream || {}
  const playUrl = firstUrl(stream.h264) || firstUrl(video.play_url) || ''
  const info = card.interact_info || {}
  return {
    id: String(noteId),
    type,
    title: String(card.title || ''),
    desc: String(card.desc || ''),
    author: String(card.user?.nickname || card.user?.nick_name || ''),
    avatar: firstUrl(card.user?.avatar),
    cover: coverUrl,
    images: imageList,
    playUrl,
    duration: Number(video.duration) || 0,
    likes: Number(info.liked_count) || 0,
    collects: Number(info.collected_count) || 0,
    comments: Number(info.comment_count) || 0,
    pageUrl: `https://www.xiaohongshu.com/explore/${noteId}`
  }
}

export function normalizeNotes(items) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(items) ? items : []) {
    const item = normalizeNote(raw)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

// 从 homefeed / 搜索的多种包裹结构里取出 note 列表。
export function extractNotes(json) {
  const candidates = [json?.items, json?.notes, json?.data?.items, json?.data?.notes]
  for (const list of candidates) {
    if (Array.isArray(list) && list.length) {
      const notes = normalizeNotes(list.map((entry) => (entry?.note_card ? entry : { note_card: entry?.note || entry })))
      if (notes.length) return notes
    }
  }
  return normalizeNotes(json?.items || [])
}

// ---- ego-browser 桥接缓存 -------------------------------------------------

// 读取由 scripts/xhs-bridge.mjs（ego-browser）导出的真实数据，签名 API 无法用时作为数据源。
async function readBridge() {
  const data = await readJson(BRIDGE_FILE)
  if (!data || !Array.isArray(data.feed) || !data.feed.length) return null
  if (data.exportedAt && Date.now() - Number(data.exportedAt) > BRIDGE_MAX_AGE_MS) return null
  return data
}

function normalizeBridgeNote(raw) {
  if (!raw || !raw.id) return null
  return {
    id: String(raw.id),
    type: String(raw.type || 'normal'),
    title: String(raw.title || ''),
    desc: String(raw.desc || ''),
    author: String(raw.author || ''),
    avatar: String(raw.avatar || ''),
    cover: String(raw.cover || ''),
    images: Array.isArray(raw.images) ? raw.images : [],
    playUrl: '',
    duration: 0,
    likes: Number(raw.likes) || 0,
    collects: Number(raw.collects) || 0,
    comments: Number(raw.comments) || 0,
    pageUrl: String(raw.pageUrl || `https://www.xiaohongshu.com/explore/${raw.id}`)
  }
}

// ---- 取数动作 ------------------------------------------------------------

export async function getFeed({ channel = 'recommend', cursor = '' } = {}) {
  if (channel !== 'recommend') throw httpError(400, '未知的小红书频道')
  const bridge = await readBridge()
  if (bridge) {
    const items = bridge.feed.map(normalizeBridgeNote).filter(Boolean)
    return { items, nextCursor: '', hasMore: false, source: 'bridge' }
  }
  const body = JSON.stringify({ cursor_score: cursor || '', num: 20, refresh_type: 1, note_index: 0 })
  const json = await api('/api/sns/web/v1/homefeed', { method: 'POST', body })
  const items = extractNotes(json)
  return { items, nextCursor: String(json?.cursor || ''), hasMore: Boolean(json?.has_more), source: 'api' }
}

export async function searchNotes({ wd, cursor = '' } = {}) {
  if (!wd) throw httpError(400, '缺少搜索关键词')
  const bridge = await readBridge()
  if (bridge) {
    // 桥接缓存本地搜索：优先 search 结果，否则在 feed 里按关键词过滤标题/简介/作者
    const pool = bridge.search?.length ? bridge.search : bridge.feed
    const q = wd.trim().toLowerCase()
    const matched = pool.filter((n) => !q || [n.title, n.desc, n.author].some((v) => String(v || '').toLowerCase().includes(q)))
    return { items: matched.map(normalizeBridgeNote).filter(Boolean), hasMore: false, nextCursor: '', source: 'bridge' }
  }
  const body = JSON.stringify({ keyword: wd, page: Number(cursor) || 1, page_size: 20, search_type: 'note' })
  const json = await api('/api/sns/web/v1/search/notes', { method: 'POST', body })
  const items = extractNotes(json)
  return { items, hasMore: items.length >= 20, nextCursor: String((Number(cursor) || 1) + 1), source: 'api' }
}

export async function getNoteDetail(id) {
  const noteId = String(id || '').trim()
  if (!noteId) throw httpError(400, '缺少笔记 id')
  const bridge = await readBridge()
  if (bridge) {
    const found = bridge.feed.find((n) => String(n.id) === noteId)
    if (found) return normalizeBridgeNote(found)
    if (bridge.note && String(bridge.note.id) === noteId) return normalizeBridgeNote(bridge.note)
  }
  const body = JSON.stringify({ note_id: noteId })
  const json = await api('/api/sns/web/v1/feed', { method: 'POST', body })
  const raw = json?.items?.[0] || json?.note || json
  const item = normalizeNote(raw)
  if (!item) throw new XhsError(404, '未找到该笔记')
  return item
}

export const __test = { normalizeCookie, normalizeNote, extractNotes, firstUrl }
