// /api/douyin/*：在 server/index.js 里以 assertProxyToken 挂出。
// 只读模式：推荐流 / 精选 / 搜索，媒体统一走本站代理（抖音 CDN 要 www.douyin.com 的 Referer）。
import express from 'express'
import http from 'node:http'
import https from 'node:https'
import { agentFor, proxyStatus } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, tokenFromRequest } from '../proxy-core.js'
import { DEFAULT_UA } from './sign.js'
import {
  CHANNELS,
  PICKS_TABS,
  clearCookie,
  getCookieConfig,
  getFeed,
  saveCookie,
  searchVideos
} from './client.js'

const router = express.Router()

// 媒体代理只放行抖音自家 CDN，避免这个带固定 Referer 的接口被当成通用开放代理
const CDN_SUFFIXES = [
  '.douyin.com',
  '.douyinpic.com',
  '.douyinio.com',
  '.byteimg.com',
  '.bytesvideo.com',
  '.snssdk.com',
  '.ixigua.com',
  '.bytedance.com',
  '.douyincdn.com',
  '.douyinvod.com',
  '.bytefcdn.com',
  '.bytedancevideocdn.com',
  '.amemv.com',
  '.bytevd.com',
  '.bytedancecdn.net'
]
const MAX_REDIRECTS = 3

function isDouyinCdn(host) {
  const lower = String(host || '').toLowerCase()
  return CDN_SUFFIXES.some((suffix) => lower === suffix.slice(1) || lower.endsWith(suffix))
}

function fail(res, err, fallback = '抖音请求失败') {
  const status = Number(err?.status)
  res.status(status >= 400 && status < 600 ? status : 502).json({
    error: err?.message || fallback
  })
}

// 图片/视频地址带的是抖音 CDN 直链，浏览器直接取会被防盗链拦，也带不上令牌。
function proxied(item, req) {
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  const wrap = (url) => {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return ''
    return `/api/douyin/media?url=${encodeURIComponent(url)}${suffix}`
  }
  return {
    ...item,
    cover: wrap(item.cover),
    poster: wrap(item.poster),
    avatar: wrap(item.avatar),
    playUrl: wrap(item.playUrl),
    musicUrl: wrap(item.musicUrl),
    qualities: (item.qualities || []).map((q) => ({ ...q, url: wrap(q.url) })),
    images: (item.images || []).map((image) => ({ ...image, url: wrap(image.url) }))
  }
}

router.get('/status', async (_req, res) => {
  try {
    const saved = await getCookieConfig()
    res.json({
      configured: Boolean(saved),
      channels: CHANNELS,
      tabs: PICKS_TABS,
      proxy: proxyStatus()
    })
  } catch (err) {
    fail(res, err, '读取抖音配置失败')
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
    return res.status(400).json({ error: '未知的抖音频道' })
  }
  try {
    const page = await getFeed({
      channel,
      cursor: String(req.query.cursor || ''),
      tab: String(req.query.tab || '')
    })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '加载抖音推荐失败')
  }
})

router.get('/search', async (req, res) => {
  const wd = String(req.query.wd || '').trim()
  if (!wd) return res.status(400).json({ error: '缺少搜索关键词' })
  try {
    const page = await searchVideos({
      wd,
      offset: Math.max(Number(req.query.offset) || 0, 0),
      searchId: String(req.query.searchId || '')
    })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '搜索抖音失败')
  }
})

// 抖音的 mp4 / 封面都要求 www.douyin.com 的 Referer；<video>/<img> 不能自定义请求头，
// 所以统一由这里转发，Range 原样透传才能拖动进度条。
function stream(req, res, urlText, state = {}) {
  let url
  try {
    url = new URL(urlText)
  } catch {
    res.status(400).json({ error: '媒体地址非法' })
    return
  }
  if (!isDouyinCdn(url.hostname)) {
    res.status(403).json({ error: '该媒体地址不属于抖音 CDN' })
    return
  }
  assertPublicTarget(url.toString()).then(
    () => {
      const lib = url.protocol === 'https:' ? https : http
      const headers = {
        'User-Agent': DEFAULT_UA,
        Referer: 'https://www.douyin.com/',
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
            if (!res.headersSent) res.status(502).json({ error: `抖音 CDN 返回 HTTP ${code}` })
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
        else res.status(502).json({ error: err?.message || '抖音媒体请求失败' })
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

export { isDouyinCdn }
export default router
