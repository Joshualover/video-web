// 聚合直播离线断言：字段归一化、媒体域名白名单、B站推荐/取流 fixture。
import assert from 'node:assert/strict'
import {
  __test,
  normalizeRoom,
  normalizeRooms,
  normalizeBiliRoom,
  normalizeBiliPlayUrl,
  parseBiliRecommend
} from '../server/live/client.js'
import { resolveMediaTarget } from '../server/live/routes.js'

const expectedFields = [
  'id',
  'platform',
  'title',
  'author',
  'cover',
  'streamUrl',
  'viewerCount',
  'pageUrl'
]

{
  const room = normalizeRoom(
    {
      id: '123',
      platform: 'bilibili',
      title: '游戏 <b>直播</b>',
      uname: '主播',
      cover: 'http://i0.hdslb.com/a.jpg',
      online: 2345,
      pageUrl: 'https://live.bilibili.com/123'
    },
    { idPrefix: 'bilibili:' }
  )
  assert.deepEqual(Object.keys(room), expectedFields)
  assert.equal(room.id, 'bilibili:123')
  assert.equal(room.title, '游戏 直播')
  assert.equal(room.cover, 'https://i0.hdslb.com/a.jpg')
  assert.equal(room.viewerCount, 2345)
  assert.equal(normalizeRoom({}), null)
  assert.equal(normalizeRooms([{ id: 1 }, { id: 1 }, null]).length, 1)
}

{
  const room = normalizeBiliRoom({ roomid: 777, title: '音乐', uname: '歌手', pic: 'https://x/c.jpg', online: '12' })
  assert.equal(room.id, '777')
  assert.equal(room.pageUrl, 'https://live.bilibili.com/777')
  assert.equal(room.viewerCount, 12)
}

process.env.LIVE_CUSTOM_HOSTS = 'example.com, .mylive.example.org'
const allowCases = [
  ['https://xy.bilivideo.com/live.flv', 'https://live.bilibili.com/'],
  ['https://xy.biliapi.net/live.m3u8', 'https://live.bilibili.com/'],
  ['https://pull.douyincdn.com/live.m3u8', 'https://live.douyin.com/'],
  ['https://pull.douyinvod.com/live.flv', 'https://live.douyin.com/'],
  ['https://pull.snssdk.com/live.m3u8', 'https://live.douyin.com/']
]
for (const [url, referer] of allowCases) {
  const target = resolveMediaTarget(url)
  assert.equal(target.error, undefined, `${url} 应被放行`)
  assert.equal(target.referer, referer)
  assert.equal(target.url.href, url)
}
assert.equal(resolveMediaTarget('https://live.example.com/x.m3u8').referer, '')
assert.match(resolveMediaTarget('file:///etc/passwd').error, /仅允许/)
for (const url of [
  'https://evil.com/live.m3u8',
  'https://bilivideo.com.evil.com/live.flv',
  'http://127.0.0.1/live.m3u8'
]) {
  assert.match(resolveMediaTarget(url).error, /白名单/)
}
delete process.env.LIVE_CUSTOM_HOSTS

const recommendFixture = {
  code: 0,
  data: {
    recommend_room_list: [
      {
        roomid: 101,
        title: '英雄联盟 <em>比赛</em>',
        uname: '解说',
        cover: 'http://i0.hdslb.com/c101.jpg',
        online: 8800
      }
    ],
    ranking_list: [
      { roomid: 102, title: '唱歌', uname: '歌手', keyframe: 'https://i0.hdslb.com/c102.jpg', online: 300 }
    ]
  }
}
const recommended = parseBiliRecommend(recommendFixture)
assert.equal(recommended.length, 2)
assert.equal(recommended[0].id, '101')
assert.equal(recommended[0].title, '英雄联盟 比赛')
assert.equal(recommended[1].cover, 'https://i0.hdslb.com/c102.jpg')
assert.throws(() => parseBiliRecommend({ code: -352, data: {} }), /B站推荐列表失败/)

const flvFixture = {
  code: 0,
  data: {
    live_status: 1,
    quality: 80,
    durl: [{ url: 'http://xy.bilivideo.com/live_bit_ab.flv?exp=1', format: 'flv' }]
  }
}
const flv = normalizeBiliPlayUrl(flvFixture)
assert.equal(flv.protocol, 'flv')
assert.equal(flv.streamUrl, 'https://xy.bilivideo.com/live_bit_ab.flv?exp=1')
assert.equal(flv.quality, 80)
assert.deepEqual(flv.formats, ['flv'])

const hlsFixture = {
  code: 0,
  data: { live_status: 1, quality: 80, durl: [], hls_url: 'https://xy.bilivideo.com/live.m3u8?token=1' }
}
assert.equal(normalizeBiliPlayUrl(hlsFixture).protocol, 'hls')
assert.throws(() => normalizeBiliPlayUrl({ code: 0, data: { live_status: 0, durl: [] } }), /主播未开播/)
assert.throws(() => normalizeBiliPlayUrl({ code: -400, data: {} }), /B站取流失败/)

const douyinFixture = {
  status_code: 0,
  data: [
    {
      type: 1,
      lives: {
        rawdata: JSON.stringify({
          status: 0,
          title: '抖音直播',
          id_str: '9001',
          owner: { web_rid: '9002', nickname: '主播' },
          stats: { user_count_str: '1.2万' },
          cover: { url_list: ['https://p.douyincdn.com/c.jpg'] },
          stream_url: {
            hls_pull_url_map: { FULL_HD1: { url_list: ['https://pull.douyincdn.com/live.m3u8'] } }
          }
        })
      }
    }
  ]
}
const douyinRooms = __test.parseDouyinSearch(douyinFixture)
assert.equal(douyinRooms.length, 1)
assert.equal(douyinRooms[0].id, 'douyin:9002')
assert.equal(douyinRooms[0].viewerCount, 12000)
assert.equal(douyinRooms[0].platform, 'douyin')

console.log('live: all assertions passed')
