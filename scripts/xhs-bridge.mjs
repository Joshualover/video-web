// 小红书数据桥接脚本（用 ego-browser 运行，不是普通 node 脚本）：
//   ego-browser nodejs < scripts/xhs-bridge.mjs
//
// 利用你在 ego-browser 里已登录的小红书会话，从页面 SSR 状态/页面自身请求里
// 提取真实笔记数据，导出到 data/xhs-bridge.json；服务端 xhs 模块读取该文件展示。
// 这样绕开 x-s 签名逆向（闭源混淆 JS），数据真实、稳定。
//
// 用法：
//   1) 先在 ego-browser 里登录小红书并打开首页 /explore（或搜索结果页）
//   2) 运行：ego-browser nodejs < scripts/xhs-bridge.mjs
//   3) 刷新小红书页面（Web 服务端会自动读取最新缓存）

const fs = await import('node:fs/promises')
const OUT = '/Users/lkbin/orca/workspaces/video-web/mydouyin/data/xhs-bridge.json'

const task = await taskSpace('xhs bridge export')
const page = task.page('p1')
const url = await page.url()
if (!url.includes('xiaohongshu.com')) {
  // 导航到小红书首页；登录态在 ego-browser 配置里，跨 TaskSpace 保留
  await page.goto('https://www.xiaohongshu.com/explore', { timeout: 30000 })
  await page.waitForTimeout(2500)
}

// 归一化函数（浏览器上下文内）
const payload = await page.evaluate(() => {
  const unwrap = (v) => (v && Object.prototype.hasOwnProperty.call(v, '_value') ? v._value : v)
  const state = window.__INITIAL_STATE__ || {}
  const pickCover = (cover) => {
    const list = cover?.infoList || []
    const url = list.find((i) => /WB_DFT|WB_PRV/.test(i.imageScene || ''))?.url || cover?.urlDefault || cover?.urlPre || cover?.url || ''
    return String(url).replace(/^http:/, 'https:')
  }
  const normalize = (x) => {
    const c = x?.noteCard
    if (!c) return null
    const id = String(x.id || c.noteId || '')
    if (!id) return null
    return {
      id,
      type: c.type === 'video' ? 'video' : 'normal',
      title: String(c.displayTitle || c.title || ''),
      desc: String(c.desc || ''),
      author: String(c.user?.nickname || c.user?.nickName || ''),
      avatar: String(c.user?.avatar || '').replace(/^http:/, 'https:'),
      cover: pickCover(c.cover),
      likes: String(c.interactInfo?.likedCount || '0'),
      collects: String(c.interactInfo?.collectedCount || '0'),
      comments: String(c.interactInfo?.commentCount || '0'),
      pageUrl: 'https://www.xiaohongshu.com/explore/' + id + (x.xsecToken ? '?xsec_token=' + encodeURIComponent(x.xsecToken) : '')
    }
  }
  const out = { source: 'egolink', exportedAt: Date.now(), pageUrl: location.href, feed: [], search: [], note: null }
  // feed
  const feeds = unwrap(state.feed?.feeds)
  if (Array.isArray(feeds)) out.feed = feeds.map(normalize).filter(Boolean)
  // search（搜索结果页的 SSR 状态）
  const searchFeeds = unwrap(state.search?.feeds) || unwrap(state.search?.notes)
  if (Array.isArray(searchFeeds)) out.search = searchFeeds.map(normalize).filter(Boolean)
  // 当前笔记详情
  const note = unwrap(state.note?.noteDetailMap)
  if (note && typeof note === 'object') {
    const first = Object.values(note)[0]
    const nd = unwrap(first?.note)
    if (nd) {
      out.note = {
        id: String(nd.noteId || ''),
        title: String(nd.title || ''),
        desc: String(nd.desc || ''),
        type: nd.type === 'video' ? 'video' : 'normal',
        cover: pickCover(nd.imageList?.[0]),
        images: (nd.imageList || []).map((i) => String(i.urlDefault || i.urlPre || i.url || '').replace(/^http:/, 'https:')).filter(Boolean),
        author: String(nd.user?.nickname || ''),
        likes: String(nd.interactInfo?.likedCount || '0')
      }
    }
  }
  return out
})

await fs.mkdir('/Users/lkbin/orca/workspaces/video-web/mydouyin/data', { recursive: true })
await fs.writeFile(OUT, JSON.stringify(payload, null, 2), 'utf8')
console.log(JSON.stringify({ exported: OUT, feed: payload.feed.length, search: payload.search.length, hasNote: !!payload.note, pageUrl: payload.pageUrl }))
