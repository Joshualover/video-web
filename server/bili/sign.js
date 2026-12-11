// B站 Web WBI 签名：按公开算法语义重写的纯 JS 实现。
// 语义参考 MyDouyin internal/bili（Apache-2.0），只复刻算法，不引入 Go 代码。
import crypto from 'node:crypto'

// img_key + sub_key 的 32 位置换表。必须严格取 32 字符，过长会触发 -352。
export const WBI_MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32,
  15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19,
  29, 28, 14, 39, 12, 38, 41, 13
]

export const WBI_TTL_MS = 12 * 60 * 60 * 1000

export function extractWbiKey(rawUrl) {
  const text = String(rawUrl || '').split('?')[0]
  const name = text.slice(text.lastIndexOf('/') + 1)
  const dot = name.indexOf('.')
  return (dot >= 0 ? name.slice(0, dot) : name).trim()
}

export function wbiMixinKey(imgKey, subKey) {
  const raw = `${imgKey || ''}${subKey || ''}`
  let out = ''
  for (const index of WBI_MIXIN_TAB) {
    if (index < raw.length) out += raw[index]
  }
  return out
}

export function filterWbiValue(value) {
  return String(value ?? '').replace(/[!'()*]/g, '')
}

function encodeRfc3986(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

export function wbiEncodeQuery(params) {
  return Object.keys(params || {})
    .sort()
    .map((key) => `${encodeRfc3986(key)}=${encodeRfc3986(filterWbiValue(params[key]))}`)
    .join('&')
}

export function signWbi(params, mixinKey, now = new Date()) {
  const signed = { ...(params || {}) }
  signed.wts = String(Math.floor(now.getTime() / 1000))
  const query = wbiEncodeQuery(signed)
  signed.w_rid = crypto.createHash('md5').update(query + mixinKey).digest('hex')
  return signed
}

// /x/web-interface/nav 游客返回 code=-101，但 data.wbi_img 仍然有效。
export function wbiKeysFromNav(payload) {
  const wbiImg = payload?.data?.wbi_img || {}
  const imgKey = extractWbiKey(wbiImg.img_url)
  const subKey = extractWbiKey(wbiImg.sub_url)
  const mixinKey = wbiMixinKey(imgKey, subKey)
  return mixinKey.length === 32 ? { imgKey, subKey, mixinKey } : null
}

const cache = { key: '', at: 0 }
let refreshPromise = null

export function clearWbiCache() {
  cache.key = ''
  cache.at = 0
}

export async function ensureWbiKey(requestNav, { force = false, now = () => Date.now() } = {}) {
  if (!force && cache.key && now() - cache.at < WBI_TTL_MS) return cache.key
  if (refreshPromise) return refreshPromise
  refreshPromise = (async () => {
    if (!force && cache.key && now() - cache.at < WBI_TTL_MS) return cache.key
    const keys = wbiKeysFromNav(await requestNav())
    if (!keys) throw new Error('无法从 B站 nav 接口取得有效的 WBI key')
    cache.key = keys.mixinKey
    cache.at = now()
    return cache.key
  })()
  try {
    return await refreshPromise
  } finally {
    refreshPromise = null
  }
}
