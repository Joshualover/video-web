import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { signXBogus, DEFAULT_UA } from '../server/tiktok/sign.js'
import { normalizeItem, normalizeSearchEntries, __test } from '../server/tiktok/client.js'
import { isTikTokCdn } from '../server/tiktok/routes.js'

const ALPHABET = 'Dkdpgh4ZKsQB80/Mfvw36XI1R25-WUAlEi7NLboqYTOPuzmFjJnryx9HVGcaStCe'
const QUERY = 'aid=1988&app_name=tiktok_web&count=15&device_platform=web_pc'

const signatures = [
  [QUERY, 'DFSzswVO-ebANtyetQbjae9WX7nE'],
  [`${QUERY}&cursor=20`, 'DFSzswVOGLTANtyetQbjae9WX7n5']
]

for (const [query, expected] of signatures) {
  const signature = signXBogus(query, DEFAULT_UA, 1730000000)
  assert.equal(signature, expected, 'X-Bogus 必须与 Go 参考向量一致')
  assert.equal(signature.length, 28)
  assert.equal(signXBogus(query, DEFAULT_UA, 1730000000), signature, 'X-Bogus 必须确定性')
  assert.ok([...signature].every((char) => ALPHABET.includes(char)), 'X-Bogus 只能使用自定义字母表')
}
assert.notEqual(signXBogus(`${QUERY}&x=1`, DEFAULT_UA, 1730000000), signatures[0][1])

const raw = {
  id: '7300000000000000001',
  desc: 'hello',
  author: { nickname: 'tester', uniqueId: 'tester', avatarThumb: { urlList: ['https://p16.tiktokcdn.com/a.jpg'] } },
  video: {
    duration: 12,
    cover: 'https://p16.tiktokcdn.com/c.jpg',
    playAddr: 'https://v16.tiktokcdn.com/v.mp4',
    bitrateInfo: [{ PlayAddr: { UrlList: ['https://v16.tiktokcdn.com/hd.mp4'], DataSize: 1024 } }]
  },
  statsV2: { diggCount: '1234', commentCount: 56 }
}
const item = normalizeItem(raw)
assert.deepEqual(Object.keys(item).sort(), [
  'author', 'avatar', 'comments', 'cover', 'desc', 'duration', 'id', 'likes', 'pageUrl', 'playUrl'
])
assert.equal(item.likes, 1234)
assert.equal(item.playUrl, 'https://v16.tiktokcdn.com/hd.mp4')
assert.equal(item.pageUrl, 'https://www.tiktok.com/@tester/video/7300000000000000001')
assert.equal(normalizeSearchEntries([{ type: 1, item: raw }])[0].id, raw.id)
assert.equal(normalizeItem({ id: 'x' }), null)

for (const host of ['v16.tiktokcdn.com', 'p16.tiktokcdn-us.com', 'v1.tiktokvideo.com', 'p16-useast1a.tiktokcdn.com']) {
  assert.equal(isTikTokCdn(host), true, `${host} 应在 CDN 白名单`)
}
for (const host of ['example.com', '127.0.0.1', 'tiktokcdn.com.evil.test']) {
  assert.equal(isTikTokCdn(host), false, `${host} 不应在 CDN 白名单`)
}

assert.throws(() => __test.normalizeCookie('a=b'.padEnd(32769, 'x')), /32KB/)
assert.throws(() => __test.normalizeCookie('a=b\nset-cookie=x'), /控制字符/)
assert.equal(__test.normalizeCookie('[{"name":"a","value":"b"}]'), 'a=b')
const signedUrl = new URL(__test.signedUrl('/api/feed/', 'count=15'))
assert.equal((signedUrl.searchParams.get('X-Bogus') || '').length, 28)
assert.equal(signedUrl.searchParams.get('aid'), '1988')

assert.equal(
  crypto.createHash('md5').update(Buffer.alloc(0)).digest('hex'),
  'd41d8cd98f00b204e9800998ecf8427e',
  '签名依赖标准空串 MD5'
)

console.log('tiktok: X-Bogus 向量、字段归一化、Cookie 校验与 CDN 白名单全部通过')
