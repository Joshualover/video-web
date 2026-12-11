<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cookie,
  ExternalLink,
  Heart,
  Keyboard,
  Loader2,
  MessageCircle,
  Play,
  RefreshCw,
  Search,
  X
} from 'lucide-vue-next'
import { tiktokApi, formatCount, formatSeconds } from '../lib/tiktok'
import { useUiStore } from '../stores/ui'

const uiStore = useUiStore()
const status = ref({ configured: false, channels: [], proxyReady: false })
const keyword = ref('')
const mode = ref('feed')
const items = ref([])
const cursor = ref('')
const hasMore = ref(true)
const loading = ref(false)
const error = ref('')
const selected = ref(0)
const cookieOpen = ref(false)
const cookieText = ref('')
const savingCookie = ref(false)
const videoRef = ref(null)

const current = computed(() => items.value[selected.value] || null)

async function load(reset = true) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const page =
      mode.value === 'search'
        ? await tiktokApi.search(keyword.value.trim(), reset ? 0 : cursor.value)
        : await tiktokApi.feed(reset ? '' : cursor.value)
    const list = Array.isArray(page.items) ? page.items : []
    items.value = reset
      ? list
      : [...items.value, ...list.filter((item) => !items.value.some((old) => old.id === item.id))]
    cursor.value = page.nextCursor || ''
    hasMore.value = Boolean(page.hasMore)
    if (reset) selected.value = 0
  } catch (err) {
    error.value = err?.message || '加载失败'
    uiStore.toast(error.value, 'error')
  } finally {
    loading.value = false
  }
}

function showFeed() {
  if (mode.value === 'feed') return
  mode.value = 'feed'
  items.value = []
  load(true)
}

function doSearch() {
  const keywordValue = keyword.value.trim()
  if (!keywordValue) return
  mode.value = 'search'
  items.value = []
  load(true)
}

function select(index) {
  if (index < 0 || index >= items.value.length) return
  selected.value = index
  if (videoRef.value) videoRef.value.currentTime = 0
}

function next() {
  if (selected.value + 1 < items.value.length) select(selected.value + 1)
  else if (hasMore.value) load(false)
}

function prev() {
  if (selected.value > 0) select(selected.value - 1)
}

async function refreshStatus() {
  try {
    status.value = await tiktokApi.status()
  } catch (err) {
    error.value = err?.message || '读取 TikTok 状态失败'
  }
}

async function saveCookie() {
  savingCookie.value = true
  try {
    await tiktokApi.saveCookie(cookieText.value.trim())
    await refreshStatus()
    cookieOpen.value = false
    uiStore.toast('Cookie 已保存到服务端 data/tiktok.json', 'success')
    load(true)
  } catch (err) {
    uiStore.toast(err?.message || '保存 Cookie 失败', 'error')
  } finally {
    savingCookie.value = false
  }
}

async function clearStoredCookie() {
  try {
    await tiktokApi.clearCookie()
    cookieText.value = ''
    await refreshStatus()
    uiStore.toast('已清除服务端 Cookie', 'success')
    load(true)
  } catch (err) {
    uiStore.toast(err?.message || '清除 Cookie 失败', 'error')
  }
}

function onKeydown(event) {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
  if (event.key === 'ArrowDown') next()
  else if (event.key === 'ArrowUp') prev()
  else if (event.key === ' ') {
    event.preventDefault()
    if (videoRef.value) videoRef.value.paused ? videoRef.value.play() : videoRef.value.pause()
  }
}

onMounted(() => {
  refreshStatus()
  load(true)
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <section class="tt-page">
    <header class="toolbar">
      <div class="brand">
        <span class="brand-mark"><Play :size="20" fill="currentColor" /></span>
        <div class="brand-copy">
          <h1>TikTok</h1>
          <p>For You · 搜索 — 竖屏沉浸流</p>
        </div>
        <span class="status-pill" :class="{ on: status.configured }">
          <span class="dot" />{{ status.configured ? 'Cookie 已配置' : '游客模式' }}
        </span>
        <span v-if="status.proxyReady === false" class="status-pill danger"><span class="dot" />未配置海外代理</span>
      </div>
      <div class="toolbar-actions">
        <button type="button" class="tab" :class="{ active: mode === 'feed' }" @click="showFeed">For You</button>
        <form class="search" @submit.prevent="doSearch">
          <Search :size="16" />
          <input v-model="keyword" type="search" placeholder="搜索 TikTok 视频" aria-label="搜索 TikTok 视频" />
          <button type="submit" :disabled="loading"><Search :size="15" /></button>
        </form>
        <button class="icon-btn" type="button" title="设置 Cookie" @click="cookieOpen = true"><Cookie :size="17" /></button>
      </div>
    </header>

    <div v-if="error" class="alert" role="alert">
      <AlertTriangle :size="17" />
      <span>{{ error }}</span>
      <button type="button" @click="load(true)"><RefreshCw :size="14" /> 重试</button>
    </div>
    <p v-if="mode === 'search'" class="result-hint">「{{ keyword }}」的搜索结果 · {{ items.length }} 条</p>

    <div class="workspace">
      <article class="stage-panel">
        <div class="stage-frame">
          <template v-if="current">
            <video
              v-if="current.playUrl"
              :key="current.id + '|' + current.playUrl"
              ref="videoRef"
              class="stage-video"
              :src="current.playUrl"
              controls
              playsinline
              preload="metadata"
              @ended="next"
            />
            <div v-else class="stage-placeholder"><Play :size="28" /><span>这条视频没有可用的播放地址</span></div>
          </template>
          <div v-else-if="loading" class="stage-placeholder"><Loader2 :size="28" class="spin" /><span>正在加载 TikTok…</span></div>
          <div v-else class="stage-placeholder"><Play :size="28" /><span>暂无视频，试试 For You 或搜索关键词</span></div>
          <div v-if="current" class="stage-overlay">
            <div class="overlay-author">
              <img v-if="current.avatar" :src="current.avatar" alt="" />
              <strong>{{ current.author || 'TikTok 用户' }}</strong>
            </div>
            <p class="overlay-desc">{{ current.desc }}</p>
            <div class="overlay-stats">
              <span><Heart :size="15" /> {{ formatCount(current.likes) }}</span>
              <span><MessageCircle :size="15" /> {{ formatCount(current.comments) }}</span>
              <span v-if="current.duration">{{ formatSeconds(current.duration) }}</span>
              <a v-if="current.pageUrl" :href="current.pageUrl" target="_blank" rel="noopener noreferrer" title="在 TikTok 打开"><ExternalLink :size="15" /></a>
            </div>
          </div>
        </div>
        <div class="stage-footer">
          <div class="stage-actions">
            <button type="button" :disabled="selected === 0" @click="prev"><ChevronUp :size="16" /> 上一条</button>
            <span class="stage-count">{{ items.length ? selected + 1 : 0 }} / {{ items.length }}</span>
            <button type="button" @click="next">下一条 <ChevronDown :size="16" /></button>
          </div>
          <span class="keyboard-hint"><Keyboard :size="14" /> ↑↓ 切换 · 空格暂停</span>
        </div>
      </article>

      <aside class="side-col">
        <div class="panel-head"><h3>本批视频</h3><span class="panel-count">{{ items.length }}</span></div>
        <div v-if="loading && !items.length" class="card-grid">
          <div v-for="n in 8" :key="n" class="media-card skeleton-card">
            <span class="thumb skeleton-block" />
            <span class="card-title skeleton-line" />
          </div>
        </div>
        <div v-else-if="!items.length" class="empty-state">
          <Play :size="26" />
          <p>没有视频，试试 For You 或搜索关键词</p>
        </div>
        <div v-else class="card-grid">
          <button
            v-for="(item, index) in items"
            :key="item.id"
            type="button"
            class="media-card"
            :class="{ active: index === selected }"
            @click="select(index)"
          >
            <span class="thumb">
              <img v-if="item.cover" :src="item.cover" alt="" loading="lazy" />
              <span v-else class="thumb-fallback"><Play :size="18" fill="currentColor" /></span>
              <span class="rank">{{ index + 1 }}</span>
              <span class="play-hint"><Play :size="16" fill="currentColor" /></span>
            </span>
            <span class="card-title">{{ item.desc || item.author || 'TikTok 视频' }}</span>
          </button>
        </div>
        <button v-if="hasMore" class="load-more" type="button" :disabled="loading" @click="load(false)">
          <Loader2 v-if="loading" :size="15" class="spin" />
          {{ loading ? '加载中…' : '加载更多' }}
        </button>
      </aside>
    </div>

    <div v-if="cookieOpen" class="modal-mask" @click.self="cookieOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="设置 TikTok Cookie">
        <div class="modal-head"><h2>TikTok Cookie</h2><button type="button" class="icon-btn" @click="cookieOpen = false"><X :size="17" /></button></div>
        <p class="modal-tip">在浏览器登录 TikTok 后复制整条 Cookie 粘贴到下面；服务端以 0600 权限保存在 <code>data/tiktok.json</code>，不会下发到页面。风控严格，请配合可用的 VOD_HTTP_PROXY 使用。</p>
        <textarea v-model="cookieText" rows="7" spellcheck="false" placeholder="msToken=...; ttwid=...; sessionid=..." />
        <div class="modal-actions">
          <button type="button" class="primary-btn" :disabled="savingCookie || !cookieText.trim()" @click="saveCookie">{{ savingCookie ? '保存中…' : '保存 Cookie' }}</button>
          <button v-if="status.configured" type="button" class="ghost-btn" @click="clearStoredCookie">清除已保存的 Cookie</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tt-page { --brand: #fe2c55; --brand-2: #25f4ee; --brand-soft: rgba(254, 44, 85, .14); max-width: 1360px; margin: 0 auto; padding: clamp(16px, 3vw, 30px); display: grid; gap: 18px; }
.toolbar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand-mark { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 13px; color: #fff; background: linear-gradient(145deg, var(--brand-2), var(--brand)); box-shadow: 0 6px 18px rgba(254, 44, 85, .28); }
.brand-copy h1 { margin: 0; font-size: clamp(19px, 1.4vw + 15px, 25px); letter-spacing: -.5px; }
.brand-copy p { margin: 2px 0 0; color: var(--text-faint); font-size: 12px; }
.status-pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 999px; font-size: 11px; color: var(--text-dim); }
.status-pill .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-faint); }
.status-pill.on { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 45%, transparent); }
.status-pill.on .dot { background: var(--ok); }
.status-pill.danger { color: var(--warning); border-color: color-mix(in srgb, var(--warning) 45%, transparent); }
.status-pill.danger .dot { background: var(--warning); }
.toolbar-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-left: auto; }
.tab { border: 1px solid var(--border); background: var(--panel); color: var(--text-dim); border-radius: 9px; padding: 8px 16px; font-size: 13px; transition: color .15s, border-color .15s, background .15s, scale .12s; }
.tab:hover { color: var(--text); }
.tab:active { scale: .96; }
.tab.active { color: #fff; border-color: var(--brand); background: var(--brand); font-weight: 600; }
.search { display: flex; align-items: center; gap: 8px; min-width: 240px; padding: 5px 6px 5px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel); color: var(--text-faint); transition: border-color .15s; }
.search:focus-within { border-color: var(--brand); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text); }
.search button { display: grid; place-items: center; border: 0; border-radius: 7px; background: var(--brand); color: #fff; padding: 7px; transition: filter .15s, scale .12s; }
.search button:hover:not(:disabled) { filter: brightness(1.12); }
.search button:active { scale: .93; }
.icon-btn { display: inline-grid; place-items: center; width: 40px; height: 40px; border: 1px solid var(--border); background: var(--panel); color: var(--text-dim); border-radius: 10px; transition: color .15s, border-color .15s, scale .12s; }
.icon-btn:hover { color: var(--brand); border-color: var(--brand); }
.icon-btn:active { scale: .94; }
.alert { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent); background: color-mix(in srgb, var(--danger) 10%, transparent); border-radius: 10px; color: var(--danger); font-size: 13px; }
.alert span { flex: 1; }
.alert button { display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent; color: inherit; font-size: 13px; }
.result-hint { margin: 0; color: var(--text-dim); font-size: 13px; }
.workspace { display: grid; grid-template-columns: minmax(0, 1fr) clamp(300px, 26vw, 380px); gap: 18px; align-items: start; }
.stage-panel { display: grid; gap: 12px; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 14px; min-width: 0; }
.stage-frame { position: relative; display: grid; place-items: center; min-height: min(60dvh, 560px); border-radius: 10px; overflow: hidden; background: radial-gradient(80% 60% at 50% 20%, #202330, #08090c 75%); }
.stage-video { height: min(60dvh, 560px); max-width: 100%; aspect-ratio: 9 / 16; object-fit: contain; background: #000; }
.stage-placeholder { display: grid; place-content: center; justify-items: center; gap: 12px; min-height: min(60dvh, 560px); color: var(--text-faint); font-size: 13px; }
.stage-overlay { position: absolute; left: 0; right: 0; bottom: 0; display: grid; gap: 8px; padding: 40px 16px 14px; color: #fff; background: linear-gradient(transparent, rgba(0, 0, 0, .82)); pointer-events: none; }
.stage-overlay a { pointer-events: auto; }
.overlay-author { display: flex; align-items: center; gap: 8px; }
.overlay-author img { width: 34px; height: 34px; border-radius: 50%; object-fit: cover; background: rgba(255, 255, 255, .2); }
.overlay-desc { margin: 0; font-size: 13px; line-height: 1.55; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.overlay-stats { display: flex; align-items: center; gap: 16px; font-size: 12px; color: #e6e6e6; }
.overlay-stats span, .overlay-stats a { display: inline-flex; align-items: center; gap: 5px; }
.stage-footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.stage-actions { display: flex; align-items: center; gap: 10px; }
.stage-actions button { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text); border-radius: 9px; padding: 8px 14px; font-size: 13px; transition: border-color .15s, color .15s, scale .12s; }
.stage-actions button:hover:not(:disabled) { border-color: var(--brand); color: var(--brand); }
.stage-actions button:active { scale: .96; }
.stage-count { color: var(--text-faint); font-size: 12px; font-variant-numeric: tabular-nums; }
.keyboard-hint { display: inline-flex; align-items: center; gap: 6px; color: var(--text-faint); font-size: 11px; }
.side-col { display: grid; gap: 12px; align-content: start; min-width: 0; }
.panel-head { display: flex; align-items: center; gap: 8px; }
.panel-head h3 { margin: 0; font-size: 14px; }
.panel-count { color: var(--text-faint); font-size: 11px; font-variant-numeric: tabular-nums; }
.card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 9px; }
.media-card { position: relative; display: grid; gap: 6px; text-align: left; border: 1px solid transparent; background: transparent; color: var(--text-dim); border-radius: 10px; padding: 4px; min-width: 0; transition: background .15s, border-color .15s, transform .15s; }
.media-card:hover { background: var(--panel-2); transform: translateY(-3px); }
.media-card:active { transform: translateY(-1px) scale(.98); }
.media-card.active { border-color: var(--brand); background: var(--brand-soft); color: var(--text); }
.thumb { position: relative; display: block; aspect-ratio: 9 / 14; border-radius: 8px; overflow: hidden; background: var(--panel-3); }
.thumb img { width: 100%; height: 100%; object-fit: cover; transition: scale .3s ease; }
.media-card:hover .thumb img { scale: 1.06; }
.thumb-fallback { display: grid; place-items: center; width: 100%; height: 100%; color: var(--text-faint); }
.rank { position: absolute; top: 5px; left: 5px; min-width: 20px; padding: 1px 6px; border-radius: 6px; background: rgba(0, 0, 0, .68); color: #fff; font-size: 10px; text-align: center; font-variant-numeric: tabular-nums; }
.media-card.active .rank { background: var(--brand); }
.play-hint { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; background: rgba(0, 0, 0, .28); opacity: 0; transition: opacity .2s; }
.media-card:hover .play-hint, .media-card:focus-visible .play-hint { opacity: 1; }
.card-title { font-size: 11px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.empty-state { display: grid; place-content: center; justify-items: center; gap: 10px; padding: 40px 16px; color: var(--text-faint); text-align: center; }
.empty-state p { margin: 0; font-size: 13px; }
.load-more { width: 100%; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text-dim); border-radius: 9px; padding: 9px; font-size: 13px; transition: border-color .15s, color .15s; }
.load-more:hover:not(:disabled) { border-color: var(--brand); color: var(--brand); }
.modal-mask { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; padding: 20px; background: var(--overlay-bg); backdrop-filter: blur(4px); }
.modal { width: min(560px, 100%); background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 22px; box-shadow: var(--shadow); }
.modal-head { display: flex; align-items: center; justify-content: space-between; }
.modal-head h2 { margin: 0; font-size: 18px; }
.modal-tip { color: var(--text-dim); font-size: 12.5px; line-height: 1.7; }
.modal textarea { width: 100%; resize: vertical; border: 1px solid var(--border); border-radius: 9px; padding: 11px; background: var(--bg-soft); color: var(--text); font-family: ui-monospace, monospace; font-size: 12px; }
.modal-actions { display: flex; gap: 10px; margin-top: 14px; }
.primary-btn { border: 0; border-radius: 9px; background: var(--brand); color: #fff; padding: 10px 18px; font-size: 13px; font-weight: 600; transition: filter .15s, scale .12s; }
.primary-btn:hover:not(:disabled) { filter: brightness(1.12); }
.primary-btn:active { scale: .97; }
.ghost-btn { border: 1px solid var(--border); background: transparent; color: var(--text-dim); border-radius: 9px; padding: 10px 16px; font-size: 13px; }
.spin { animation: tt-spin 1s linear infinite; }
@keyframes tt-spin { to { transform: rotate(360deg); } }
:where(button, a, input, select, textarea):focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .spin { animation: none; }
  .media-card, .thumb img, .play-hint, button { transition: none; }
}
@media (max-width: 900px) { .workspace { grid-template-columns: 1fr; } .toolbar-actions { margin-left: 0; width: 100%; } .search { flex: 1; } }
</style>
