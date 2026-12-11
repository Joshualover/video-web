import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  WBI_MIXIN_TAB,
  extractWbiKey,
  filterWbiValue,
  signWbi,
  wbiEncodeQuery,
  wbiKeysFromNav,
  wbiMixinKey
} from '../server/bili/sign.js'
import { normalizeVideo } from '../server/bili/client.js'
import { isBiliCdn } from '../server/bili/routes.js'

assert.equal(WBI_MIXIN_TAB.length, 32)
assert.equal(new Set(WBI_MIXIN_TAB).size, 32)
assert.equal(extractWbiKey('https://i0.hdslb.com/bfs/static/jinkela/long/images/favicon.ico?v=1'), 'favicon')

const imgKey = '7cd084941338484aae1ad9425b84077c'
const subKey = '4932caff0ff746eab6f01bf08b70ac45'
assert.equal(wbiMixinKey(imgKey, subKey).length, 32)
assert.equal(
  wbiMixinKey('a'.repeat(32), 'b'.repeat(32)),
  [...WBI_MIXIN_TAB].map((index) => ('a'.repeat(32) + 'b'.repeat(32))[index]).join('')
)
assert.deepEqual(wbiKeysFromNav({
  code: -101,
  data: {
    wbi_img: {
      img_url: `https://i0.hdslb.com/bfs/wbi/${imgKey}.png`,
      sub_url: `https://i0.hdslb.com/bfs/wbi/${subKey}.png`
    }
  }
}), { imgKey, subKey, mixinKey: wbiMixinKey(imgKey, subKey) })
assert.equal(wbiKeysFromNav({ code: -101, data: {} }), null)

const encoded = wbiEncodeQuery({ b: "a b!'()*", a: '中文~', c: 'x/y?z=1' })
assert.equal(encoded, "a=%E4%B8%AD%E6%96%87~&b=a%20b&c=x%2Fy%3Fz%3D1")
assert.ok(!encoded.includes('+'))
assert.equal(filterWbiValue("ab!'()*c"), 'abc')

const now = new Date(1730000000000)
const params = { foo: 'bar', baz: 'qux' }
const signed = signWbi(params, '0123456789abcdef', now)
assert.equal(signed.wts, '1730000000')
assert.equal(params.wts, undefined)
const expectedQuery = wbiEncodeQuery({ ...params, wts: signed.wts })
assert.equal(signed.w_rid, crypto.createHash('md5').update(expectedQuery + '0123456789abcdef').digest('hex'))

const raw = {
  aid: 123,
  bvid: 'BV1xx411c7mD',
  cid: 456,
  title: '<em>B站</em>测试',
  pic: '//i0.hdslb.com/bfs/cover.jpg',
  duration: '02:05',
  owner: { name: 'UP主', face: 'http://i1.hdslb.com/bfs/avatar.jpg' },
  stat: { view: '1.2万', like: 88 },
  desc: '简介',
  pages: [{ cid: 789, page: 2, part: 'P2', duration: 60, dimension: { width: 1920, height: 1080 } }]
}
const video = normalizeVideo(raw)
assert.deepEqual(
  [video.id, video.bvid, video.cid, video.title, video.cover, video.author, video.avatar, video.duration, video.views, video.likes, video.desc],
  [123, raw.bvid, 456, 'B站测试', 'https://i0.hdslb.com/bfs/cover.jpg', 'UP主', 'https://i1.hdslb.com/bfs/avatar.jpg', 125, 12000, 88, '简介']
)
assert.equal(video.playUrl, '')
assert.deepEqual(video.qualities, [])
assert.equal(video.pageUrl, 'https://www.bilibili.com/video/BV1xx411c7mD/')
assert.deepEqual(video.pages, [{ cid: 789, index: 2, part: 'P2', duration: 60, width: 1920, height: 1080 }])

for (const host of ['api.bilibili.com', 'upos-sz-mirrorali.bilivideo.com', 'i0.hdslb.com', 'example.biliapi.net', 'bfs.bilibili.cn']) {
  assert.equal(isBiliCdn(host), true, host)
}
for (const host of ['evil.com', 'bilibili.com.evil.com', '127.0.0.1', 'localhost']) {
  assert.equal(isBiliCdn(host), false, host)
}

console.log('bili offline tests passed')
