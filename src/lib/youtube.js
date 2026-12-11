// YouTube 前端接口封装（对应 server/youtube/routes.js）
import { apiAuthHeaders } from './fetch.js'

async function apiGet(path, params = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    query.set(key, String(value))
  }
  const url = query.toString() ? `${path}?${query}` : path
  const resp = await fetch(url, { headers: apiAuthHeaders() })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(data.error || `请求失败（${resp.status}）`)
  return data
}

export const youtubeApi = {
  status: () => apiGet('/api/youtube/status'),
  search: (wd, count = 12) => apiGet('/api/youtube/search', { wd, count }),
  video: (id) => apiGet('/api/youtube/video', { id }),
  play: (id, quality) => apiGet('/api/youtube/play', { id, quality })
}

export function youtubeImage(url, token = '') {
  const raw = String(url || '').trim()
  if (!raw) return ''
  if (!/^https?:\/\//i.test(raw)) return raw
  return `/api/youtube/thumbnail?url=${encodeURIComponent(raw)}${token ? `&token=${encodeURIComponent(token)}` : ''}`
}

export function formatDuration(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n) => String(n).padStart(2, '0')
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

export function formatViews(value) {
  const count = Number(value) || 0
  if (count >= 100000000) return `${(count / 100000000).toFixed(1)}亿次观看`
  if (count >= 10000) return `${(count / 10000).toFixed(count >= 100000 ? 0 : 1)}万次观看`
  return `${count}次观看`
}
