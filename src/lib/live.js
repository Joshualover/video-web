// 聚合直播接口客户端（对应 server 端 /api/live/*）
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

async function apiPost(path, body) {
  const resp = await fetch(path, {
    method: 'POST',
    headers: apiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body)
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(data.error || `请求失败（${resp.status}）`)
  return data
}

export const liveApi = {
  status: () => apiGet('/api/live/status'),
  rooms: (params) => apiGet('/api/live/rooms', params),
  search: (keyword, platform = 'all') => apiGet('/api/live/search', { wd: keyword, platform }),
  stream: (platform, id) => apiGet('/api/live/stream', { platform, id }),
  customStream: (streamUrl) => apiPost('/api/live/stream', { streamUrl })
}

export const LIVE_PLATFORMS = [
  { id: 'all', label: '全部' },
  { id: 'bilibili', label: 'B站' },
  { id: 'douyin', label: '抖音' },
  { id: 'custom', label: '自填源' }
]

export function mediaType(url) {
  const path = String(url || '').split('?')[0].toLowerCase()
  if (path.endsWith('.m3u8')) return 'application/x-mpegURL'
  if (path.endsWith('.mp4')) return 'video/mp4'
  if (path.endsWith('.flv')) return 'video/x-flv'
  return /\.flv(\?|$)/i.test(path) ? 'video/x-flv' : 'application/x-mpegURL'
}

export function viewerText(count) {
  const value = Number(count) || 0
  if (value >= 10000) return `${(value / 10000).toFixed(1)}万热度`
  return value ? `${value} 人` : '热度未知'
}
