// /api/hongguo/*：在 server/index.js 里以 assertProxyToken 挂出。
// 只读模式：发现 / 搜索 / 剧集详情；封面走本站代理（红果 CDN 有防盗链）。
import express from 'express'
import fsSync from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { agentFor, proxyStatus } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, tokenFromRequest } from '../proxy-core.js'
import { DEFAULT_UA } from './sign.js'
import { ensureTranscoded } from './transcode.js'
import { playEpisode } from './stream.js'
import {
  clearDevice, getDevice, getFeed, getSeriesDetail, registerNewDevice, saveDevice, searchSeries
} from './client.js'

const router = express.Router()

// 媒体代理只放行红果/番茄系 CDN，避免带固定 Referer 的接口被当成通用开放代理。
const CDN_SUFFIXES = [
  '.fqnovel.com', '.fqnovelpic.com', '.fqnovelcdn.com', '.qznovelvod.com', '.ixigua.com',
  '.bytedance.com', '.byteimg.com', '.bytevcloudapi.com',
  '.ixigua.com', '.douyinpic.com', '.snssdk.com'
]
const MAX_REDIRECTS = 3

export function isHongguoCdn(host) {
  const lower = String(host || '').toLowerCase()
  return CDN_SUFFIXES.some((s) => lower === s.slice(1) || lower.endsWith(s))
}

function fail(res, err, fallback = '红果请求失败') {
  const status = Number(err?.status)
  res.status(status >= 400 && status < 600 ? status : 502).json({ error: err?.message || fallback })
}

function proxied(item, req) {
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  const wrap = (url) => (typeof url === 'string' && /^https?:\/\//.test(url))
    ? `/api/hongguo/media?url=${encodeURIComponent(url)}${suffix}` : ''
  return { ...item, cover: wrap(item.cover) }
}

router.get('/status', async (_req, res) => {
  try {
    const device = await getDevice()
    res.json({
      configured: Boolean(device),
      deviceId: device ? String(device.deviceId).slice(0, 4) + '****' : '',
      signature: 'aligned-with-openhongguo-sdk-vectors',
      autoRegister: true,
      proxy: proxyStatus()
    })
  } catch (err) { fail(res, err, '读取红果配置失败') }
})

router.post('/device', async (req, res) => {
  try { res.json(await saveDevice({ deviceId: req.body?.deviceId, installId: req.body?.installId })) }
  catch (err) { fail(res, err, '保存设备身份失败') }
})

router.post('/register', async (_req, res) => {
  try {
    const result = await registerNewDevice()
    res.json({ ok: true, deviceId: String(result.deviceId).slice(0, 4) + '****', hasTicket: Boolean(result.ttreq) })
  } catch (err) { fail(res, err, '自动注册设备失败') }
})

router.delete('/device', async (_req, res) => {
  try { res.json(await clearDevice()) } catch (err) { fail(res, err, '清除设备身份失败') }
})

router.get('/feed', async (req, res) => {
  try {
    const page = await getFeed({ cursor: String(req.query.cursor || '') })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) { fail(res, err, '加载红果推荐失败') }
})

router.get('/search', async (req, res) => {
  const wd = String(req.query.wd || '').trim()
  if (!wd) return res.status(400).json({ error: '缺少搜索关键词' })
  try {
    const page = await searchSeries({ wd, cursor: String(req.query.cursor || '') })
    res.json({ ...page, items: page.items.map((item) => proxied(item, req)) })
  } catch (err) { fail(res, err, '搜索红果失败') }
})

router.get('/detail', async (req, res) => {
  try {
    const data = await getSeriesDetail(String(req.query.id || ''))
    res.json({ item: proxied(data.item, req), episodes: data.episodes })
  } catch (err) { fail(res, err, '读取剧集详情失败') }
})

router.get('/play', async (req, res) => {
  try {
    const data = await playEpisode(String(req.query.series || ''), String(req.query.episode || ''))
    const token = tokenFromRequest(req)
    const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
    const wrap = (url) => `/api/hongguo/media?url=${encodeURIComponent(url)}${suffix}`
    res.json({
      ...data,
      streams: data.streams.map((s) => ({ ...s, playUrl: wrap(s.playUrl) }))
    })
  } catch (err) { fail(res, err, '取流失败') }
})

function stream(req, res, urlText, state = {}) {
  let url
  try { url = new URL(urlText) } catch { res.status(400).json({ error: '媒体地址非法' }); return }
  if (!isHongguoCdn(url.hostname)) { res.status(403).json({ error: '该媒体地址不属于红果 CDN' }); return }
  assertPublicTarget(url.toString()).then(() => {
    const lib = url.protocol === 'https:' ? https : http
    const headers = {
      'User-Agent': DEFAULT_UA, Accept: '*/*',
      ...(req.headers.range ? { Range: req.headers.range } : {})
    }
    const upstream = lib.get(url, { agent: undefined, rejectUnauthorized: !ALLOW_INSECURE_TLS, timeout: 30000, headers }, (remote) => {
      const code = remote.statusCode || 0
      if (code >= 300 && code < 400 && remote.headers.location) {
        remote.resume()
        if ((state.hops || 0) >= MAX_REDIRECTS) { res.status(502).json({ error: '媒体地址重定向次数过多' }); return }
        let next
        try { next = new URL(remote.headers.location, url).toString() } catch { res.status(502).json({ error: '媒体地址返回无效跳转' }); return }
        stream(req, res, next, { hops: (state.hops || 0) + 1 }); return
      }
      if (code < 200 || code >= 400) { remote.resume(); if (!res.headersSent) res.status(502).json({ error: `红果 CDN 返回 HTTP ${code}` }); return }
      res.status(code)
      for (const key of ['content-type','content-length','content-range','accept-ranges','etag','cache-control']) {
        if (remote.headers[key]) res.set(key, remote.headers[key])
      }
      remote.pipe(res)
    })
    upstream.on('timeout', () => upstream.destroy(new Error('上游超时')))
    upstream.on('error', (err) => { if (res.headersSent) res.end(); else res.status(502).json({ error: err?.message || '红果媒体请求失败' }) })
    res.on('close', () => upstream.destroy())
  }, (err) => res.status(err?.status || 403).json({ error: err?.message || '媒体地址不被允许' }))
}

router.get('/media', (req, res) => {
  const raw = String(req.query.url || '').trim()
  if (!raw) return res.status(400).json({ error: '缺少 media url' })
  stream(req, res, raw)
})

// 取流并转码为 H.264/AAC（解密 bytevc DRM），前端 <video> 直接播放。
// 首次请求需下载+转码（约十几秒），结果缓存到 data/hongguo-transcode/。
const transcoding = new Map()
router.get('/transcode', async (req, res) => {
  const series = String(req.query.series || '').trim()
  const episode = String(req.query.episode || '').trim()
  if (!series || !episode) return res.status(400).json({ error: '缺少 series / episode 参数' })
  const quality = String(req.query.quality || '')
  try {
    const data = await playEpisode(series, episode)
    let chosen = data.streams.find((s) => quality && s.definition === quality) || data.streams[0]
    if (!chosen) throw new Error('无可用播放流')
    const tk = `${series}|${episode}|${chosen.definition}`
    if (transcoding.has(tk)) {
      const file = await transcoding.get(tk)
      return serveFile(req, res, file)
    }
    const job = ensureTranscoded(chosen).then((r) => { transcoding.delete(tk); return r.file })
    transcoding.set(tk, job)
    const file = await job
    serveFile(req, res, file)
  } catch (err) {
    fail(res, err, '取流转码失败')
  }
})

function serveFile(req, res, file) {
  const stat = fsSync.statSync(file)
  const range = req.headers.range
  res.set('Content-Type', 'video/mp4')
  res.set('Accept-Ranges', 'bytes')
  if (range) {
    const m = /bytes=(\d+)-(\d*)/.exec(range)
    if (m) {
      const start = Math.min(Number(m[1]), stat.size - 1)
      const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1
      res.status(206)
      res.set('Content-Range', `bytes ${start}-${end}/${stat.size}`)
      res.set('Content-Length', String(end - start + 1))
      fsSync.createReadStream(file, { start, end }).pipe(res)
      return
    }
  }
  res.set('Content-Length', String(stat.size))
  fsSync.createReadStream(file).pipe(res)
}

export default router
