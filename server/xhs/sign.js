// 小红书 Web 签名骨架（只读模式）。
//
// 重要说明：小红书真实的 x-s / x-t 由站点混淆 JS 在浏览器端生成，随版本变化且绑定设备
// 指纹与登录态。本项目既没有该算法的参考实现，也不引入新依赖，因此这里只提供一个
// **确定性的签名占位算法**：它保证请求头格式正确、可离线测试，但**不等价于小红书
// 真实签名**，真实接口很可能拒绝它。把它当作“尽力而为”的骨架，不要误认为能通过校验。
//
// 若你已有可用的签名来源，可替换 signHeaders()：保持返回 { 'x-s', 'x-t', 'x-s-common' }
// 即可，其余 client/routes 无需改动。
import crypto from 'node:crypto'

export const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const SIGN_PREFIX = 'XWS'
const DEVICE_FINGERPRINT = 'xhs-web-readonly'

function md5Hex(input) {
  return crypto.createHash('md5').update(String(input), 'utf8').digest('hex')
}

// 把设备指纹/登录 Cookie 折叠成一个稳定的短标识（仅用于占位签名的确定性）。
function deviceToken(cookie = '') {
  const a1 = cookie.match(/(?:^|;\s*)a1=([^;]+)/)?.[1] || ''
  const session = cookie.match(/(?:^|;\s*)sessionid=([^;]+)/)?.[1] || ''
  return md5Hex(`${DEVICE_FINGERPRINT}|${a1}|${session ? 'logged' : 'guest'}`).slice(0, 16)
}

/**
 * 生成小红书请求签名头（占位实现，确定性）。
 * @param {string} method HTTP 方法
 * @param {string} path 接口路径（含查询串）
 * @param {string} body 请求体文本（GET 传空串）
 * @param {string} cookie 当前 Cookie
 * @param {number} ts 毫秒时间戳，0 表示当前时间（测试可固定）
 */
export function signHeaders(method, path, body, cookie, ts = 0) {
  const xT = String(ts || Date.now())
  const payload = `${String(method).toUpperCase()}\n${path}\n${body || ''}\n${xT}\n${deviceToken(cookie)}`
  const digest = md5Hex(payload)
  // x-s 固定前缀 + 32 位十六进制，字符表明确、长度稳定，便于离线断言。
  return {
    'x-s': `${SIGN_PREFIX}${digest}`,
    'x-t': xT,
    'x-s-common': Buffer.from(JSON.stringify({ version: 'readonly-1', device: deviceToken(cookie) })).toString('base64')
  }
}

// 供测试/外部替换签名的元信息
export const __test = { SIGN_PREFIX, deviceToken, md5Hex }
