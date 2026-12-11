import assert from 'node:assert/strict'
import { signHeaders, __test as signTest } from '../server/xhs/sign.js'
import { normalizeNote, extractNotes, __test } from '../server/xhs/client.js'
import { isXhsCdn } from '../server/xhs/routes.js'

// 签名骨架：确定性、长度稳定、字符表明确（注意：不是小红书真实算法，仅保证骨架可测）
const headers = signHeaders('POST', '/api/sns/web/v1/homefeed', '{"num":20}', 'a1=abc; sessionid=xyz', 1730000000000)
assert.equal(headers['x-s'], 'XWS996520149c7a378853f4d84a979896c6', '签名必须与固定向量一致')
assert.equal(headers['x-t'], '1730000000000')
assert.equal(headers['x-s'].length, 35)
assert.ok(/^XWS[0-9a-f]{32}$/.test(headers['x-s']), 'x-s 必须是前缀 + 32 位十六进制')
assert.equal(signHeaders('POST', '/api/sns/web/v1/homefeed', '{"num":20}', 'a1=abc; sessionid=xyz', 1730000000000)['x-s'], headers['x-s'], '签名必须确定性')
assert.notEqual(signHeaders('POST', '/api/sns/web/v1/search/notes', '{"num":20}', 'a1=abc; sessionid=xyz', 1730000000000)['x-s'], headers['x-s'], '路径变化必须改变签名')
assert.notEqual(signHeaders('POST', '/api/sns/web/v1/homefeed', '{"num":21}', 'a1=abc; sessionid=xyz', 1730000000000)['x-s'], headers['x-s'], '请求体变化必须改变签名')
assert.notEqual(signHeaders('POST', '/api/sns/web/v1/homefeed', '{"num":20}', 'a1=other', 1730000000000)['x-s'], headers['x-s'], 'Cookie 变化必须改变签名')
assert.ok(Buffer.from(headers['x-s-common'], 'base64').toString('utf8').includes('readonly-1'))

// 字段归一化：视频笔记
const rawVideo = {
  id: '66f1a2b3000000001a02a1cd',
  note_card: {
    type: 'video',
    title: '测试视频',
    desc: '一段描述',
    user: { nickname: '作者', avatar: 'https://sns-avatar-qc.xhscdn.com/a.jpg' },
    cover: 'https://sns-webpic-qc.xhscdn.com/c.jpg',
    image_list: [{ url_default: 'https://sns-webpic-qc.xhscdn.com/1.jpg' }],
    video: { duration: 42, media: { stream: { h264: [{ url: 'https://sns-video.xhscdn.com/v.mp4' }] } } },
    interact_info: { liked_count: '1234', collected_count: '56', comment_count: 7 }
  }
}
const video = normalizeNote(rawVideo)
assert.equal(video.id, '66f1a2b3000000001a02a1cd')
assert.equal(video.type, 'video')
assert.equal(video.title, '测试视频')
assert.equal(video.author, '作者')
assert.equal(video.likes, 1234)
assert.equal(video.collects, 56)
assert.equal(video.comments, 7)
assert.equal(video.duration, 42)
assert.equal(video.playUrl, 'https://sns-video.xhscdn.com/v.mp4')
assert.equal(video.pageUrl, 'https://www.xiaohongshu.com/explore/66f1a2b3000000001a02a1cd')
assert.deepEqual(Object.keys(video).sort(), [
  'author', 'avatar', 'collects', 'comments', 'cover', 'desc', 'duration', 'id',
  'images', 'likes', 'pageUrl', 'playUrl', 'title', 'type'
])

// 字段归一化：图文笔记
const photo = normalizeNote({ id: 'abc', note_card: { type: 'normal', image_list: ['https://sns-webpic-qc.xhscdn.com/x.jpg'] } })
assert.equal(photo.type, 'normal')
assert.equal(photo.cover, 'https://sns-webpic-qc.xhscdn.com/x.jpg')
assert.equal(photo.playUrl, '')
assert.equal(normalizeNote({}), null)

// 列表提取：多种包裹结构 + 去重
const extracted = extractNotes({
  items: [
    { id: 'n1', note_card: { title: '一', image_list: [] } },
    { note_card: { note_id: 'n2', image_list: [] } },
    { id: 'n1', note_card: { title: '重复' } }
  ]
})
assert.equal(extracted.length, 2)
assert.deepEqual(extracted.map((item) => item.id).sort(), ['n1', 'n2'])
assert.equal(extractNotes({ data: { notes: [{ id: 'n3' }] } })[0].id, 'n3')

// Cookie 校验
assert.throws(() => __test.normalizeCookie('a=b'.padEnd(32769, 'x')), /32KB|过长/)
assert.throws(() => __test.normalizeCookie('a=b\nc=d'), /控制字符/)
assert.throws(() => __test.normalizeCookie('not-a-cookie'), /格式/)
assert.equal(__test.normalizeCookie('[{"name":"a1","value":"abc"}]'), 'a1=abc')
assert.equal(signTest.deviceToken('a1=abc'), signTest.deviceToken('a1=abc; other=1'))

// CDN 白名单
for (const host of ['www.xiaohongshu.com', 'sns-webpic-qc.xhscdn.com', 'sns-video.xhscdn.com', 'xhsimg.com']) {
  assert.equal(isXhsCdn(host), true, `${host} 应在 CDN 白名单`)
}
for (const host of ['example.com', '127.0.0.1', 'xhscdn.com.evil.test']) {
  assert.equal(isXhsCdn(host), false, `${host} 不应在 CDN 白名单`)
}

console.log('xhs: 签名骨架、字段归一化、Cookie 校验与 CDN 白名单全部通过')
