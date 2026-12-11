import assert from 'node:assert/strict'
import {
  __test,
  NO_PROGRESSIVE_MESSAGE,
  SEARCH_TIMEOUT_MS
} from '../server/youtube/client.js'
import { isYouTubeTarget } from '../server/youtube/proxy.js'

const flatEntry = {
  id: 'abc123XYZ09',
  title: '视频标题',
  channel: '测试频道',
  duration: 125,
  view_count: 123456,
  upload_date: '20261210',
  thumbnails: [
    { url: 'https://i.ytimg.com/vi/abc123XYZ09/hqdefault.jpg', width: 480, height: 360 },
    { url: 'https://i.ytimg.com/vi/abc123XYZ09/maxresdefault.jpg', width: 1280, height: 720 }
  ]
}

const searchFixture = {
  entries: [flatEntry, { id: 'too-short', title: 'Bad' }, null]
}

const videoFixture = {
  id: 'abc123XYZ09',
  title: ' 示例视频 ',
  channel: '测试频道',
  duration: 125,
  view_count: 654321,
  upload_date: '20261210',
  webpage_url: 'https://www.youtube.com/watch?v=abc123XYZ09',
  thumbnails: [{ url: 'https://i.ytimg.com/vi/abc123XYZ/hqdefault.jpg', width: 480, height: 360 }],
  formats: [
    {
      format_id: '137', itag: 137, ext: 'mp4', protocol: 'https',
      vcodec: 'avc1', acodec: 'none', width: 1920, height: 1080, fps: 30, tbr: 5000,
      url: 'https://r5---sn.example.googlevideo.com/videoplayback?itag=137'
    },
    {
      format_id: '140', itag: 140, ext: 'm4a', vcodec: 'none', acodec: 'mp4a',
      width: 0, height: 0, url: 'https://r5---sn.example.googlevideo.com/videoplayback?itag=140'
    },
    {
      format_id: '18', itag: 18, ext: 'mp4', protocol: 'https',
      vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', mimeType: 'video/mp4',
      width: 640, height: 360, fps: 30, tbr: 500, filesize: 12345678,
      url: 'https://rr1---sn.example.googlevideo.com/videoplayback?itag=18'
    },
    {
      format_id: '22', itag: 22, ext: 'mp4', protocol: 'https',
      vcodec: 'avc1', acodec: 'mp3', mimeType: 'video/mp4',
      width: 1280, height: 720, fps: 30, tbr: 1500,
      url: 'https://rr2---sn.example.googlevideo.com/videoplayback?itag=22'
    }
  ]
}

let passed = 0
function check(name, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${name}：期望 ${e}，实际 ${a}`)
  passed += 1
}

const flatEntries = searchFixture.entries.map(__test.normalizeSearchEntry).filter(Boolean)
check('flat 搜索结果数量', flatEntries.length, 2)
check('搜索字段归一化', flatEntries[0], {
  id: 'abc123XYZ09',
  title: '视频标题',
  author: '测试频道',
  avatar: '',
  cover: 'https://i.ytimg.com/vi/abc123XYZ09/maxresdefault.jpg',
  duration: 125,
  views: 123456,
  published: '2026-12-10',
  pageUrl: 'https://www.youtube.com/watch?v=abc123XYZ09',
  streams: []
})

const video = __test.normalizeVideo(videoFixture)
check('详情标题去空格', video.title, '示例视频')
check('只收 progressive mp4', video.streams.map((item) => item.itag), [22, 18])
check('默认取最高画质', __test.chooseStream(video.streams).itag, 22)
check('按 itag 选流', __test.chooseStream(video.streams, '18').label, '360p')
check('按 label 选流', __test.chooseStream(video.streams, '720p').itag, 22)
assert.throws(() => __test.chooseStream(video.streams, '1080p'), /没有这个画质/)
passed += 1

const dashOnly = { ...videoFixture, formats: videoFixture.formats.slice(0, 2) }
check('无 progressive 流返回空数组', __test.normalizeVideo(dashOnly).streams, [])
assert.throws(() => __test.chooseStream([]), (err) => err.status === 422 && err.message === NO_PROGRESSIVE_MESSAGE)
passed += 1

check('视频 id 提取：裸 id', __test.extractVideoId('abc123XYZ09'), 'abc123XYZ09')
check('视频 id 提取：watch', __test.extractVideoId('https://www.youtube.com/watch?v=abc123XYZ09'), 'abc123XYZ09')
check('视频 id 提取：短链', __test.extractVideoId('https://youtu.be/abc123XYZ09'), 'abc123XYZ09')
check('视频 id 提取：非法域名', __test.extractVideoId('https://evil.example/watch?v=abc123XYZ09'), '')

check('搜索命令参数', __test.buildSearchArgs('刘德华 演唱会', 5), [
  '--dump-json', '--flat-playlist', '--no-warnings', '--no-playlist',
  '--socket-timeout', '15', '--retries', '1', 'ytsearch5:刘德华 演唱会'
])
check('取流命令参数', __test.buildVideoArgs('abc123XYZ09'), [
  '--dump-json', '--no-warnings', '--no-playlist', '--socket-timeout', '15', '--retries', '1',
  'https://www.youtube.com/watch?v=abc123XYZ09'
])
check('Cookie 参数白名单', __test.cookieArgs('chrome'), ['--cookies-from-browser', 'chrome'])
check('Cookie 参数拒绝非法值', __test.cookieArgs('--evil'), [])
check('逐行 JSON 搜索结果', __test.parseDumpJson(`${JSON.stringify(flatEntry)}\n${JSON.stringify(videoFixture)}`).length, 2)
check('单条 JSON 详情', __test.parseDumpJson(JSON.stringify(videoFixture))[0].id, 'abc123XYZ09')
check('旧版 entries 包装', __test.parseDumpJson(JSON.stringify(searchFixtureWrap(flatEntry))).length, 1)
check('发布时间归一化', __test.formatPublishDate('20261210'), '2026-12-10')
check('超时提示', __test.describeFailure({ killed: true }, '搜索失败'), `搜索失败：超过 ${SEARCH_TIMEOUT_MS / 1000} 秒，请稍后重试；持续超时请检查代理设置`)

check('媒体代理白名单', isYouTubeTarget('https://rr1---sn.example.googlevideo.com/videoplayback?itag=18'), true)
check('媒体代理拒绝内网', isYouTubeTarget('http://127.0.0.1:8787/admin'), false)
check('媒体代理拒绝外站', isYouTubeTarget('https://evil.example/a.mp4'), false)

console.log(`test-youtube: ${passed} assertions passed`)

function searchFixtureWrap(entry) {
  return { entries: [entry] }
}
