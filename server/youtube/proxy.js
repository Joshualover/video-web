// YouTube 媒体/图片代理：前端 <video>/<img> 不能带自定义 Authorization，
// 所以本站接口生成带 token 的 /api/youtube/media 地址，由这里统一出网。
import http from 'node:http'
import https from 'node:https'
import { agentFor } from '../net.js'
import { ALLOW_INSECURE_TLS, assertPublicTarget, sanitizeMediaContentType } from '../proxy-core.js'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const MAX_REDIRECTS = 5
const ALLOWED_HOSTS = [
  'googlevideo.com',
  'googleusercontent.com',
  'ytimg.com',
  'youtube.com',
  'youtu.be',
  'gstatic.com'
]

export function isYouTubeTarget(url) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
  return ALLOWED_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))
}

function proxyError(status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

function copyHeaders(remote, res, passthrough) {
  for (const key of passthrough) {
    if (remote.headers[key]) res.set(key, remote.headers[key])
  }
}

function request(url, req, res, { hop = 0, image = false, bytes = 0 } = {}) {
  if (!isYouTubeTarget(url)) {
    throw proxyError(403, '媒体地址不属于 YouTube 允许的域名')
  }
  assertPublicTarget(url.toString()).then(
    () => {
      const replyError = (status, message) => {
        if (res.headersSent) {
          res.end()
          return
        }
        res.status(status).json({ error: message })
      }
      const lib = url.protocol === 'https:' ? https : http
      const headers = {
        'User-Agent': UA,
        Accept: image ? 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' : '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Connection: 'close',
        ...(req.headers.range ? { Range: String(req.headers.range) } : {})
      }
      const upstream = lib.get(
        url,
        { agent: agentFor(url), rejectUnauthorized: !ALLOW_INSECURE_TLS, timeout: 30000, headers },
        (remote) => {
          const code = remote.statusCode || 0
          if (code >= 300 && code < 400 && remote.headers.location) {
            remote.resume()
            if (hop >= MAX_REDIRECTS) return replyError(502, '媒体地址重定向次数过多')
            let next
            try {
              next = new URL(remote.headers.location, url)
            } catch {
              return replyError(502, '媒体地址返回无效跳转')
            }
            // 每一跳都重新做白名单 + 公网地址校验，防止借跳转打到内网。
            assertPublicTarget(next.toString()).then(
              () => {
                if (!isYouTubeTarget(next)) return replyError(403, '重定向目标不在允许域名内')
                request(next, req, res, { hop: hop + 1, image, bytes })
              },
              (err) => replyError(err?.status || 403, err?.message || '重定向目标不被允许')
            )
            return
          }
          if (code < 200 || code >= 400) {
            remote.resume()
            return replyError(502, `YouTube 媒体返回 HTTP ${code}`)
          }
          res.status(code)
          if (image) {
            res.set('Content-Type', sanitizeMediaContentType(remote.headers['content-type'], 'image/jpeg'))
            res.set('Cache-Control', 'public, max-age=86400')
          } else {
            res.set('Content-Type', sanitizeMediaContentType(remote.headers['content-type']))
            copyHeaders(remote, res, [
              'content-length',
              'content-range',
              'accept-ranges',
              'etag',
              'cache-control'
            ])
          }
          res.set('Access-Control-Allow-Origin', '*')
          remote.pipe(res)
          remote.on('error', () => {
            if (!res.headersSent) res.status(502).json({ error: 'YouTube 媒体读取失败' })
            else res.end()
          })
        }
      )
      upstream.on('timeout', () => upstream.destroy(proxyError(504, 'YouTube 媒体请求超时')))
      req.on('close', () => upstream.destroy())
    },
    (err) => {
      if (res.headersSent) res.end()
      else res.status(err?.status || 403).json({ error: err?.message || '媒体地址不被允许' })
    }
  )
}

export function handleYouTubeMedia(req, res) {
  const raw = String(req.query.url || '').trim()
  if (!raw) return res.status(400).json({ error: '缺少 url 参数' })
  try {
    const url = new URL(raw)
    request(url, req, res, { image: req.query.type === 'thumbnail' })
  } catch (err) {
    res.status(err?.status || 400).json({ error: err?.message || '媒体地址非法' })
  }
}
