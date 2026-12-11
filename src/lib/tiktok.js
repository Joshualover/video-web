// TikTok 模式的前端接口封装（对应 server/tiktok/routes.js）
import { apiAuthHeaders } from './fetch.js'

async function apiGet(path, params = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
  }
  const url = query.toString() ? `${path}?${query}` : path
  const resp = await fetch(url, { headers: apiAuthHeaders() })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(data?.error || `请求失败（HTTP ${resp.status}）`)
  return data
}

async function apiSend(path, body, method = 'POST') {
  const resp = await fetch(path, {
    method,
    headers: apiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(data?.error || `请求失败（HTTP ${resp.status}）`)
  return data
}

export const tiktokApi = {
  status: () => apiGet('/api/tiktok/status'),
  feed: (cursor, path) => apiGet('/api/tiktok/feed', { cursor, path }),
  search: (keyword, offset) => apiGet('/api/tiktok/search', { wd: keyword, offset }),
  video: (id) => apiGet('/api/tiktok/video', { id }),
  saveCookie: (cookie) => apiSend('/api/tiktok/cookie', { cookie }),
  clearCookie: () => apiSend('/api/tiktok/cookie', null, 'DELETE')
}

export function formatCount(value) {
  const n = Number(value) || 0
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K`
  return String(n)
}

export function formatSeconds(value) {
  const total = Math.max(0, Math.round(Number(value) || 0))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
