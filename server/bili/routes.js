// /api/bili/*：在 server/index.js 里以 assertProxyToken 挂出。
// 只读模式：推荐/热门/搜索/详情/取流，媒体统一走本站代理并固定 B站 Referer。
import express from 'express'
import http from 'node:http'
import https from 'node:https'
import { agentFor, proxyStatus } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, tokenFromRequest } from '../proxy-core.js'
import { getFeed, getCookieConfig, clearCookie, saveCookie, searchVideos, getDetail, getPlay } from './client.js'

const router = express.Router()
const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const REFERER = 'https://www.bilibili.com/'
const MAX_REDIRECTS = 5

const CDN_SUFFIXES = [
  'bilibili.com',
  'bilibili.net',
  'bilibili.cn',
  'hdslb.com',
  'bilivideo.com',
  'biliapi.net',
  'biliimg.com',
  'bilibili.tv',
  'biliintl.com',
  'biliapi.com',
  'bilivideo.cn',
  'bilibilicdn.net',
  'bilibili.com.cn'
]

export function isBiliCdn(host) {
  const lower = String(host || '').toLowerCase().replace(/\.$/, '')
  return CDN_SUFFIXES.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`))
}

function fail(res, err, fallback = 'B站请求失败') {
  const status = Number(err?.status)
  res.status(status >= 400 && status < 600 ? status : 502).json({ error: err?.message || fallback })
}

function proxied(item, req) {
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  const wrap = (url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return ''
    return `/api/bili/media?url=${encodeURIComponent(url)}${suffix}`
  }
  return {
    ...item,
    cover: wrap(item.cover),
    avatar: wrap(item.avatar),
    playUrl: wrap(item.playUrl),
    qualities: (item.qualities || []).map((quality) => ({ ...quality, url: wrap(quality.url) })),
    pages: (item.pages || []).map((page) => ({ ...page }))
  }
}

router.get('/status', async (_req, res) => {
  try {
    const saved = await getCookieConfig()
    res.json({ configured: Boolean(saved), source: saved?.source || '', proxy: proxyStatus() })
  } catch (err) {
    fail(res, err, '读取 B站配置失败')
  }
})

router.post('/cookie', async (req, res) => {
  try {
    res.json(await saveCookie(req.body?.cookie))
  } catch (err) {
    fail(res, err, '保存 Cookie 失败')
  }
})

router.delete('/cookie', async (_req, res) => {
  try {
    res.json(await clearCookie())
  } catch (err) {
    fail(res, err, '清除 Cookie 失败')
  }
})

router.get('/feed', async (req, res) => {
  const kind = String(req.query.kind || 'recommend')
  if (kind !== 'recommend' && kind !== 'popular') {
    return res.status(400).json({ error: '未知的视频列表类型' })
  }
  try {
    const page = await getFeed({ kind, page: req.query.page || 1 })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '加载 B站视频失败')
  }
})

router.get('/search', async (req, res) => {
  const wd = String(req.query.wd || '').trim()
  if (!wd) return res.status(400).json({ error: '缺少搜索关键词' })
  try {
    const page = await searchVideos({ keyword: wd, page: req.query.page || 1 })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) {
    fail(res, err, '搜索 B站视频失败')
  }
})

router.get('/detail', async (req, res) => {
  const bvid = String(req.query.bvid || '').trim()
  if (!bvid) return res.status(400).json({ error: '缺少 bvid' })
  try {
    res.json(proxied(await getDetail(bvid), req))
  } catch (err) {
    fail(res, err, '加载 B站详情失败')
  }
})

router.get('/play', async (req, res) => {
  const bvid = String(req.query.bvid || '').trim()
  const cid = req.query.cid
  if (!bvid || !cid) return res.status(400).json({ error: '缺少 bvid 或 cid' })
  try {
    const play = await getPlay({ bvid, cid, qn: req.query.qn })
    res.json({ ...play, playUrl: play.playUrl ? `/api/bili/media?url=${encodeURIComponent(play.playUrl)}${tokenFromRequest(req) ? `&token=${encodeURIComponent(tokenFromRequest(req))}` : ''}` : '' })
  } catch (err) {
    fail(res, err, '获取 B站播放地址失败')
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
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    res.status(403).json({ error: '仅允许 http/https 媒体地址' })
    return
  }
  if (!isBiliCdn(url.hostname)) {
    res.status(403).json({ error: '该媒体地址不属于 B站 CDN' })
    return
  }
  assertPublicTarget(url.toString()).then(
    () => {
      const lib = url.protocol === 'https:' ? https : http
      const headers = {
        'User-Agent': DEFAULT_UA,
        Referer: REFERER,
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
            if (!res.headersSent) res.status(502).json({ error: `B站 CDN 返回 HTTP ${code}` })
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
        else res.status(502).json({ error: err?.message || 'B站媒体请求失败' })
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
