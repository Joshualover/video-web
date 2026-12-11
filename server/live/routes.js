// /api/live/*：聚合直播只读接口。在 server/index.js 里以 assertProxyToken 挂出。
// 媒体代理只放行白名单域名；每跳都做 assertPublicTarget，直播流不缓存。
import express from 'express'
import http from 'node:http'
import https from 'node:https'
import { agentFor } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, tokenFromRequest } from '../proxy-core.js'
import {
  BILI_REFERER,
  DY_REFERER,
  UA,
  getRooms,
  getStream,
  normalizeRoom
} from './client.js'

const router = express.Router()
const MAX_REDIRECTS = 3
const ALLOWED_HOSTS = [
  { suffix: 'bilivideo.com', referer: BILI_REFERER },
  { suffix: 'biliapi.net', referer: BILI_REFERER },
  { suffix: 'douyincdn.com', referer: DY_REFERER },
  { suffix: 'douyinvod.com', referer: DY_REFERER },
  { suffix: 'snssdk.com', referer: DY_REFERER }
]
const CUSTOM_HOST_ENV = 'LIVE_CUSTOM_HOSTS'

function hostMatches(hostname, suffix) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  return host === suffix || host.endsWith(`.${suffix}`)
}

function customSuffixes() {
  return String(process.env[CUSTOM_HOST_ENV] || '')
    .split(',')
    .map((item) => item.trim().toLowerCase().replace(/^\./, ''))
    .filter((item) => /^[a-z0-9.-]+$/.test(item) && !item.includes('..'))
}

export function resolveMediaTarget(rawUrl) {
  let url
  try {
    url = new URL(String(rawUrl || '').trim())
  } catch {
    return { error: '媒体地址非法' }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { error: '仅允许 http/https 媒体地址' }
  }
  const known = ALLOWED_HOSTS.find((rule) => hostMatches(url.hostname, rule.suffix))
  if (known) return { url, referer: known.referer }
  const custom = customSuffixes().find((suffix) => hostMatches(url.hostname, suffix))
  if (custom) return { url, referer: '' }
  return { error: '媒体域名不在白名单（自填源请在 LIVE_CUSTOM_HOSTS 中登记域名）' }
}

function fail(res, err, fallback) {
  const status = Number(err?.status)
  res.status(status >= 400 && status < 600 ? status : 502).json({
    error: err?.message || fallback
  })
}

function proxiedUrl(rawUrl, req) {
  const text = String(rawUrl || '').trim()
  if (!/^https?:\/\//i.test(text)) return text
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  return `/api/live/media?url=${encodeURIComponent(text)}${suffix}`
}

function proxiedRoom(room, req) {
  return {
    ...room,
    cover: room.cover,
    streamUrl: proxiedUrl(room.streamUrl, req)
  }
}

router.get('/status', (_req, res) => {
  res.json({
    platforms: [
      { id: 'bilibili', label: 'B站', live: true },
      { id: 'douyin', label: '抖音', live: true },
      { id: 'custom', label: '自填源', live: true }
    ],
    customHosts: customSuffixes()
  })
})

router.get('/rooms', async (req, res) => {
  const platform = String(req.query.platform || 'all')
  if (!['all', 'bilibili', 'douyin'].includes(platform)) {
    return res.status(400).json({ error: '未知的直播平台' })
  }
  const keyword = String(req.query.keyword || '').trim().slice(0, 50)
  try {
    const data = await getRooms({ platform, keyword })
    res.json({
      rooms: data.rooms.map((room) => proxiedRoom(room, req)),
      warnings: data.warnings
    })
  } catch (err) {
    fail(res, err, '加载直播间失败')
  }
})

router.get('/search', async (req, res) => {
  const wd = String(req.query.wd || '').trim()
  if (!wd) return res.status(400).json({ error: '缺少搜索关键词' })
  try {
    const data = await getRooms({ platform: String(req.query.platform || 'all'), keyword: wd })
    res.json({
      rooms: data.rooms.map((room) => proxiedRoom(room, req)),
      warnings: data.warnings
    })
  } catch (err) {
    fail(res, err, '搜索直播间失败')
  }
})

router.get('/stream', async (req, res) => {
  const platform = String(req.query.platform || '')
  const id = String(req.query.id || '').trim()
  if (!['bilibili', 'douyin'].includes(platform) || !id) {
    return res.status(400).json({ error: '缺少平台或房间号' })
  }
  try {
    const info = await getStream(platform, id)
    const token = tokenFromRequest(req)
    const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
    res.set('Cache-Control', 'no-store')
    res.json({
      ...info,
      streamUrl: `/api/live/media?url=${encodeURIComponent(info.streamUrl)}${suffix}`
    })
  } catch (err) {
    fail(res, err, '解析直播流失败')
  }
})

router.post('/stream', (req, res) => {
  const room = normalizeRoom(req.body?.room)
  const streamUrl = String(req.body?.streamUrl || room?.streamUrl || '').trim()
  const target = resolveMediaTarget(streamUrl)
  if (target.error) return res.status(403).json({ error: target.error })
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  res.set('Cache-Control', 'no-store')
  res.json({
    streamUrl: `/api/live/media?url=${encodeURIComponent(streamUrl)}${suffix}`,
    protocol: /\.m3u8(\?|$)/i.test(streamUrl) ? 'hls' : 'flv',
    room: room ? { ...room, streamUrl: '' } : null
  })
})

function streamMedia(req, res, rawUrl, hops = 0) {
  const target = resolveMediaTarget(rawUrl)
  if (target.error) return res.status(403).json({ error: target.error })
  const { url } = target
  assertPublicTarget(url.toString()).then(
    () => {
      const lib = url.protocol === 'https:' ? https : http
      const headers = {
        'User-Agent': UA,
        Accept: '*/*',
        ...(target.referer ? { Referer: target.referer } : {}),
        ...(req.headers.range ? { Range: req.headers.range } : {})
      }
      const upstream = lib.get(
        url,
        { agent: agentFor(url), rejectUnauthorized: !ALLOW_INSECURE_TLS, timeout: 15000, headers },
        (remote) => {
          const code = remote.statusCode || 0
          if (code >= 300 && code < 400 && remote.headers.location) {
            remote.resume()
            if (hops >= MAX_REDIRECTS) {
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
            streamMedia(req, res, next, hops + 1)
            return
          }
          if (code < 200 || code >= 400) {
            remote.resume()
            if (!res.headersSent) res.status(502).json({ error: `直播 CDN 返回 HTTP ${code}` })
            return
          }
          res.status(code)
          res.set('Cache-Control', 'no-store')
          for (const key of [
            'content-type',
            'content-length',
            'content-range',
            'accept-ranges',
            'etag'
          ]) {
            if (remote.headers[key]) res.set(key, remote.headers[key])
          }
          remote.pipe(res)
        }
      )
      upstream.on('timeout', () => upstream.destroy(new Error('上游超时')))
      upstream.on('error', (err) => {
        if (res.headersSent) res.end()
        else res.status(502).json({ error: err?.message || '直播媒体请求失败' })
      })
      res.on('close', () => upstream.destroy())
    },
    (err) => res.status(err?.status || 403).json({ error: err?.message || '媒体地址不被允许' })
  )
}

router.get('/media', (req, res) => {
  const raw = String(req.query.url || '').trim()
  if (!raw) return res.status(400).json({ error: '缺少 media url' })
  streamMedia(req, res, raw)
})

export default router
