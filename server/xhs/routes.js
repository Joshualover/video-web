// /api/xhs/*：在 server/index.js 里以 assertProxyToken 挂出。
// 只读模式：推荐流 / 搜索 / 笔记详情；封面与视频走本站代理（小红书 CDN 有防盗链）。
import express from 'express'
import http from 'node:http'
import https from 'node:https'
import { agentFor, proxyStatus } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, tokenFromRequest } from '../proxy-core.js'
import { DEFAULT_UA } from './sign.js'
import {
  CHANNELS,
  clearCookie,
  getCookieConfig,
  getFeed,
  getNoteDetail,
  saveCookie,
  searchNotes,
  BRIDGE_FILE,
  BRIDGE_MAX_AGE_MS
} from './client.js'

const router = express.Router()

// 媒体代理只放行小红书自家 CDN，避免带固定 Referer 的接口被当成通用开放代理
const CDN_SUFFIXES = [
  '.xiaohongshu.com',
  '.xhscdn.com',
  '.xhsimg.com',
  '.xhscdn.cn',
  '.xhslink.com',
  '.sns-webpic-qc.xhscdn.com'
]
const MAX_REDIRECTS = 3

export function isXhsCdn(host) {
  const lower = String(host || '').toLowerCase()
  return CDN_SUFFIXES.some((suffix) => lower === suffix.slice(1) || lower.endsWith(suffix))
}

function fail(res, err, fallback = '小红书请求失败') {
  const status = Number(err?.status)
  res.status(status >= 400 && status < 600 ? status : 502).json({
    error: err?.message || fallback
  })
}

// 把 CDN 直链改写成带本站令牌的代理地址；<img>/<video> 无法自定义 Referer 与令牌头。
function proxied(item, req) {
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  const wrap = (url) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return ''
    return `/api/xhs/media?url=${encodeURIComponent(url)}${suffix}`
  }
  return {
    ...item,
    cover: wrap(item.cover),
    avatar: wrap(item.avatar),
    playUrl: wrap(item.playUrl),
    images: (item.images || []).map((url) => wrap(url))
  }
}

router.get('/status', async (_req, res) => {
  try {
    const saved = await getCookieConfig()
    const fs = await import('node:fs/promises')
    let bridge = null
    try {
      const raw = JSON.parse(await fs.readFile(BRIDGE_FILE, 'utf8'))
      if (raw?.feed?.length && Date.now() - Number(raw.exportedAt || 0) < BRIDGE_MAX_AGE_MS) {
        bridge = { count: raw.feed.length, exportedAt: raw.exportedAt, source: raw.source || 'egolink' }
      }
    } catch {}
    res.json({
      configured: Boolean(saved) || Boolean(bridge),
      channels: CHANNELS,
      proxy: proxyStatus(),
      signature: 'sdk-aligned-via-browser-bridge',
      bridge
    })
  } catch (err) {
    fail(res, err, '读取小红书配置失败')
  }
})

router.post('/cookie', async (req, res) => {
  try {
    await saveCookie(req.body?.cookie)
    res.json({ ok: true, configured: true })
  } catch (err) {
    fail(res, err, '保存 Cookie 失败')
  }
})

router.delete('/cookie', async (_req, res) => {
  try {
    await clearCookie()
    res.json({ ok: true, configured: false })
  } catch (err) {
    fail(res, err, '清除 Cookie 失败')
  }
})

router.get('/feed', async (req, res) => {
  const channel = String(req.query.channel || 'recommend')
  if (!CHANNELS.some((item) => item.id === channel)) {
    return res.status(400).json({ error: '未知的小红书频道' })
  }
  try {
    const page = await getFeed({ channel, cursor: String(req.query.cursor || '') })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '加载小红书推荐失败')
  }
})

router.get('/search', async (req, res) => {
  const wd = String(req.query.wd || '').trim()
  if (!wd) return res.status(400).json({ error: '缺少搜索关键词' })
  try {
    const page = await searchNotes({ wd, cursor: String(req.query.cursor || '') })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '搜索小红书失败')
  }
})

router.get('/note', async (req, res) => {
  try {
    const item = await getNoteDetail(String(req.query.id || ''))
    res.json({ item: proxied(item, req) })
  } catch (err) {
    fail(res, err, '读取笔记详情失败')
  }
})

// 小红书图片/视频要求站内 Referer；转发的每一跳都重新校验公网地址与 CDN 白名单。
function stream(req, res, urlText, state = {}) {
  let url
  try {
    url = new URL(urlText)
  } catch {
    res.status(400).json({ error: '媒体地址非法' })
    return
  }
  if (!isXhsCdn(url.hostname)) {
    res.status(403).json({ error: '该媒体地址不属于小红书 CDN' })
    return
  }
  assertPublicTarget(url.toString()).then(
    () => {
      const lib = url.protocol === 'https:' ? https : http
      const headers = {
        'User-Agent': DEFAULT_UA,
        Referer: 'https://www.xiaohongshu.com/',
        Accept: '*/*',
        ...(req.headers.range ? { Range: req.headers.range } : {})
      }
      const upstream = lib.get(
        url,
        { agent: agentFor(url), rejectUnauthorized: !ALLOW_INSECURE_TLS, timeout: 30000, headers },
        (remote) => {
          const code = remote.statusCode || 0
          if (code >= 300 && code < 400 && remote.headers.location) {
            remote.resume()
            if ((state.hops || 0) >= MAX_REDIRECTS) {
              res.status(502).json({ error: '媒体地址重定向次数过多' })
              return
            }
            let next
            try {
              next = new URL(remote.headers.location, url).toString()
            } catch {
              res.status(502).json({ error: '媒体地址返回无效跳转' })
              return
            }
            stream(req, res, next, { hops: (state.hops || 0) + 1 })
            return
          }
          if (code < 200 || code >= 400) {
            remote.resume()
            if (!res.headersSent) res.status(502).json({ error: `小红书 CDN 返回 HTTP ${code}` })
            return
          }
          res.status(code)
          for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'cache-control']) {
            if (remote.headers[key]) res.set(key, remote.headers[key])
          }
          remote.pipe(res)
        }
      )
      upstream.on('timeout', () => upstream.destroy(new Error('上游超时')))
      upstream.on('error', (err) => {
        if (res.headersSent) res.end()
        else res.status(502).json({ error: err?.message || '小红书媒体请求失败' })
      })
      res.on('close', () => upstream.destroy())
    },
    (err) => res.status(err?.status || 403).json({ error: err?.message || '媒体地址不被允许' })
  )
}

router.get('/media', (req, res) => {
  const raw = String(req.query.url || '').trim()
  if (!raw) return res.status(400).json({ error: '缺少 media url' })
  stream(req, res, raw)
})

export default router
