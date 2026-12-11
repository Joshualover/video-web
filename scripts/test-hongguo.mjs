import assert from 'node:assert/strict'
import { normalizeSeries, normalizeSeriesList, extractPage } from '../server/hongguo/client.js'
import { isHongguoCdn } from '../server/hongguo/routes.js'

// 剧集归一化
const raw = {
  series_id: '7100000000000101',
  video_detail: {
    series_title: '测试短剧', series_desc: '简介', episode_cnt: 12,
    series_status: 1, category: '逆袭', score: '9.2', tags: '热血,逆袭',
    thumb_url: 'https://p3.fqnovelpic.com/cover.jpg'
  }
}
const item = normalizeSeries(raw)
assert.equal(item.id, '7100000000000101')
assert.equal(item.title, '测试短剧')
assert.equal(item.episodes, 12)
assert.equal(item.finished, true)
assert.equal(item.score, '9.2')
assert.deepEqual(item.tags, ['热血', '逆袭'])
assert.equal(item.cover, 'https://p3.fqnovelpic.com/cover.jpg')
assert.equal(item.pageUrl, 'https://www.hongguoduanju.com/player/7100000000000101')
assert.equal(normalizeSeries({}), null)

// 去重
const list = normalizeSeriesList([raw, { series_id: '7100000000000101', series_title: '重复' }, { series_id: 'x', title: '另一部' }])
assert.equal(list.length, 2)
assert.deepEqual(list.map((i) => i.id).sort(), ['7100000000000101', 'x'])

// search/tab 页面提取
const page = extractPage({
  search_tabs: [
    { tab_type: 11, has_more: true, next_offset: '12', data: [{ video_data: raw }] },
    { tab_type: 12, has_more: false, data: [] }
  ]
})
assert.equal(page.items.length, 1)
assert.equal(page.hasMore, true)
assert.equal(page.nextCursor, '12')
assert.equal(extractPage({}).items.length, 0)

// CDN 白名单
for (const host of ['p3.fqnovelpic.com', 'api5-normal-sinfonlinea.fqnovel.com', 'v3-webvcl.bytedance.com', 'lf.snssdk.com']) {
  assert.equal(isHongguoCdn(host), true, `${host} 应在 CDN 白名单`)
}
for (const host of ['example.com', '127.0.0.1', 'fqnovelpic.com.evil.test']) {
  assert.equal(isHongguoCdn(host), false, `${host} 不应在 CDN 白名单`)
}

console.log('hongguo: 剧集归一化、页面提取与 CDN 白名单全部通过')
