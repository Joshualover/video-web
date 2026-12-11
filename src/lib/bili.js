// B站模式的前端接口封装（对应 server/bili/routes.js）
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

async function apiSend(path, body, method = 'POST') {
  const resp = await fetch(path, {
    method,
    headers: apiAuthHeaders({ 'Content-Type': 'application/json' }),
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(data.error || `请求失败（${resp.status}）`)
  return data
}

export const biliApi = {
  status: () => apiGet('/api/bili/status'),
  feed: (kind, page) => apiGet('/api/bili/feed', { kind, page }),
  search: (wd, page) => apiGet('/api/bili/search', { wd, page }),
  detail: (bvid) => apiGet('/api/bili/detail', { bvid }),
  play: (bvid, cid, qn) => apiGet('/api/bili/play', { bvid, cid, qn }),
  saveCookie: (cookie) => apiSend('/api/bili/cookie', { cookie }),
  clearCookie: () => apiSend('/api/bili/cookie', null, 'DELETE')
}

export function formatCount(value) {
  const n = Number(value) || 0
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万`
  return String(n)
}

export function formatSeconds(value) {
  const total = Math.max(0, Math.round(Number(value) || 0))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
