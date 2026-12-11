// /api/tiktok/*：在 server/index.js 里以 assertProxyToken 挂出。
// 只读取数；媒体地址统一经本站代理，避免前端直连被防盗链拦截。
import express from 'express'
import http from 'node:http'
import https from 'node:https'
import { agentFor, proxyStatus } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, sanitizeMediaContentType, tokenFromRequest } from '../proxy-core.js'
import { DEFAULT_UA } from './sign.js'
import {
  CHANNELS,
  clearCookie,
  getCookieConfig,
  getFeed,
  getVideo,
  requireProxy,
  saveCookie,
  searchVideos
} from './client.js'

const router = express.Router()
const MAX_REDIRECTS = 3
const CDN_HOSTS = new Set(['tiktokcdn.com', 'tiktokvideo.com', 'byteimg.com', 'bytevideocdn.com', 'tiktokcdn-us.com'])

function isTikTokCdn(host) {
  const lower = String(host || '').toLowerCase().replace(/^\[|\]$/g, '')
  return [...CDN_HOSTS].some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`))
}

function fail(res, err, fallback) {
  const status = Number(err?.status)
  res.status(status >= 400 && status < 600 ? status : 502).json({ error: err?.message || fallback })
}

function proxied(item, req) {
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  const wrap = (url) =>
    typeof url === 'string' && /^https?:\/\//.test(url)
      ? `/api/tiktok/media?url=${encodeURIComponent(url)}${suffix}`
      : ''
  return { ...item, cover: wrap(item.cover), avatar: wrap(item.avatar), playUrl: wrap(item.playUrl) }
}

router.get('/status', async (_req, res) => {
  try {
    const saved = await getCookieConfig()
    const proxy = proxyStatus()
    res.json({
      configured: Boolean(saved),
      cookieSource: saved?.source || '',
      channels: CHANNELS,
      proxy: { enabled: proxy.enabled, url: proxy.url },
      proxyReady: Boolean(proxy.enabled && agentFor('https://www.tiktok.com/'))
    })
  } catch (err) {
    fail(res, err, '读取 TikTok 配置失败')
  }
})

router.get('/feed', async (req, res) => {
  try {
    const page = await getFeed({
      cursor: String(req.query.cursor || ''),
      path: String(req.query.path || '')
    })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '加载 TikTok For You 失败')
  }
})

router.get('/search', async (req, res) => {
  const keyword = String(req.query.wd || '').trim()
  if (!keyword) return res.status(400).json({ error: '缺少搜索关键词' })
  try {
    const page = await searchVideos({ keyword, offset: Math.max(Number(req.query.offset) || 0, 0) })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '搜索 TikTok 失败')
  }
})

router.get('/video', async (req, res) => {
  try {
    const item = await getVideo(String(req.query.id || '').trim())
    res.json(proxied(item, req))
  } catch (err) {
    fail(res, err, '读取 TikTok 视频详情失败')
  }
})

router.post('/cookie', async (req, res) => {
  try {
    await saveCookie(req.body?.cookie)
    res.json({ ok: true, configured: true })
  } catch (err) {
    fail(res, err, '保存 TikTok Cookie 失败')
  }
})

router.delete('/cookie', async (_req, res) => {
  try {
    await clearCookie()
    res.json({ ok: true, configured: false })
  } catch (err) {
    fail(res, err, '清除 TikTok Cookie 失败')
  }
})

function stream(req, res, urlText, state = {}) {
  let url
  try {
    url = new URL(urlText)
  } catch {
    res.status(400).json({ error: '媒体地址非法' })
    return
  }
  if (!isTikTokCdn(url.hostname)) {
    res.status(403).json({ error: '该媒体地址不属于 TikTok CDN 白名单' })
    return
  }
  if (!agentFor(url)) {
    res.status(503).json({ error: 'TikTok 媒体必须经 VOD_HTTP_PROXY 出网，请先在服务端配置代理' })
    return
  }
  assertPublicTarget(url.toString()).then(
    () => {
      const lib = url.protocol === 'https:' ? https : http
      const headers = {
        'User-Agent': DEFAULT_UA,
        Referer: 'https://www.tiktok.com/',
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
              if (!res.headersSent) res.status(502).json({ error: '媒体地址重定向次数过多' })
              return
            }
            let next
            try {
              next = new URL(remote.headers.location, url).toString()
            } catch {
              if (!res.headersSent) res.status(502).json({ error: '媒体地址返回无效跳转' })
              return
            }
            stream(req, res, next, { hops: (state.hops || 0) + 1 })
            return
          }
          if (code < 200 || code >= 400) {
            remote.resume()
            if (!res.headersSent) res.status(502).json({ error: `TikTok CDN 返回 HTTP ${code}` })
            return
          }
          res.status(code)
          for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'cache-control']) {
            if (remote.headers[key]) res.set(key, key === 'content-type' ? sanitizeMediaContentType(remote.headers[key]) : remote.headers[key])
          }
          remote.pipe(res)
        }
      )
      upstream.on('timeout', () => upstream.destroy(new Error('TikTok 媒体请求超时')))
      upstream.on('error', (err) => {
        if (res.headersSent) res.end()
        else res.status(502).json({ error: err?.message || 'TikTok 媒体请求失败' })
      })
      res.on('close', () => upstream.destroy())
    },
    (err) => res.status(err?.status || 403).json({ error: err?.message || '媒体地址不被允许' })
  )
}

router.get('/media', (req, res) => {
  const raw = String(req.query.url || '').trim()
  if (!raw) return res.status(400).json({ error: '缺少 url 参数' })
  try {
    requireProxyOnce()
    stream(req, res, raw)
  } catch (err) {
    fail(res, err, 'TikTok 媒体请求失败')
  }
})

function requireProxyOnce() {
  try {
    requireProxy()
  } catch (err) {
    if (!err?.message?.includes('VOD_HTTP_PROXY') && !err?.message?.includes('海外出口')) throw err
    const error = new Error(err.message)
    error.status = err.status || 503
    throw error
  }
}

export { isTikTokCdn }
export default router
