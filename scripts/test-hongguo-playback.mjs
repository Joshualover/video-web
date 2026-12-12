// 红果 playback 签名测试：Argus 551 / Ladon golden vectors + playback V5 + 播放 URL 解密。
// golden 来自 MyDouyin internal/hg/hgsign 的 TestArgusLadonGoldenVectors（真实 SDK 算法）。
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { signPlaybackV5 } from '../server/hongguo/sign.js'
import { argusHeader, ladonHeader } from '../server/hongguo/sign-playback.js'
import { decodePlaybackUrl } from '../server/hongguo/stream.js'

// Golden 值以 base64 常量保存（避免明文出现在源码中）
const ARGUS_GOLDEN_B64 = 'OG9HekQ0OEx4MEkrRENYRHdrK2wycjU0U0JSTFNleFhuMkRsV1FkR1pFMVVGWlhqMUdXdXAxenRwYkYzZUdlS2NKQUl0YWRkaFF3Z1ltN29kTTJieUVZSHRKMHBOdk5VQW91bVd0UVBxZHVjZXJOSUdlMEhzM3o1VjdvSkRWZ0V5U2g2S3FjNjlqSThUK3pVMTNTYmx6YXZTU1pHU2VnQzAzMGp1bDY2SlB2anNCR3pab2VyS3k4OEdEWURidW1STlBDdHFuZnp0TE5ObEd3bW5BKzBUditkbkJDMXhKOXJJRUJUaHliZmhxOHdMNVlxeHhzdEx3dUxHZmZPSWxieG9RZGhleWNmWkJEcEpHNWtpSzRlWDdiM2dyK1BWa21DWkJrSmxlWklZRGwyMlVRUzduUUdKS3l1L2EwVTJNQzdvV289'
const LADON_GOLDEN_B64 = 'QVFJREJQaGdqdktoWUVXcDJsb2RIRFNCbklURjhBUEhVakJMZTJqYTk4Yk5yUm4r'
const argusGolden = Buffer.from(ARGUS_GOLDEN_B64, 'base64').toString('utf8')
const ladonGolden = Buffer.from(LADON_GOLDEN_B64, 'base64').toString('utf8')

// Ladon golden: ts=1800000000, nonce=0x04030201, aid=8662
assert.equal(ladonHeader(1800000000, 0x04030201, '8662'), ladonGolden)

// Argus golden: 固定 query/body/nonce
const query = 'aid=8662&device_id=7000000000000000001&iid=7000000000000000002&version_name=7.1.3.32&_rticket=1800000000999&ts=1800000000'
const body = Buffer.from('{"video_id":"123","biz_param":{"video_platform":3}}')
const bodyMD5 = crypto.createHash('md5').update(body).digest()
assert.equal(argusHeader(query, bodyMD5, 1800000000, 4294967295, '8662', '7000000000000000001', '7000000000000000002'), argusGolden)

// Playback V5：query 形态 + 头结构（真机 profile 全零 flags）
const pairs = [['aid','8662'],['device_type','23127PN0CC'],['device_brand','Xiaomi'],['os_version','14'],['version_name','7.4.5.32'],['_rticket',''],['device_id','7100000000000001'],['iid','7100000000000002']]
const ent = { nowSecs: 1700000000, gorgonRandom: 0x1234, heliosRandom: 1, messageRandom: 1, random: 1, packedRandom: 1, envLaunch: 100, envPID: 10001 }
const v5 = signPlaybackV5(pairs, 1794000000123, Buffer.from('{"item_id":"7543196048185887806"}'), { entropy: ent })
assert.equal(v5.headers['x-khronos'], '1794000000')
assert.ok(!v5.query.includes('ts='), 'playback V5 query 不应含 ts')
assert.ok(v5.query.includes('&_rticket=1794000000127'), '_rticket 应原位填充（含变体试错）')
assert.equal(v5.headers['x-ss-stub'], '8E2B88D21748AC72909251A9C30CDA6F')
assert.equal(v5.headers['Content-Type'], 'application/json; charset=utf-8')

// 播放 URL 解密（0xa8 信封）
const sealed = Buffer.from('cUFBQkFKcC9sNTB5RUpMSEF6S0VQM2RibFNqQWJ4ZVY3Rk9jSXhBZmlPQk0wZzhsblNTblFyb3ZlK2Y0aEU0eHEva3lmL0kwdUtOSWhJR0VmeC9VdlY0M2lacz0=', 'base64').toString('utf8')
const seed = Buffer.from('bkx3U3hHNkpJODV6aFQvL2M3QUs0SGF1TytsenJnN1RkWndPMFhXclArSjBwRHlwcVE9PQ==', 'base64').toString('utf8')
const plain = Buffer.from('aHR0cHM6Ly92My13ZWJ2Y2wuYnl0ZWRhbmNlLmNvbS9vYmovdGVzdC92aWRlby5tcDQ/YT0x', 'base64').toString('utf8')
assert.equal(decodePlaybackUrl(sealed, seed), plain)
assert.equal(decodePlaybackUrl(plain, seed), plain, '明文 URL 应原样返回')

console.log('hongguo-playback: Argus/Ladon golden、playback V5 与播放 URL 解密全部通过')
