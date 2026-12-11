// /api/youtube/* 路由：在 server/index.js 里以 assertProxyToken 挂载。
import express from 'express'
import { tokenFromRequest } from '../proxy-core.js'
import {
  SEARCH_TIMEOUT_MS,
  chooseStream,
  extractVideoId,
  fetchSearch,
  fetchVideo,
  status
} from './client.js'
import { handleYouTubeMedia } from './proxy.js'

const router = express.Router()

function apiError(res, err, fallback) {
  const status = Number(err?.status)
  res.status(status >= 400 && status < 600 ? status : 502).json({
    error: err?.message || fallback
  })
}

function proxiedUrl(stream, req) {
  const token = tokenFromRequest(req)
  const suffix = token ? `&token=${encodeURIComponent(token)}` : ''
  return `/api/youtube/media?url=${encodeURIComponent(stream.url)}${suffix}`
}

function withPlayUrl(streams, req) {
  return (Array.isArray(streams) ? streams : []).map((stream) => ({
    ...stream,
    playUrl: proxiedUrl(stream, req)
  }))
}

router.get('/status', async (_req, res) => {
  try {
    res.json(await status())
  } catch (err) {
    apiError(res, err, '读取 YouTube 状态失败')
  }
})

router.get('/search', async (req, res) => {
  const wd = String(req.query.wd || '').trim()
  if (!wd) return res.status(400).json({ error: '缺少搜索关键词' })
  const count = Math.min(Math.max(Number(req.query.count) || 12, 1), 30)
  try {
    const data = await fetchSearch({ wd, count })
    res.json({ ...data, timeoutMs: SEARCH_TIMEOUT_MS })
  } catch (err) {
    apiError(res, err, '搜索 YouTube 失败')
  }
})

router.get('/video', async (req, res) => {
  const id = extractVideoId(String(req.query.id || req.query.url || ''))
  if (!id) return res.status(400).json({ error: '视频 id 非法' })
  try {
    const video = await fetchVideo({ id })
    res.json({ video })
  } catch (err) {
    apiError(res, err, '读取 YouTube 视频失败')
  }
})

router.get('/play', async (req, res) => {
  const id = extractVideoId(String(req.query.id || req.query.url || ''))
  if (!id) return res.status(400).json({ error: '视频 id 非法' })
  try {
    const video = await fetchVideo({ id })
    const stream = chooseStream(video.streams, req.query.quality)
    res.json({
      id: video.id,
      title: video.title,
      author: video.author,
      cover: video.cover,
      duration: video.duration,
      pageUrl: video.pageUrl,
      quality: stream.label,
      format: stream.format,
      url: proxiedUrl(stream, req),
      streams: withPlayUrl(video.streams, req)
    })
  } catch (err) {
    apiError(res, err, '解析 YouTube 播放地址失败')
  }
})

router.get('/thumbnail', (req, res) => {
  const raw = String(req.query.url || '').trim()
  if (!raw) return res.status(400).json({ error: '缺少 url 参数' })
  req.query.type = 'thumbnail'
  handleYouTubeMedia(req, res)
})

router.get('/media', handleYouTubeMedia)

export default router
