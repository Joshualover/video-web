// 红果匿名设备注册测试：与 openhongguo SDK 的 Go 向量对齐。
// 向量来自 SDK protocol/register.go + tt_encrypt.go（固定 72 字节熵、固定时钟）。
import assert from 'node:assert/strict'
import { newAnonymousProfile, buildRegisterBody, contentMd5, userAgent, ttEncrypt, __test } from '../server/hongguo/register.js'

const raw = Buffer.from(Array.from({ length: 72 }, (_, i) => i))
const p = newAnonymousProfile(raw)
assert.equal(p.cdid, '00010203-0405-4607-8809-0a0b0c0d0e0f')
assert.equal(p.openudid, '1011121314151617')
assert.equal(p.clientudid, '18191a1b-1c1d-4e1f-a021-222324252627')
assert.equal(p.oaid, '28292a2b-2c2d-4e2f-b031-323334353637')
assert.equal(p.reqid, '38393a3b-3c3d-4e3f-8041-424344454647')
assert.equal(userAgent(p.device), 'com.phoenix.read/73932 (Linux; U; Android 14; zh_CN; 23127PN0CC; Build/UKQ1.230804.001; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)')

const header = __test.registerHeader(p, 1763460000123)
assert.equal(header.display_name, '红果免费短剧')
assert.equal(header.aid, 8662)
assert.equal(header.device_id, '0')
assert.equal(header.install_id, '0')
assert.equal(header.oaid.id, p.oaid)
assert.deepEqual(header.ipv6_list, [])

const headerJson = __test.marshalOrdered(header)
assert.ok(headerJson.indexOf('display_name') < headerJson.indexOf('update_version_code'))
assert.ok(headerJson.indexOf('oaid') < headerJson.indexOf('oaid_may_support'))

// gzip 头：OS=255、mtime 正确
const gz = __test.gzipWithHeader(Buffer.from('abc'), 1763460000123)
assert.equal(gz[0], 0x1f); assert.equal(gz[1], 0x8b); assert.equal(gz[9], 255)
assert.equal(gz.readUInt32LE(4), Math.floor(1763460000123 / 1000) >>> 0)

// TTEncrypt 信封头固定，且确定性
const env = ttEncrypt(Buffer.from('abc'))
assert.equal(env.subarray(0, 6).toString('hex'), '746305100000')
assert.equal(env.toString('base64'), ttEncrypt(Buffer.from('abc')).toString('base64'))
assert.notEqual(env.toString('base64'), ttEncrypt(Buffer.from('abd')).toString('base64'))

// 完整 body 信封结构
const body = buildRegisterBody(p, 1763460000123)
assert.equal(body.subarray(0, 6).toString('hex'), '746305100000')
assert.ok(body.length > 100, '注册体应包含 gzip+TTEncrypt 数据')
assert.equal(contentMd5(body).length, 32)

// 不同熵应产生不同身份
const p2 = newAnonymousProfile(crypto.getRandomValues(new Uint8Array(72)))
assert.notEqual(p2.cdid, p.cdid)

console.log('hongguo-register: 匿名设备身份、注册信封与 gzip/TTEncrypt 全部通过')
