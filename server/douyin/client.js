// 抖音 web 接口适配器：只做读取（推荐流 / 精选 / 搜索 / 取播放地址）。
//
// 语义参考 MyDouyin 的 internal/dy（Apache-2.0）：baseQuery、verifyFp/msToken、
// a_bogus 签名、ttwid 匿名设备、字段归一化。这里按 Node/Web 场景重写，不复制 Go 源码。
// 写入操作（点赞/关注/评论）与图文/直播的完整交互不在本轮范围内。
import http from 'node:http'
import https from 'node:https'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { agentFor } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, httpError } from '../proxy-core.js'
import { DEFAULT_UA, signAbogus } from './sign.js'

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const COOKIE_FILE = path.join(DATA_DIR, 'douyin.json')
const DEVICE_FILE = path.join(DATA_DIR, 'douyin-device.json')
const API_ORIGIN = 'https://www.douyin.com'
const TTWID_REGISTER = 'https://ttwid.bytedance.com/ttwid/union/register/'
const MAX_BODY = 8 * 1024 * 1024
const MAX_REDIRECTS = 3

// 与 UA 里的 Chrome/130 必须一致：a_bogus 的字段里有浏览器版本号。
const BASE_QUERY =
  'device_platform=webapp&aid=6383&channel=channel_pc_web&pc_client_type=1&version_code=190500&version_name=19.5.0&cookie_enabled=true&screen_width=1920&screen_height=1080&browser_language=zh-CN&browser_platform=Win32&browser_name=Chrome&browser_version=130.0.0.0&browser_online=true&engine_name=Blink&engine_version=130.0.0.0&os_name=Windows&os_version=10&cpu_core_num=8&device_memory=8&platform=PC'

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const TOKEN_CHARS = ALNUM + '-_'

// url.QueryEscape 的口径：空格是 '+'，除 A-Za-z0-9-_.~ 外全部转义。
function queryEscape(value) {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, '+')
}

function randomString(n, chars) {
  let out = ''
  for (let i = 0; i < n; i++) out += chars[crypto.randomInt(chars.length)]
  return out
}

function verifyFp() {
  return 'verify_' + Date.now().toString(36) + '_' + [8, 4, 4, 4, 12].map((n) => randomString(n, ALNUM)).join('_')
}

export const CHANNELS = [
  { id: 'recommend', title: '推荐', kind: 'feed' },
  { id: 'picks', title: '精选', kind: 'grid' }
]

export const PICKS_TABS = [
  { value: '', label: '全部' },
  { value: '100000', label: '公开课' },
  { value: '300205', label: '游戏' },
  { value: '300206', label: '二次元' },
  { value: '300209', label: '音乐' },
  { value: '300215', label: '影视' },
  { value: '300204', label: '美食' },
  { value: '300213', label: '知识' },
  { value: '300214', label: '小剧场' },
  { value: '300216', label: '生活vlog' },
  { value: '300207', label: '体育' },
  { value: '300221', label: '旅行' },
  { value: '300217', label: '亲子' },
  { value: '300220', label: '动物' },
  { value: '300219', label: '三农' },
  { value: '300218', label: '汽车' },
  { value: '300222', label: '美妆穿搭' }
]

export class DouyinError extends Error {
  constructor(status, message, code = '') {
    super(message)
    this.status = status
    this.code = code
  }
}

// ---- Cookie / 匿名设备 ----------------------------------------------------

// 支持两种粘贴格式：整段 Cookie 头，或浏览器插件导出的 [{name,value}] JSON。
function normalizeCookie(raw) {
  const text = String(raw || '').trim()
  if (!text) return ''
  // 抖音登录态 Cookie 带一长串风控/设备字段，实测可超 8KB，上限留到 32KB。
  if (text.length > 32768 || /[\r\n\0]/.test(text)) {
    throw httpError(400, 'Cookie 格式不对：过长或含换行')
  }
  const trimmed = text.startsWith('[') ? text : ''
  if (trimmed) {
    let list
    try {
      list = JSON.parse(trimmed)
    } catch {
      throw httpError(400, 'Cookie JSON 无法解析')
    }
    if (!Array.isArray(list) || list.length > 200) throw httpError(400, 'Cookie JSON 格式不对')
    return list
      .filter((item) => item && item.name && !/[;=\r\n]/.test(String(item.name)))
      .map((item) => `${item.name}=${String(item.value ?? '').replace(/[;\r\n]/g, '')}`)
      .join('; ')
  }
  if (!/^[^\r\n]+$/.test(text) || !text.includes('=')) throw httpError(400, 'Cookie 格式不对')
  return text
}

function cookieValue(cookie, name) {
  for (const part of String(cookie).split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return ''
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    return null
  }
}

export async function getCookieConfig() {
  const fromEnv = normalizeCookie(process.env.DOUYIN_COOKIE || '')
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

async function session() {
  const saved = await getCookieConfig()
  if (saved) {
    return {
      cookie: saved.cookie,
      msToken: cookieValue(saved.cookie, 'msToken'),
      verifyFp: cookieValue(saved.cookie, 'verifyFp'),
      kind: 'cookie'
    }
  }
  const device = await readJson(DEVICE_FILE)
  if (device?.ttwid && new Date(device.expires).getTime() > Date.now() + 3600e3) {
    return { cookie: `ttwid=${device.ttwid}`, kind: 'device' }
  }
  await registerDevice()
  const fresh = await readJson(DEVICE_FILE)
  return { cookie: fresh?.ttwid ? `ttwid=${fresh.ttwid}` : '', kind: fresh?.ttwid ? 'device' : 'anon' }
}

async function registerDevice() {
  const body = JSON.stringify({
    region: 'cn',
    aid: 1768,
    needFid: false,
    service: 'www.ixigua.com',
    migrate_info: { ticket: '', source: 'node' },
    cbUrlProtocol: 'https',
    union: true
  })
  const reply = await request(TTWID_REGISTER, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', Referer: 'https://www.ixigua.com/' },
    timeout: 10000
  })
  const rawCookies = Array.isArray(reply.headers['set-cookie'])
    ? reply.headers['set-cookie'].join('; ')
    : String(reply.headers['set-cookie'] || '')
  const match = rawCookies.match(/(?:^|;\s*)ttwid=([^;]+)/)
  if (!match) throw new DouyinError(502, '抖音设备标识注册失败，稍后再试')
  const maxAge = Number(rawCookies.match(/Max-Age=(\d+)/)?.[1]) || 0
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.writeFile(
    DEVICE_FILE,
    JSON.stringify({
      ttwid: match[1],
      expires: new Date(Date.now() + (maxAge || 30 * 86400) * 1000).toISOString()
    }),
    { mode: 0o600 }
  ).catch(() => {})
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
    // 每次跳转都重新校验，防 DNS rebinding / 借跳转打内网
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

function signedQuery(extra, sessionData, body = '') {
  const fp = sessionData.verifyFp || verifyFp()
  let q = BASE_QUERY
  if (!sessionData.verifyFp) q += `&verifyFp=${queryEscape(fp)}&fp=${queryEscape(fp)}`
  if (extra) q += `&${extra}`
  const ms = sessionData.msToken || randomString(107, TOKEN_CHARS)
  q += `&msToken=${queryEscape(ms)}`
  q += `&a_bogus=${queryEscape(signAbogus(q, body))}`
  return q
}

async function api(path, extra, { method = 'GET', body = '', follow = null } = {}) {
  const s = await session()
  const q = signedQuery(extra, s, body)
  const reply = await request(`${API_ORIGIN}${path}?${q}`, {
    method,
    body,
    headers: {
      Referer: 'https://www.douyin.com/',
      Cookie: s.cookie,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {})
    }
  })
  if (reply.status === 429) throw new DouyinError(429, '抖音触发限流，请稍后再试')
  if (reply.status !== 200) throw new DouyinError(502, `抖音接口返回 HTTP ${reply.status}`)
  if (reply.headers['x-vc-bdturing-parameters'] !== undefined) {
    throw new DouyinError(452, '抖音要求先完成验证：请在浏览器登录抖音、过一次验证后再粘贴 Cookie')
  }
  if (!reply.text.trim()) throw new DouyinError(502, '抖音返回空响应（签名或登录态被拒），可重试或更新 Cookie')
  let json
  try {
    json = JSON.parse(reply.text)
  } catch {
    throw new DouyinError(502, '抖音返回了非 JSON 数据')
  }
  const nil = json?.search_nil_info || {}
  if (nil.type === 'verify_check' || nil.item === 'verify_check') {
    throw new DouyinError(452, '抖音要求先完成验证：请在浏览器登录抖音、过一次验证后再粘贴 Cookie')
  }
  if (nil.type === 'need_login' || json?.status_code === 2483) {
    throw new DouyinError(401, '搜索需要登录：请在设置里粘贴抖音 Cookie')
  }
  if (json?.status_code) throw new DouyinError(502, `抖音接口状态异常（${json.status_code}）`)
  return follow ? follow(json) : json
}

// ---- 字段归一化 ----------------------------------------------------------

const firstUrl = (addr) => (Array.isArray(addr?.url_list) ? addr.url_list.find((u) => /^https?:/.test(u)) || '' : '')

function qualityLabel(w, h) {
  const short = Math.min(w || 0, h || 0)
  const long = Math.max(w || 0, h || 0)
  if (short >= 2000 || long >= 3840) return '4K'
  if (short >= 1400 || long >= 2560) return '2K'
  if (short >= 1080) return '1080P'
  if (short >= 720) return '720P'
  if (short >= 540) return '540P'
  return ''
}

function pickPlay(raw) {
  const top = raw?.play_addr || {}
  let url = (top.url_list || []).find((u) => u.includes('aweme/v1/play')) || firstUrl(top)
  let best = top
  let bestSize = 0
  const gears = Array.isArray(raw?.bit_rate) ? raw.bit_rate : []
  const qualities = []
  for (const gear of gears) {
    if (gear.format === 'dash' || gear.is_h265 || String(gear.gear_name || '').startsWith('adapt')) continue
    const addr = gear.play_addr || {}
    const size = Number(addr.data_size) || 0
    if (size && (!bestSize || size < bestSize)) {
      best = addr
      bestSize = size
    }
    const label = qualityLabel(addr.width, addr.height)
    if (label && !qualities.some((q) => q.label === label)) {
      const gearUrl = (addr.url_list || []).find((u) => u.includes('aweme/v1/play')) || firstUrl(addr)
      if (gearUrl) qualities.push({ label, url: gearUrl })
    }
  }
  if (bestSize) url = (best.url_list || []).find((u) => u.includes('aweme/v1/play')) || firstUrl(best) || url
  return { url, qualities }
}

export function normalizeAweme(a) {
  if (!a || !a.aweme_id || a.is_ads || a.cell_room) return null
  const video = a.video || {}
  const images = Array.isArray(a.images) ? a.images.filter((im) => firstUrl(im)).map((im) => ({ url: firstUrl(im) })) : []
  const play = images.length ? { url: '', qualities: [] } : pickPlay(video)
  if (!play.url && !images.length) return null
  const chapters = (Array.isArray(video.chapter_list) ? video.chapter_list : [])
    .filter((c) => c?.desc && Number(c.timestamp) >= 0)
    .sort((x, y) => x.timestamp - y.timestamp)
    .map((c) => ({ at: Number(c.timestamp) / 1000, title: c.desc }))
  return {
    id: a.aweme_id,
    desc: a.desc || '',
    author: a.author?.nickname || '',
    authorId: a.author?.sec_uid || '',
    avatar: firstUrl(a.author?.avatar_thumb),
    cover: firstUrl(video.cover) || images[0]?.url || '',
    poster: firstUrl(video.origin_cover) || firstUrl(video.cover) || images[0]?.url || '',
    playUrl: play.url,
    qualities: play.qualities,
    duration: (Number(video.duration) || 0) / 1000,
    width: Number(video.width) || 0,
    height: Number(video.height) || 0,
    likes: Number(a.statistics?.digg_count) || 0,
    comments: Number(a.statistics?.comment_count) || 0,
    collects: Number(a.statistics?.collect_count) || 0,
    created: Number(a.create_time) || 0,
    images,
    musicUrl: images.length ? firstUrl(a.music?.play_url) : '',
    chapters,
    pageUrl: `https://www.douyin.com/video/${a.aweme_id}`
  }
}

export function normalizeList(list) {
  const seen = new Set()
  const out = []
  for (const raw of Array.isArray(list) ? list : []) {
    const item = normalizeAweme(raw)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

export function normalizeSearchEntries(entries) {
  const list = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry?.aweme_info) list.push(entry.aweme_info)
    if (Array.isArray(entry?.aweme_list)) list.push(...entry.aweme_list)
    if (Array.isArray(entry?.aweme_mix_info?.mix_items)) list.push(...entry.aweme_mix_info.mix_items)
    for (const card of entry?.sub_card_list || []) {
      if (card?.card_info?.aweme_info) list.push(card.card_info.aweme_info)
    }
  }
  return normalizeList(list)
}

// ---- 对外的三个取数动作 --------------------------------------------------

let refreshIndex = 0

export async function getFeed({ channel = 'recommend', cursor = '', tab = '' } = {}) {
  if (channel === 'picks') {
    const index = Number(cursor) || 1
    const valid = PICKS_TABS.some((item) => item.value === tab)
    let extra =
      `module_id=3003101&count=20&refresh_index=${index}&refer_type=10&pull_type=${Math.min(index - 1, 1) * 2}` +
      '&awemePcRecRawData=%7B%22is_client%22%3Afalse%7D'
    if (valid && tab) extra += `&tag_id=${tab}`
    const json = await api('/aweme/v2/web/module/feed/', extra, { method: 'POST' })
    return { items: normalizeList(json.aweme_list), nextCursor: json.has_more ? String(index + 1) : '', hasMore: Boolean(json.has_more) }
  }
  if (channel !== 'recommend') throw httpError(400, '未知的抖音频道')
  const index = Number(cursor) || ++refreshIndex
  const json = await api(
    '/aweme/v1/web/tab/feed/',
    `count=10&refresh_index=${index}&video_type_select=1&aweme_pc_rec_raw_data=%7B%7D&globalwid=&pull_type=0`
  )
  return { items: normalizeList(json.aweme_list), nextCursor: String(index + 1), hasMore: true }
}

export async function searchVideos({ wd, offset = 0, searchId = '' }) {
  if (!wd) throw httpError(400, '缺少搜索关键词')
  let extra =
    `search_channel=aweme_video_web&keyword=${queryEscape(wd)}&search_source=normal_search` +
    `&query_correct_type=1&is_filter_search=0&offset=${offset}&count=10`
  if (searchId) extra += `&search_id=${queryEscape(searchId)}`
  const json = await api('/aweme/v1/web/search/item/', extra)
  const next = Number(json.cursor) || 0
  return {
    items: normalizeSearchEntries(json.data),
    nextCursor: json.has_more && next > offset ? String(next) : '',
    searchId: searchId || json.extra?.logid || '',
    hasMore: Boolean(json.has_more) && next > offset
  }
}

// 供调试/测试用的纯函数组合
export const __test = { normalizeCookie, queryEscape, signedQuery, qualityLabel, pickPlay, BASE_QUERY }
