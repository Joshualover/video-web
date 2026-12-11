<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Cookie,
  ExternalLink,
  Eye,
  Heart,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Tv2,
  X
} from 'lucide-vue-next'
import { biliApi, formatCount, formatSeconds } from '../lib/bili'
import { useUiStore } from '../stores/ui'

const uiStore = useUiStore()
const status = ref({ configured: false, source: '' })
const kind = ref('recommend')
const keyword = ref('')
const mode = ref('feed')
const items = ref([])
const page = ref(1)
const hasMore = ref(true)
const loading = ref(false)
const error = ref('')
const selected = ref(0)
const detail = ref(null)
const currentPage = ref(1)
const playing = ref(null)
const quality = ref('')
const cookieOpen = ref(false)
const cookieText = ref('')
const savingCookie = ref(false)
const failedImages = reactive(new Set())

const current = computed(() => items.value[selected.value] || null)
const qualities = computed(() => playing.value?.qualities || [])
const playUrl = computed(() => {
  const found = qualities.value.find((item) => Number(item.qn) === Number(playing.value?.quality))
  return found?.url || playing.value?.playUrl || ''
})

async function load(reset = true) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const target = reset ? 1 : page.value + 1
    const data = mode.value === 'search'
      ? await biliApi.search(keyword.value.trim(), target)
      : await biliApi.feed(kind.value, target)
    const list = Array.isArray(data.items) ? data.items : []
    items.value = reset ? list : [...items.value, ...list.filter((item) => !items.value.some((old) => old.bvid === item.bvid))]
    page.value = target
    hasMore.value = Boolean(data.hasMore)
    if (reset) {
      selected.value = 0
      await openVideo(list[0])
    }
  } catch (err) {
    error.value = err?.message || '加载失败'
    uiStore.toast(error.value, 'error')
  } finally {
    loading.value = false
  }
}

async function openVideo(video) {
  if (!video?.bvid) return
  error.value = ''
  try {
    const data = await biliApi.detail(video.bvid)
    detail.value = data
    currentPage.value = 1
    await choosePage(data.pages?.[0]?.cid || data.cid)
  } catch (err) {
    error.value = err?.message || '加载视频详情失败'
    detail.value = null
    playing.value = null
  }
}

async function choosePage(cid) {
  if (!cid) return
  try {
    const data = await biliApi.play(detail.value?.bvid || current.value?.bvid, cid, quality.value || undefined)
    playing.value = { ...data, cid }
    quality.value = String(data.quality || '')
  } catch (err) {
    error.value = err?.message || '获取播放地址失败'
    playing.value = null
  }
}

function switchKind(next) {
  if (mode.value === 'feed' && kind.value === next) return
  mode.value = 'feed'
  kind.value = next
  resetList()
}

function doSearch() {
  const wd = keyword.value.trim()
  if (!wd) return
  mode.value = 'search'
  resetList()
}

function resetList() {
  items.value = []
  detail.value = null
  playing.value = null
  page.value = 1
  hasMore.value = true
  load(true)
}

function select(index) {
  if (index < 0 || index >= items.value.length) return
  selected.value = index
  openVideo(items.value[index])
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
    status.value = await biliApi.status()
  } catch (err) {
    error.value = err?.message || '读取 B站状态失败'
  }
}

async function saveCookie() {
  savingCookie.value = true
  try {
    await biliApi.saveCookie(cookieText.value.trim())
    await refreshStatus()
    cookieOpen.value = false
    uiStore.toast('Cookie 已保存到服务端 data/bilibili.json', 'success')
    resetList()
  } catch (err) {
    uiStore.toast(err?.message || '保存 Cookie 失败', 'error')
  } finally {
    savingCookie.value = false
  }
}

async function clearStoredCookie() {
  try {
    await biliApi.clearCookie()
    cookieText.value = ''
    await refreshStatus()
    uiStore.toast('已清除服务端 Cookie', 'success')
    resetList()
  } catch (err) {
    uiStore.toast(err?.message || '清除 Cookie 失败', 'error')
  }
}

watch(quality, (next) => {
  if (next && playing.value) choosePage(playing.value.cid)
})

onMounted(() => {
  refreshStatus()
  load(true)
})
</script>

<template>
  <section class="bili-page">
    <header class="toolbar">
      <div class="brand">
        <span class="brand-mark"><Tv2 :size="21" /></span>
        <div class="brand-copy">
          <h1>哔哩哔哩</h1>
          <p>推荐 · 热门 · 搜索 — 只读模式</p>
        </div>
        <span class="status-pill" :class="{ on: status.configured }">
          <span class="dot" />{{ status.configured ? 'Cookie 已配置' : '游客模式' }}
        </span>
      </div>
      <div class="toolbar-actions">
        <nav class="chip-row" aria-label="B站视频列表">
          <button
            v-for="item in [{ id: 'recommend', title: '推荐' }, { id: 'popular', title: '热门' }]"
            :key="item.id"
            type="button"
            class="chip"
            :class="{ active: mode === 'feed' && kind === item.id }"
            @click="switchKind(item.id)"
          >{{ item.title }}</button>
        </nav>
        <form class="search" @submit.prevent="doSearch">
          <Search :size="16" />
          <input v-model="keyword" type="search" placeholder="搜索 B站视频" aria-label="搜索B站视频" />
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
        <div class="stage-frame" :aria-busy="loading && !playUrl">
          <video
            v-if="playUrl"
            :key="playUrl"
            class="stage-video"
            :src="playUrl"
            controls
            playsinline
            preload="metadata"
            @error="uiStore.toast('视频加载失败，可试试其它画质', 'error')"
          />
          <div v-else class="stage-placeholder">
            <Loader2 v-if="loading" :size="30" class="spin" />
            <Play v-else :size="30" />
            <span>{{ loading ? '正在加载 B站…' : '从右侧选择视频开始播放' }}</span>
          </div>
        </div>
        <div class="stage-body">
          <h2 class="stage-title">{{ detail?.title || current?.title || '还没有选择视频' }}</h2>
          <div class="stage-meta">
            <span v-if="detail?.author" class="author">{{ detail.author }}</span>
            <span v-if="detail?.views != null"><Eye :size="14" /> {{ formatCount(detail.views) }}</span>
            <span v-if="detail?.likes != null"><Heart :size="14" /> {{ formatCount(detail.likes) }}</span>
            <span v-if="detail?.duration"><Clock3 :size="14" /> {{ formatSeconds(detail.duration) }}</span>
            <a v-if="detail?.pageUrl" :href="detail.pageUrl" target="_blank" rel="noopener noreferrer"><ExternalLink :size="14" /> 原站</a>
          </div>
          <p v-if="detail?.desc" class="stage-desc">{{ detail.desc }}</p>
          <label v-if="qualities.length" class="quality-field">
            <span>画质</span>
            <select v-model="quality">
              <option v-for="item in qualities" :key="item.qn" :value="String(item.qn)">{{ item.label }}</option>
            </select>
          </label>
        </div>
        <div class="stage-actions">
          <button type="button" :disabled="selected === 0" @click="prev"><ChevronLeft :size="16" /> 上一条</button>
          <span class="stage-count">{{ items.length ? selected + 1 : 0 }} / {{ items.length }}</span>
          <button type="button" @click="next">下一条 <ChevronRight :size="16" /></button>
        </div>
      </article>

      <aside class="side-col">
        <div v-if="detail?.pages?.length" class="panel pages-panel">
          <div class="panel-head"><h3>分 P</h3><span class="panel-count">{{ detail.pages.length }}</span></div>
          <div class="page-grid">
            <button
              v-for="(p, index) in detail.pages"
              :key="p.cid"
              type="button"
              class="page-chip"
              :class="{ active: currentPage === p.cid }"
              @click="currentPage = p.cid; choosePage(p.cid)"
            >
              <strong>P{{ p.index || index + 1 }}</strong>
              <span class="page-name">{{ p.part }}</span>
              <small>{{ formatSeconds(p.duration) }}</small>
            </button>
          </div>
        </div>

        <div class="panel list-panel" :aria-busy="loading && !items.length">
          <div class="panel-head"><h3>视频列表</h3><span class="panel-count">{{ items.length }}</span></div>
          <div v-if="loading && !items.length" class="card-grid">
            <div v-for="n in 6" :key="n" class="media-card skeleton-card">
              <span class="thumb skeleton-block" />
              <span class="card-title skeleton-line" />
            </div>
          </div>
          <div v-else-if="!items.length" class="empty-state">
            <Tv2 :size="26" />
            <p>没有视频，换个频道或关键词试试</p>
          </div>
          <div v-else class="card-grid">
            <button
              v-for="(item, index) in items"
              :key="item.bvid"
              type="button"
              class="media-card"
              :class="{ active: index === selected }"
              @click="select(index)"
            >
              <span class="thumb">
                <img v-if="item.cover && !failedImages.has(item.bvid)" :src="item.cover" alt="" loading="lazy" @error="failedImages.add(item.bvid)" />
                <span v-else class="thumb-fallback"><Tv2 :size="20" /></span>
                <span class="rank">{{ index + 1 }}</span>
                <span class="play-hint"><Play :size="16" /></span>
              </span>
              <span class="card-title">{{ item.title }}</span>
            </button>
          </div>
          <button v-if="hasMore" class="load-more" type="button" :disabled="loading" @click="load(false)">
            <Loader2 v-if="loading" :size="15" class="spin" />
            {{ loading ? '加载中…' : '加载更多' }}
          </button>
        </div>
      </aside>
    </div>

    <div v-if="cookieOpen" class="modal-mask" @click.self="cookieOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="设置 B站 Cookie">
        <div class="modal-head"><h2>B站 Cookie</h2><button type="button" class="icon-btn" @click="cookieOpen = false"><X :size="17" /></button></div>
        <p class="modal-tip">游客模式可直接看推荐、热门和大部分视频。高清画质或受限内容可粘贴浏览器登录后的整条 Cookie；服务端以 0600 权限保存在 <code>data/bilibili.json</code>，不会下发到页面。</p>
        <textarea v-model="cookieText" rows="7" spellcheck="false" placeholder="SESSDATA=...; bili_jct=...; DedeUserID=..." />
        <div class="modal-actions">
          <button type="button" class="primary-btn" :disabled="savingCookie || !cookieText.trim()" @click="saveCookie">{{ savingCookie ? '保存中…' : '保存 Cookie' }}</button>
          <button v-if="status.configured" type="button" class="ghost-btn" @click="clearStoredCookie">清除已保存的 Cookie</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.bili-page { --brand: #fb7299; --brand-soft: rgba(251, 114, 153, .14); max-width: 1360px; margin: 0 auto; padding: clamp(16px, 3vw, 30px); display: grid; gap: 18px; }
.toolbar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand-mark { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 13px; color: #fff; background: linear-gradient(145deg, var(--brand), #ff9a5a); box-shadow: 0 6px 18px rgba(251, 114, 153, .28); }
.brand-copy h1 { margin: 0; font-size: clamp(19px, 1.4vw + 15px, 25px); letter-spacing: -.5px; }
.brand-copy p { margin: 2px 0 0; color: var(--text-faint); font-size: 12px; }
.status-pill { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border: 1px solid var(--border); border-radius: 999px; font-size: 11px; color: var(--text-dim); }
.status-pill .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-faint); }
.status-pill.on { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 45%, transparent); }
.status-pill.on .dot { background: var(--ok); }
.toolbar-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-left: auto; }
.chip-row { display: flex; gap: 4px; padding: 3px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
.chip { border: 0; background: transparent; color: var(--text-dim); border-radius: 7px; padding: 7px 15px; font-size: 13px; transition: background .15s, color .15s, scale .12s; }
.chip:hover { color: var(--text); background: var(--panel-2); }
.chip:active { scale: .96; }
.chip.active { color: var(--brand); background: var(--brand-soft); font-weight: 600; }
.search { display: flex; align-items: center; gap: 8px; min-width: 240px; background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 5px 6px 5px 12px; color: var(--text-faint); transition: border-color .15s; }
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
.workspace { display: grid; grid-template-columns: minmax(0, 1fr) clamp(320px, 27vw, 400px); gap: 18px; align-items: start; }
.stage-panel { display: grid; gap: 14px; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 14px; min-width: 0; }
.stage-frame { position: relative; display: grid; place-items: center; min-height: min(56dvh, 480px); background: #000; border-radius: 10px; overflow: hidden; }
.stage-video { width: 100%; max-height: 68dvh; aspect-ratio: 16 / 9; object-fit: contain; }
.stage-placeholder { display: grid; place-content: center; justify-items: center; gap: 12px; min-height: min(56dvh, 480px); color: var(--text-faint); font-size: 13px; }
.stage-body { display: grid; gap: 8px; }
.stage-title { margin: 0; font-size: clamp(17px, 1vw + 13px, 21px); line-height: 1.4; }
.stage-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; color: var(--text-dim); font-size: 12px; }
.stage-meta span, .stage-meta a { display: inline-flex; align-items: center; gap: 5px; }
.stage-meta .author { color: var(--brand); font-weight: 600; }
.stage-desc { margin: 0; color: var(--text-dim); font-size: 12.5px; line-height: 1.65; white-space: pre-wrap; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.quality-field { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--text-dim); }
.quality-field select { flex: 1; max-width: 220px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text); border-radius: 8px; padding: 6px 8px; }
.stage-actions { display: flex; align-items: center; gap: 12px; }
.stage-actions button { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text); border-radius: 9px; padding: 8px 14px; font-size: 13px; transition: border-color .15s, color .15s, scale .12s; }
.stage-actions button:hover:not(:disabled) { border-color: var(--brand); color: var(--brand); }
.stage-actions button:active { scale: .96; }
.stage-count { color: var(--text-faint); font-size: 12px; font-variant-numeric: tabular-nums; }
.side-col { display: grid; gap: 14px; min-width: 0; }
.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 14px; min-width: 0; }
.panel-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.panel-head h3 { margin: 0; font-size: 14px; }
.panel-count { color: var(--text-faint); font-size: 11px; font-variant-numeric: tabular-nums; }
.page-grid { display: grid; gap: 6px; max-height: 200px; overflow: auto; }
.page-chip { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; border: 1px solid var(--border); background: var(--panel-2); color: var(--text-dim); border-radius: 8px; padding: 7px 9px; font-size: 12px; transition: border-color .15s, background .15s, color .15s; }
.page-chip strong { color: var(--brand); font-variant-numeric: tabular-nums; }
.page-chip .page-name { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.page-chip small { color: var(--text-faint); }
.page-chip:hover { border-color: var(--brand); color: var(--text); }
.page-chip.active { border-color: var(--brand); background: var(--brand-soft); color: var(--text); }
.card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 10px; }
.media-card { position: relative; display: grid; gap: 7px; text-align: left; border: 1px solid transparent; background: transparent; color: var(--text-dim); border-radius: 10px; padding: 5px; min-width: 0; transition: background .15s, border-color .15s, transform .15s; }
.media-card:hover { background: var(--panel-2); transform: translateY(-3px); }
.media-card:active { transform: translateY(-1px) scale(.98); }
.media-card.active { border-color: var(--brand); background: var(--brand-soft); color: var(--text); }
.thumb { position: relative; display: block; aspect-ratio: 16 / 10; border-radius: 8px; overflow: hidden; background: var(--panel-3); }
.thumb img { width: 100%; height: 100%; object-fit: cover; transition: scale .3s ease; }
.media-card:hover .thumb img { scale: 1.06; }
.thumb-fallback { display: grid; place-items: center; width: 100%; height: 100%; color: var(--text-faint); }
.rank { position: absolute; top: 5px; left: 5px; min-width: 20px; padding: 1px 6px; border-radius: 6px; background: rgba(0, 0, 0, .68); color: #fff; font-size: 10px; text-align: center; font-variant-numeric: tabular-nums; }
.media-card.active .rank { background: var(--brand); }
.play-hint { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; background: rgba(0, 0, 0, .28); opacity: 0; transition: opacity .2s; }
.media-card:hover .play-hint, .media-card:focus-visible .play-hint { opacity: 1; }
.card-title { font-size: 12px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.empty-state { display: grid; place-content: center; justify-items: center; gap: 10px; padding: 40px 16px; color: var(--text-faint); text-align: center; }
.empty-state p { margin: 0; font-size: 13px; }
.load-more { width: 100%; margin-top: 10px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text-dim); border-radius: 9px; padding: 9px; font-size: 13px; transition: border-color .15s, color .15s; }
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
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.skeleton-block, .skeleton-line { display: block; border-radius: 7px; background: linear-gradient(100deg, var(--panel-2) 30%, var(--panel-3) 50%, var(--panel-2) 70%) 0 0 / 250% 100%; animation: shimmer 1.6s linear infinite; }
.skeleton-card .thumb { background: none; }
.skeleton-line { height: 12px; width: 85%; }
@keyframes shimmer { to { background-position: -250% 0; } }
:where(button, a, input, select, textarea):focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .spin, .skeleton-block, .skeleton-line { animation: none; }
  .media-card, .thumb img, .chip, button { transition: none; }
}
@media (max-width: 980px) { .workspace { grid-template-columns: 1fr; } .toolbar-actions { margin-left: 0; width: 100%; } .search { flex: 1; } }
</style>
