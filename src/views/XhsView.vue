<script setup>
import { onMounted, reactive, ref } from 'vue'
import {
  AlertTriangle,
  Bookmark,
  Cookie,
  ExternalLink,
  Heart,
  Image as ImageIcon,
  Loader2,
  MessageCircle,
  Play,
  RefreshCw,
  Search,
  X
} from 'lucide-vue-next'
import { formatCount, formatSeconds, xhsApi } from '../lib/xhs'
import { useUiStore } from '../stores/ui'

const uiStore = useUiStore()
const status = ref({ configured: false, channels: [], proxy: {} })
const mode = ref('feed')
const keyword = ref('')
const items = ref([])
const cursor = ref('')
const hasMore = ref(false)
const loading = ref(false)
const error = ref('')
const detail = ref(null)
const detailOpen = ref(false)
const loadingDetail = ref(false)
const cookieOpen = ref(false)
const cookieText = ref('')
const savingCookie = ref(false)
const failedImages = reactive(new Set())

async function refreshStatus() {
  try {
    status.value = await xhsApi.status()
  } catch (err) {
    error.value = err?.message || '读取小红书状态失败'
  }
}

async function load(reset = true) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const page = mode.value === 'search'
      ? await xhsApi.search(keyword.value.trim(), reset ? '' : cursor.value)
      : await xhsApi.feed('recommend', reset ? '' : cursor.value)
    const list = Array.isArray(page.items) ? page.items : []
    items.value = reset ? list : [...items.value, ...list.filter((item) => !items.value.some((old) => old.id === item.id))]
    cursor.value = page.nextCursor || ''
    hasMore.value = Boolean(page.hasMore)
  } catch (err) {
    // 未配置 Cookie 时，下方引导卡片已说明原因，不重复弹错误条/toast。
    if (status.value.configured) {
      error.value = err?.message || '加载失败'
      uiStore.toast(error.value, 'error')
    }
  } finally {
    loading.value = false
  }
}

function doSearch() {
  const wd = keyword.value.trim()
  if (!wd) return
  mode.value = 'search'
  load(true)
}

function showFeed() {
  if (mode.value === 'feed') return
  mode.value = 'feed'
  load(true)
}

async function openDetail(item) {
  if (!item?.id) return
  detailOpen.value = true
  loadingDetail.value = true
  detail.value = null
  try {
    const data = await xhsApi.note(item.id)
    detail.value = data.item || null
  } catch (err) {
    uiStore.toast(err?.message || '读取笔记详情失败', 'error')
  } finally {
    loadingDetail.value = false
  }
}

async function saveCookie() {
  savingCookie.value = true
  try {
    await xhsApi.saveCookie(cookieText.value.trim())
    await refreshStatus()
    cookieOpen.value = false
    uiStore.toast('Cookie 已保存到服务端 data/xiaohongshu.json', 'success')
    load(true)
  } catch (err) {
    uiStore.toast(err?.message || '保存 Cookie 失败', 'error')
  } finally {
    savingCookie.value = false
  }
}

async function clearStoredCookie() {
  try {
    await xhsApi.clearCookie()
    cookieText.value = ''
    await refreshStatus()
    uiStore.toast('已清除服务端 Cookie', 'success')
    items.value = []
  } catch (err) {
    uiStore.toast(err?.message || '清除 Cookie 失败', 'error')
  }
}

onMounted(() => {
  refreshStatus().then(() => load(true))
})
</script>

<template>
  <section class="xhs-page">
    <header class="toolbar">
      <div class="brand">
        <span class="brand-mark"><Bookmark :size="20" fill="currentColor" /></span>
        <div class="brand-copy">
          <h1>小红书</h1>
          <p>笔记浏览 · 图文 / 视频 — 只读模式</p>
        </div>
        <span class="status-pill" :class="{ on: status.configured }">
          <span class="dot" />{{ status.bridge ? `桥接 ${status.bridge.count} 条` : (status.configured ? 'Cookie 已配置' : '未接入数据') }}
        </span>
      </div>
      <div class="toolbar-actions">
        <button type="button" class="chip" :class="{ active: mode === 'feed' }" @click="showFeed">发现</button>
        <form class="search" @submit.prevent="doSearch">
          <Search :size="16" />
          <input v-model="keyword" type="search" placeholder="搜索小红书笔记" aria-label="搜索小红书笔记" />
          <button type="submit" :disabled="loading"><Search :size="15" /></button>
        </form>
        <button class="icon-btn" type="button" title="设置 Cookie" @click="cookieOpen = true"><Cookie :size="17" /></button>
      </div>
    </header>

    <div class="notice">
      <AlertTriangle :size="16" />
      <span>数据来自 ego-browser 桥接（复用你已登录的小红书会话）：运行 scripts/xhs-bridge.mjs 导出真实笔记，页面即可展示；签名 API 仅作备用。</span>
      <span v-if="status.bridge">缓存 {{ status.bridge.count }} 条 · {{ new Date(status.bridge.exportedAt).toLocaleString() }}</span>
    </div>

    <div v-if="error" class="alert" role="alert">
      <AlertTriangle :size="17" />
      <span>{{ error }}</span>
      <button type="button" @click="load(true)"><RefreshCw :size="14" /> 重试</button>
    </div>

    <div v-if="!status.configured" class="empty-state panel onboarding">
      <Cookie :size="30" />
      <h2>还没有小红书数据</h2>
      <p>推荐方式：在 ego-browser 登录小红书，运行 <code>ego-browser nodejs &lt; scripts/xhs-bridge.mjs</code> 导出真实笔记（Feed），服务端读取后这里就会显示。也可手动粘贴 Cookie 作为备用。</p>
      <button type="button" class="primary-btn" @click="cookieOpen = true">手动设置 Cookie</button>
    </div>

    <div v-else class="feed-wrap">
      <div class="panel-head">
        <h2>{{ mode === 'search' ? `「${keyword}」的结果` : '发现' }}</h2>
        <span v-if="loading" class="panel-count"><Loader2 class="spin" :size="14" /> 加载中…</span>
        <span v-else class="panel-count">{{ items.length }} 篇笔记</span>
      </div>

      <div v-if="loading && !items.length" class="waterfall">
        <div v-for="n in 8" :key="n" class="note-card panel skeleton-card">
          <span class="note-cover skeleton-block" />
          <span class="note-body"><span class="skeleton-line" /><span class="skeleton-line short" /></span>
        </div>
      </div>
      <div v-else-if="!items.length" class="empty-state panel">
        <Bookmark :size="28" />
        <p>没有笔记，换个关键词试试</p>
      </div>
      <div v-else class="waterfall">
        <article
          v-for="item in items"
          :key="item.id"
          class="note-card panel"
          @click="openDetail(item)"
        >
          <div class="note-cover">
            <img v-if="item.cover && !failedImages.has(item.id)" :src="item.cover" :alt="item.title || '小红书笔记'" loading="lazy" @error="failedImages.add(item.id)" />
            <div v-else class="cover-fallback"><component :is="item.type === 'video' ? Play : ImageIcon" :size="26" /></div>
            <span v-if="item.type === 'video'" class="video-tag"><Play :size="12" fill="currentColor" /> 视频</span>
            <span v-else-if="item.images.length > 1" class="video-tag">{{ item.images.length }} 图</span>
          </div>
          <div class="note-body">
            <div class="note-title">{{ item.title || item.desc || '未命名笔记' }}</div>
            <div class="note-meta">
              <span>{{ item.author || '小红书用户' }}</span>
              <span class="note-likes"><Heart :size="12" fill="currentColor" /> {{ formatCount(item.likes) }}</span>
            </div>
          </div>
        </article>
      </div>

      <button v-if="hasMore" class="load-more" type="button" :disabled="loading" @click="load(false)">
        <Loader2 v-if="loading" :size="15" class="spin" />
        {{ loading ? '加载中…' : '加载更多' }}
      </button>
    </div>

    <div v-if="detailOpen" class="modal-mask" @click.self="detailOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="笔记详情">
        <div class="modal-head">
          <h2>笔记详情</h2>
          <button type="button" class="icon-btn" @click="detailOpen = false"><X :size="17" /></button>
        </div>
        <div v-if="loadingDetail" class="detail-loading"><Loader2 :size="26" class="spin" /><span>读取笔记…</span></div>
        <template v-else-if="detail">
          <div v-if="detail.playUrl" class="detail-media">
            <video :src="detail.playUrl" controls playsinline preload="metadata" />
          </div>
          <div v-else-if="detail.images.length" class="detail-images">
            <img v-for="(url, index) in detail.images" :key="index" :src="url" :alt="`图片 ${index + 1}`" loading="lazy" />
          </div>
          <div v-else-if="detail.cover" class="detail-media"><img :src="detail.cover" alt="" /></div>
          <h3 class="detail-title">{{ detail.title || detail.desc }}</h3>
          <p v-if="detail.desc && detail.title" class="detail-desc">{{ detail.desc }}</p>
          <div class="detail-stats">
            <span><Heart :size="14" /> {{ formatCount(detail.likes) }}</span>
            <span><Bookmark :size="14" /> {{ formatCount(detail.collects) }}</span>
            <span><MessageCircle :size="14" /> {{ formatCount(detail.comments) }}</span>
            <span v-if="detail.duration">{{ formatSeconds(detail.duration) }}</span>
            <a :href="detail.pageUrl" target="_blank" rel="noopener noreferrer"><ExternalLink :size="14" /> 原笔记</a>
          </div>
        </template>
        <div v-else class="detail-loading"><AlertTriangle :size="24" /><span>未获取到笔记内容</span></div>
      </div>
    </div>

    <div v-if="cookieOpen" class="modal-mask" @click.self="cookieOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="设置小红书 Cookie">
        <div class="modal-head"><h2>小红书 Cookie</h2><button type="button" class="icon-btn" @click="cookieOpen = false"><X :size="17" /></button></div>
        <p class="modal-tip">在浏览器登录小红书后，从开发者工具复制整条 Cookie 粘贴到下面；服务端以 0600 权限保存在 <code>data/xiaohongshu.json</code>，不会下发到页面。注意：当前骨架签名不等价于站点真实算法，配置 Cookie 后仍可能被拒。</p>
        <textarea v-model="cookieText" rows="7" spellcheck="false" placeholder="a1=...; sessionid=...; web_session=..." />
        <div class="modal-actions">
          <button type="button" class="primary-btn" :disabled="savingCookie || !cookieText.trim()" @click="saveCookie">{{ savingCookie ? '保存中…' : '保存 Cookie' }}</button>
          <button v-if="status.configured" type="button" class="ghost-btn" @click="clearStoredCookie">清除已保存的 Cookie</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.xhs-page { --brand: #ff2442; --brand-soft: rgba(255, 36, 66, .14); max-width: 1360px; margin: 0 auto; padding: clamp(16px, 3vw, 30px); display: grid; gap: 16px; }
.toolbar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand-mark { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 13px; color: #fff; background: linear-gradient(145deg, #ff5e7a, var(--brand)); box-shadow: 0 6px 18px rgba(255, 36, 66, .28); }
.brand-copy h1 { margin: 0; font-size: clamp(19px, 1.4vw + 15px, 25px); letter-spacing: -.5px; }
.brand-copy p { margin: 2px 0 0; color: var(--text-faint); font-size: 12px; }
.status-pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 999px; font-size: 11px; color: var(--text-dim); }
.status-pill .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-faint); }
.status-pill.on { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 45%, transparent); }
.status-pill.on .dot { background: var(--ok); }
.toolbar-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-left: auto; }
.chip { border: 1px solid var(--border); background: var(--panel); color: var(--text-dim); border-radius: 9px; padding: 8px 16px; font-size: 13px; transition: color .15s, border-color .15s, background .15s, scale .12s; }
.chip:hover { color: var(--text); }
.chip:active { scale: .96; }
.chip.active { color: #fff; border-color: var(--brand); background: var(--brand); font-weight: 600; }
.search { display: flex; align-items: center; gap: 8px; min-width: 240px; padding: 5px 6px 5px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--text-faint); transition: border-color .15s; }
.search:focus-within { border-color: var(--brand); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text); }
.search button { display: grid; place-items: center; border: 0; border-radius: 7px; background: var(--brand); color: #fff; padding: 7px; transition: filter .15s, scale .12s; }
.search button:hover:not(:disabled) { filter: brightness(1.12); }
.search button:active { scale: .93; }
.icon-btn { display: inline-grid; place-items: center; width: 40px; height: 40px; border: 1px solid var(--border); background: var(--panel); color: var(--text-dim); border-radius: 10px; transition: color .15s, border-color .15s, scale .12s; }
.icon-btn:hover { color: var(--brand); border-color: var(--brand); }
.icon-btn:active { scale: .94; }
.notice { display: flex; align-items: center; gap: 10px; padding: 11px 14px; border: 1px solid color-mix(in srgb, var(--warning) 40%, transparent); background: color-mix(in srgb, var(--warning) 9%, transparent); border-radius: 10px; color: var(--warning); font-size: 12.5px; }
.alert { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent); background: color-mix(in srgb, var(--danger) 10%, transparent); border-radius: 10px; color: var(--danger); font-size: 13px; }
.alert span { flex: 1; }
.alert button { display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent; color: inherit; font-size: 13px; }
.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; }
.panel-head { display: flex; align-items: center; gap: 10px; }
.panel-head h2 { margin: 0; font-size: 16px; }
.panel-count { display: inline-flex; align-items: center; gap: 5px; color: var(--text-faint); font-size: 12px; }
.onboarding { display: grid; place-content: center; justify-items: center; gap: 12px; padding: 64px 20px; text-align: center; color: var(--text-dim); }
.onboarding h2 { margin: 0; color: var(--text); font-size: 18px; }
.onboarding p { margin: 0; max-width: 460px; font-size: 13px; line-height: 1.7; }
.primary-btn { border: 0; border-radius: 9px; background: var(--brand); color: #fff; padding: 10px 20px; font-size: 13px; font-weight: 600; transition: filter .15s, scale .12s; }
.primary-btn:hover:not(:disabled) { filter: brightness(1.12); }
.primary-btn:active { scale: .97; }
.feed-wrap { display: grid; gap: 14px; }
.waterfall { columns: 4; column-gap: 14px; }
@media (max-width: 1100px) { .waterfall { columns: 3; } }
@media (max-width: 760px) { .waterfall { columns: 2; } }
.note-card { display: inline-block; width: 100%; margin: 0 0 14px; overflow: hidden; cursor: pointer; transition: transform .18s, border-color .18s, box-shadow .18s; break-inside: avoid; }
.note-card:hover { transform: translateY(-3px); border-color: var(--brand); box-shadow: 0 12px 28px rgba(0, 0, 0, .26); }
.note-card:active { transform: translateY(-1px) scale(.99); }
.note-cover { position: relative; display: block; width: 100%; aspect-ratio: 3 / 4; background: var(--panel-3); overflow: hidden; }
.note-cover img { width: 100%; height: 100%; object-fit: cover; transition: scale .35s ease; }
.note-card:hover .note-cover img { scale: 1.05; }
.cover-fallback { display: grid; place-items: center; width: 100%; height: 100%; color: var(--text-faint); }
.video-tag { position: absolute; top: 8px; right: 8px; display: inline-flex; align-items: center; gap: 3px; padding: 3px 7px; border-radius: 6px; background: rgba(0, 0, 0, .62); color: #fff; font-size: 10px; }
.note-body { display: grid; gap: 6px; padding: 10px 12px 12px; }
.note-title { font-size: 13px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.note-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--text-dim); font-size: 11px; }
.note-likes { display: inline-flex; align-items: center; gap: 4px; color: var(--brand); }
.load-more { width: 100%; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text-dim); border-radius: 9px; padding: 10px; font-size: 13px; transition: border-color .15s, color .15s; }
.load-more:hover:not(:disabled) { border-color: var(--brand); color: var(--brand); }
.empty-state { display: grid; place-content: center; justify-items: center; gap: 10px; padding: 48px 16px; color: var(--text-faint); text-align: center; }
.empty-state p { margin: 0; font-size: 13px; }
.modal-mask { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; padding: 20px; background: var(--overlay-bg); backdrop-filter: blur(4px); }
.modal { width: min(640px, 100%); max-height: 86dvh; overflow: auto; background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 22px; box-shadow: var(--shadow); }
.modal-head { display: flex; align-items: center; justify-content: space-between; }
.modal-head h2 { margin: 0; font-size: 18px; }
.modal-tip { color: var(--text-dim); font-size: 12.5px; line-height: 1.7; }
.modal textarea { width: 100%; resize: vertical; border: 1px solid var(--border); border-radius: 9px; padding: 11px; background: var(--bg-soft); color: var(--text); font-family: ui-monospace, monospace; font-size: 12px; }
.modal-actions { display: flex; gap: 10px; margin-top: 14px; }
.ghost-btn { border: 1px solid var(--border); background: transparent; color: var(--text-dim); border-radius: 9px; padding: 10px 16px; font-size: 13px; }
.detail-loading { display: grid; place-content: center; justify-items: center; gap: 10px; padding: 48px 0; color: var(--text-faint); font-size: 13px; }
.detail-media { border-radius: 10px; overflow: hidden; background: #000; }
.detail-media video, .detail-media img { display: block; width: 100%; max-height: 60dvh; object-fit: contain; }
.detail-images { display: grid; gap: 8px; }
.detail-images img { width: 100%; border-radius: 8px; }
.detail-title { margin: 16px 0 0; font-size: 16px; line-height: 1.5; }
.detail-desc { margin: 8px 0 0; color: var(--text-dim); font-size: 13px; line-height: 1.65; white-space: pre-wrap; }
.detail-stats { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; margin-top: 14px; color: var(--text-dim); font-size: 12px; }
.detail-stats span, .detail-stats a { display: inline-flex; align-items: center; gap: 5px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.skeleton-block, .skeleton-line { display: block; border-radius: 7px; background: linear-gradient(100deg, var(--panel-2) 30%, var(--panel-3) 50%, var(--panel-2) 70%) 0 0 / 250% 100%; animation: shimmer 1.6s linear infinite; }
.skeleton-card .note-cover { background: none; }
.skeleton-line { height: 11px; width: 85%; }
.skeleton-line.short { width: 55%; }
@keyframes shimmer { to { background-position: -250% 0; } }
:where(button, a, input, textarea, .note-card):focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .spin, .skeleton-block, .skeleton-line { animation: none; }
  .note-card, .note-cover img, button { transition: none; }
}
</style>
