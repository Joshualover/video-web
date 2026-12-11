// 抖音适配器离线测试：签名算法 + 字段归一化 + CDN 白名单。
// 签名向量由同算法的 Go 实现（MyDouyin internal/sign）在固定随机序列下生成，
// 用来保证 JS 重写与上游口径逐字节一致，不需要联网。
import assert from 'node:assert/strict'
import { sm3, digestTwice, fields, signAbogus, DEFAULT_UA } from '../server/douyin/sign.js'
import {
  normalizeAweme,
  normalizeSearchEntries,
  __test
} from '../server/douyin/client.js'
import { isDouyinCdn } from '../server/douyin/routes.js'

// ---- 1. SM3 / a_bogus ----
assert.equal(
  sm3('').toString('hex'),
  '1ab21d8355cfa17f8e61194831e81a8f22bec8c728fefb747ed035eb5082aa2b'
)
assert.equal(
  sm3('abc').toString('hex'),
  '66c7f0f462eeedd9d1f2d46bdc10e4e24167c4875cf2f7a2297da02b8f4ba8e0'
)
assert.equal(
  digestTwice('').toString('hex'),
  '40fd9cf02c609f961b7a5234c578ea77f55947b163621c8e05637bc7b00998f0'
)

const query = 'device_platform=webapp&aid=6383&keyword=%E5%91%A8%E6%9D%B0%E4%BC%A6'
const expectedFields = {
  24: 41, 26: 36, 27: 6, 28: 3, 29: 168, 30: 148, 31: 198, 32: 10, 33: 155, 34: 1,
  35: 1, 38: 33, 44: 14, 48: 214, 49: 141, 51: 188, 52: 82, 53: 177, 55: 44,
  56: 114, 57: 84, 59: 165, 60: 167, 61: 148, 62: 198, 63: 10, 64: 155, 65: 1,
  66: 3, 67: 97, 68: 24, 71: 239, 72: 24, 79: 44, 84: 4
}
const actualFields = fields(query, '', 1765412345000, DEFAULT_UA)
for (const [index, value] of Object.entries(expectedFields)) {
  assert.equal(actualFields[Number(index)], value, `字段 L${index} 与 Go 实现不一致`)
}

const fixedRandom = (max) => Math.floor((max - 1) / 2)
const signature = signAbogus(query, '', {
  now: 1765412345000,
  randomInt: fixedRandom
})
assert.equal(
  signature,
  'O7UVgtU7dNmfCdMbuCb8S7llRSI/rBuyx4ixScaPtPTROHzPWuPDQOewjxFhs8STRmpswe17mDU/bEdczGXhZKnkFmpkuMX65s59Igso8qwRT0vQLHjwewvzLw0r0bTq-QVUi1RIZUJq6fdAwHQg/B5y9KoK55WBBpO6k/ucP9BXZF6AD3naPdGpi7rcURxX'
)
assert.match(signature, /^[A-Za-z0-9\-_/+=]+$/)
assert.equal(signature.length % 4, 0)

// Go 的 url.QueryEscape：空格 +，其余非安全字符百分号编码
assert.equal(__test.queryEscape('周 杰伦!*'), '%E5%91%A8+%E6%9D%B0%E4%BC%A6%21%2A')

// 真实抖音登录态 Cookie 带大量风控字段，可超 8KB；控制字符仍要拒绝
assert.equal(__test.normalizeCookie('a=' + 'x'.repeat(10000)).length, 10002)
assert.throws(() => __test.normalizeCookie('a=1\nb=2'), /Cookie 格式不对/)

// ---- 2. 播放地址与画质 ----
assert.equal(__test.qualityLabel(1080, 1920), '1080P')
assert.equal(__test.qualityLabel(1920, 1080), '1080P')
assert.equal(__test.qualityLabel(3840, 2160), '4K')
assert.equal(__test.qualityLabel(540, 960), '540P')
assert.equal(__test.qualityLabel(300, 500), '')

const playAddr = (url, w = 1080, h = 1920, size = 1e6) => ({
  url_list: [url], width: w, height: h, data_size: size
})
const play = __test.pickPlay({
  play_addr: playAddr('https://cdn.example/auto/'),
  bit_rate: [
    { gear_name: 'adapt_h264', is_h265: 0, format: 'mp4', play_addr: playAddr('https://cdn.example/adapt/', 540, 960, 100) },
    { gear_name: 'h264_1080p', is_h265: 0, format: 'mp4', play_addr: playAddr('https://aweme.snssdk.com/aweme/v1/play/1080/', 1080, 1920, 3e6) },
    { gear_name: 'h264_720p', is_h265: 0, format: 'mp4', play_addr: playAddr('https://aweme.snssdk.com/aweme/v1/play/720/', 720, 1280, 2e6) },
    { gear_name: 'h264_540p', is_h265: 0, format: 'mp4', play_addr: playAddr('https://aweme.snssdk.com/aweme/v1/play/540/', 540, 960, 1e6) },
    { gear_name: 'h265', is_h265: 1, format: 'mp4', play_addr: playAddr('https://aweme.snssdk.com/aweme/v1/play/hevc/', 1080, 1920, 3e5) }
  ]
})
// 无音频的 dash、HEVC 与 adapt 档位不参与；取体积最小的 H.264
assert.equal(play.url, 'https://aweme.snssdk.com/aweme/v1/play/540/')
assert.deepEqual(play.qualities.map((q) => q.label), ['1080P', '720P', '540P'])

// ---- 3. 列表归一化 ----
const aweme = (id, overrides = {}) => ({
  aweme_id: id,
  desc: `#测试 ${id}`,
  author: { nickname: '作者', sec_uid: 'sec-' + id, avatar_thumb: { url_list: ['https://p.example/a.jpg'] } },
  statistics: { digg_count: 12000, comment_count: 34 },
  create_time: 1730000000,
  video: {
    duration: 15000,
    play_addr: playAddr('https://aweme.snssdk.com/aweme/v1/play/' + id),
    cover: { url_list: ['https://p.example/c.jpg'] },
    origin_cover: { url_list: ['https://p.example/o.jpg'] },
    bit_rate: [],
    chapter_list: [{ desc: '结尾', timestamp: 10000 }, { desc: '开头', timestamp: 0 }]
  },
  ...overrides
})

const one = normalizeAweme(aweme('1'))
assert.equal(one.id, '1')
assert.equal(one.duration, 15)
assert.equal(one.authorId, 'sec-1')
assert.equal(one.likes, 12000)
assert.deepEqual(one.chapters.map((c) => c.title), ['开头', '结尾'])
assert.equal(one.pageUrl, 'https://www.douyin.com/video/1')
assert.equal(normalizeAweme(aweme('2', { is_ads: true })), null)
assert.equal(normalizeAweme(aweme('3', { cell_room: { raw: '{}' } })), null)
assert.equal(normalizeAweme(aweme('4', { video: { ...aweme('4').video, play_addr: { url_list: [] }, bit_rate: [] } })), null)

const album = normalizeAweme(
  aweme('5', {
    images: [{ url_list: ['https://p.example/i1.webp'] }, { url_list: ['https://p.example/i2.webp'] }],
    music: { play_url: { url_list: ['https://p.example/m.mp3'] } }
  })
)
assert.equal(album.images.length, 2)
assert.equal(album.musicUrl, 'https://p.example/m.mp3')

const entries = normalizeSearchEntries([
  { aweme_info: aweme('6') },
  { aweme_list: [aweme('6'), aweme('7')] },
  { aweme_mix_info: { mix_items: [aweme('8')] } },
  { sub_card_list: [{ card_info: { aweme_info: aweme('9') } }] }
])
assert.deepEqual(entries.map((item) => item.id), ['6', '7', '8', '9'])

// ---- 4. 媒体代理只放行抖音 CDN ----
assert.equal(isDouyinCdn('aweme.snssdk.com'), true)
assert.equal(isDouyinCdn('v26.douyincdn.com'), true)
assert.equal(isDouyinCdn('v26-web.douyinvod.com'), true)
assert.equal(isDouyinCdn('p3-pc-sign.douyinpic.com'), true)
assert.equal(isDouyinCdn('p3-byteimg.com'), false)
assert.equal(isDouyinCdn('evil.example.com'), false)
assert.equal(isDouyinCdn('douyin.com.evil.example.com'), false)

console.log('抖音适配器：全部断言通过')
