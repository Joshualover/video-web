// 红果短剧模式的前端接口封装（对应 server/hongguo/routes.js）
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

export const hongguoApi = {
  status: () => apiGet('/api/hongguo/status'),
  feed: (cursor) => apiGet('/api/hongguo/feed', { cursor }),
  search: (wd, cursor) => apiGet('/api/hongguo/search', { wd, cursor }),
  detail: (id) => apiGet('/api/hongguo/detail', { id }),
  play: (series, episode) => apiGet('/api/hongguo/play', { series, episode }),
  register: () => apiSend('/api/hongguo/register', {}),
  saveDevice: (deviceId, installId) => apiSend('/api/hongguo/device', { deviceId, installId }),
  clearDevice: () => apiSend('/api/hongguo/device', null, 'DELETE')
}
