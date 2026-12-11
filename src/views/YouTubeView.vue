<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AlertTriangle,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Youtube
} from 'lucide-vue-next'
import { formatDuration, formatViews, youtubeApi, youtubeImage } from '../lib/youtube'
import { useUiStore } from '../stores/ui'

const route = useRoute()
const router = useRouter()
const uiStore = useUiStore()

const keyword = ref(String(route.query.wd || ''))
const status = ref(null)
const items = ref([])
const current = ref(null)
const streams = ref([])
const quality = ref('')
const playUrl = ref('')
const loading = ref(false)
const playing = ref(false)
const error = ref('')
const failedImages = reactive(new Set())
const imageToken = import.meta.env?.VITE_PROXY_TOKEN || ''

const selectedStream = computed(() => streams.value.find((item) => item.label === quality.value) || streams.value[0] || null)
const cover = computed(() => youtubeImage(current.value?.cover || '', imageToken))

function persistKeyword() {
  router.replace({ path: '/youtube', query: keyword.value.trim() ? { wd: keyword.value.trim() } : {} })
}

async function loadStatus() {
  try {
    status.value = await youtubeApi.status()
  } catch (err) {
    error.value = err?.message || '读取 YouTube 状态失败'
  }
}

async function search() {
  const wd = keyword.value.trim()
  if (!wd || loading.value) return
  loading.value = true
  error.value = ''
  current.value = null
  streams.value = []
  playUrl.value = ''
  persistKeyword()
  try {
    const data = await youtubeApi.search(wd)
    items.value = data.items || []
    if (!items.value.length) error.value = `没有搜到「${wd}」，换个关键词试试`
  } catch (err) {
    error.value = err?.message || '搜索 YouTube 失败，请稍后重试'
    uiStore.toast(error.value, 'error')
  } finally {
    loading.value = false
  }
}

async function open(item) {
  if (playing.value) return
  playing.value = true
  error.value = ''
  playUrl.value = ''
  streams.value = []
  quality.value = ''
  current.value = item
  try {
    const data = await youtubeApi.video(item.id)
    current.value = data.video
    streams.value = data.video?.streams || []
    if (!streams.value.length) throw new Error('这个视频没有可直接播放的 MP4（仅 DASH 分轨），Web 端暂不支持合并')
    await chooseQuality('')
  } catch (err) {
    error.value = err?.message || '读取视频失败'
    uiStore.toast(error.value, 'error')
  } finally {
    playing.value = false
  }
}

async function chooseQuality(value) {
  if (!current.value) return
  playing.value = true
  error.value = ''
  quality.value = value
  try {
    const data = await youtubeApi.play(current.value.id, value)
    playUrl.value = data.url
    quality.value = data.quality || value
  } catch (err) {
    error.value = err?.message || '解析播放地址失败'
    uiStore.toast(error.value, 'error')
  } finally {
    playing.value = false
  }
}

onMounted(() => {
  loadStatus()
  if (keyword.value.trim()) search()
})
</script>

<template>
  <section class="yt-page">
    <header class="hero">
      <div class="hero-top">
        <div class="brand">
          <span class="brand-mark"><Youtube :size="22" /></span>
          <div class="brand-copy">
            <h1>YouTube</h1>
            <p>只读模式 · 搜索与 progressive MP4 播放</p>
          </div>
          <span class="status-pill" :class="{ on: status?.ready }">
            <span class="dot" />{{ status?.ready ? `yt-dlp ${status.binary || '就绪'}` : 'yt-dlp 不可用' }}
          </span>
        </div>
      </div>
      <form class="hero-search" @submit.prevent="search">
        <Search :size="19" />
        <input v-model="keyword" type="search" placeholder="搜索视频，或直接粘贴视频链接 / ID" aria-label="搜索 YouTube 视频" />
        <button type="submit" :disabled="loading || !keyword.trim()">
          <Loader2 v-if="loading" :size="17" class="spin" />
          <Search v-else :size="17" />
          <span>{{ loading ? '搜索中…' : '搜索' }}</span>
        </button>
      </form>
      <p class="hero-note">
        单次搜索最长约 {{ status?.searchTimeoutMs ? Math.round(status.searchTimeoutMs / 1000) : 30 }} 秒{{ status?.cookiesFromBrowser ? ' · 已启用浏览器 Cookie' : '' }}
      </p>
    </header>

    <div v-if="error" class="alert" role="alert">
      <AlertTriangle :size="17" />
      <span>{{ error }}</span>
      <button v-if="keyword.trim()" type="button" @click="search"><RefreshCw :size="14" /> 重试</button>
    </div>

    <div class="workspace">
      <article class="stage-panel">
        <div class="stage-frame" :aria-busy="playing && !playUrl">
          <template v-if="current">
            <video
              v-if="playUrl"
              :key="`${current.id}|${playUrl}`"
              class="stage-video"
              :src="playUrl"
              :poster="cover"
              controls
              playsinline
              preload="metadata"
              @error="uiStore.toast('视频加载失败，可换一个画质重试', 'error')"
            />
            <div v-else class="stage-placeholder">
              <Loader2 v-if="playing" :size="30" class="spin" />
              <Play v-else :size="30" />
              <span>{{ playing ? '正在解析播放地址…' : '点右侧结果开始播放' }}</span>
            </div>
          </template>
          <div v-else class="stage-placeholder">
            <Play :size="30" />
            <span>搜索视频后点结果卡片播放</span>
          </div>
        </div>
        <div v-if="current" class="stage-body">
          <h2 class="stage-title">{{ current.title || '未命名视频' }}</h2>
          <div class="stage-meta">
            <span class="author">{{ current.author || '未知频道' }}</span>
            <span>{{ formatViews(current.views) }}</span>
            <span v-if="current.published">{{ current.published }}</span>
            <a :href="current.pageUrl" target="_blank" rel="noopener noreferrer"><ExternalLink :size="14" /> 在 YouTube 打开</a>
          </div>
        </div>
      </article>

      <aside class="side-col">
        <label v-if="streams.length" class="quality-field">
          <span class="quality-label"><SlidersHorizontal :size="15" /> 画质 / 格式</span>
          <select :value="selectedStream?.label || ''" :disabled="playing" @change="chooseQuality($event.target.value)">
            <option v-for="item in streams" :key="item.id || item.label" :value="item.label">
              {{ item.label }} · {{ item.format }} · {{ item.codec }}
            </option>
          </select>
        </label>
        <div class="panel-head">
          <h3>{{ keyword.trim() ? `「${keyword.trim()}」的结果` : '搜索结果' }}</h3>
          <span class="panel-count">{{ items.length }}</span>
        </div>
        <div v-if="loading" class="card-grid">
          <div v-for="n in 6" :key="n" class="media-card skeleton-card">
            <span class="thumb skeleton-block" />
            <span class="card-title skeleton-line" />
            <span class="card-sub skeleton-line" />
          </div>
        </div>
        <div v-else-if="!items.length" class="empty-state">
          <Youtube :size="28" />
          <p>输入关键词开始搜索</p>
        </div>
        <div v-else class="card-grid">
          <button
            v-for="item in items"
            :key="item.id"
            type="button"
            class="media-card"
            :class="{ active: current?.id === item.id }"
            @click="open(item)"
          >
            <span class="thumb">
              <img
                v-if="item.cover && !failedImages.has(item.id)"
                :src="youtubeImage(item.cover, imageToken)"
                alt=""
                loading="lazy"
                @error="failedImages.add(item.id)"
              />
              <span v-else class="thumb-fallback"><Youtube :size="22" /></span>
              <span class="duration">{{ formatDuration(item.duration) }}</span>
              <span class="play-hint"><Play :size="16" /></span>
            </span>
            <span class="card-title">{{ item.title }}</span>
            <span class="card-sub">{{ item.author || '未知频道' }} · {{ formatViews(item.views) }}</span>
          </button>
        </div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.yt-page { --brand: #ff4e4e; --brand-soft: rgba(255, 78, 78, .14); max-width: 1360px; margin: 0 auto; padding: clamp(16px, 3vw, 30px); display: grid; gap: 18px; }
.hero { display: grid; gap: 14px; padding: clamp(18px, 2.4vw, 26px); border-radius: 16px; border: 1px solid color-mix(in srgb, var(--brand) 22%, var(--border)); background: radial-gradient(120% 140% at 0% 0%, var(--brand-soft), transparent 55%), var(--panel); }
.hero-top { display: flex; align-items: center; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand-mark { display: grid; place-items: center; width: 46px; height: 46px; border-radius: 13px; color: #fff; background: linear-gradient(145deg, #ff4e4e, #ff8a3d); box-shadow: 0 6px 18px rgba(255, 78, 78, .28); }
.brand-copy h1 { margin: 0; font-size: clamp(19px, 1.4vw + 15px, 25px); letter-spacing: -.5px; }
.brand-copy p { margin: 2px 0 0; color: var(--text-faint); font-size: 12px; }
.status-pill { display: inline-flex; align-items: center; gap: 6px; margin-left: 12px; padding: 4px 11px; border: 1px solid var(--border); border-radius: 999px; font-size: 11px; color: var(--text-dim); }
.status-pill .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--text-faint); }
.status-pill.on { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 45%, transparent); }
.status-pill.on .dot { background: var(--ok); }
.hero-search { display: flex; align-items: center; gap: 10px; padding: 6px 6px 6px 16px; border: 1px solid var(--border-strong); border-radius: 12px; background: var(--bg-soft); color: var(--text-faint); transition: border-color .15s, box-shadow .15s; }
.hero-search:focus-within { border-color: var(--brand); box-shadow: 0 0 0 3px var(--brand-soft); }
.hero-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text); font-size: 14px; }
.hero-search button { display: inline-flex; align-items: center; gap: 7px; border: 0; border-radius: 9px; background: var(--brand); color: #fff; padding: 10px 18px; font-size: 14px; font-weight: 600; transition: filter .15s, scale .12s; }
.hero-search button:hover:not(:disabled) { filter: brightness(1.12); }
.hero-search button:active { scale: .96; }
.hero-note { margin: 0; color: var(--text-faint); font-size: 12px; }
.alert { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent); background: color-mix(in srgb, var(--danger) 10%, transparent); border-radius: 10px; color: var(--danger); font-size: 13px; }
.alert span { flex: 1; }
.alert button { display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent; color: inherit; font-size: 13px; }
.workspace { display: grid; grid-template-columns: minmax(0, 1fr) clamp(320px, 28vw, 420px); gap: 18px; align-items: start; }
.stage-panel { display: grid; gap: 14px; background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 14px; min-width: 0; }
.stage-frame { position: relative; display: grid; place-items: center; min-height: min(52dvh, 440px); background: #000; border-radius: 10px; overflow: hidden; }
.stage-video { width: 100%; max-height: 68dvh; aspect-ratio: 16 / 9; object-fit: contain; }
.stage-placeholder { display: grid; place-content: center; justify-items: center; gap: 12px; min-height: min(52dvh, 440px); color: var(--text-faint); font-size: 13px; }
.stage-body { display: grid; gap: 8px; }
.stage-title { margin: 0; font-size: clamp(17px, 1vw + 13px, 21px); line-height: 1.4; }
.stage-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; color: var(--text-dim); font-size: 12px; }
.stage-meta span, .stage-meta a { display: inline-flex; align-items: center; gap: 5px; }
.stage-meta .author { color: var(--brand); font-weight: 600; }
.side-col { display: grid; gap: 12px; align-content: start; min-width: 0; }
.quality-field { display: grid; gap: 8px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--panel); }
.quality-label { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--text-dim); }
.quality-field select { width: 100%; border: 1px solid var(--border); background: var(--panel-2); color: var(--text); border-radius: 8px; padding: 8px 10px; font-size: 12px; }
.panel-head { display: flex; align-items: center; gap: 8px; margin: 2px 0 0; }
.panel-head h3 { margin: 0; font-size: 14px; }
.panel-count { color: var(--text-faint); font-size: 11px; font-variant-numeric: tabular-nums; }
.card-grid { display: grid; gap: 10px; }
.media-card { position: relative; display: grid; grid-template-columns: 148px minmax(0, 1fr); grid-template-rows: auto auto; column-gap: 11px; align-items: start; text-align: left; border: 1px solid transparent; background: transparent; color: var(--text-dim); border-radius: 11px; padding: 6px; transition: background .15s, border-color .15s, transform .15s; }
.media-card:hover { background: var(--panel-2); transform: translateX(3px); }
.media-card:active { transform: scale(.99); }
.media-card.active { border-color: var(--brand); background: var(--brand-soft); color: var(--text); }
.thumb { position: relative; grid-row: 1 / 3; display: block; aspect-ratio: 16 / 9; border-radius: 8px; overflow: hidden; background: var(--panel-3); }
.thumb img { width: 100%; height: 100%; object-fit: cover; transition: scale .3s ease; }
.media-card:hover .thumb img { scale: 1.06; }
.thumb-fallback { display: grid; place-items: center; width: 100%; height: 100%; color: var(--text-faint); }
.duration { position: absolute; right: 5px; bottom: 5px; padding: 1px 6px; border-radius: 5px; background: rgba(0, 0, 0, .74); color: #fff; font-size: 10px; font-variant-numeric: tabular-nums; }
.play-hint { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; background: rgba(0, 0, 0, .28); opacity: 0; transition: opacity .2s; }
.media-card:hover .play-hint, .media-card:focus-visible .play-hint { opacity: 1; }
.card-title { align-self: end; font-size: 12.5px; line-height: 1.45; color: var(--text); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.card-sub { align-self: start; font-size: 11px; color: var(--text-faint); }
.empty-state { display: grid; place-content: center; justify-items: center; gap: 10px; padding: 48px 16px; color: var(--text-faint); text-align: center; }
.empty-state p { margin: 0; font-size: 13px; }
.skeleton-block, .skeleton-line { display: block; border-radius: 7px; background: linear-gradient(100deg, var(--panel) 30%, var(--panel-3) 50%, var(--panel) 70%) 0 0 / 250% 100%; animation: shimmer 1.6s linear infinite; }
.skeleton-card .thumb { background: none; }
.skeleton-line { height: 11px; width: 80%; }
.skeleton-card .card-sub { height: 10px; width: 55%; background: var(--panel-2); border-radius: 6px; }
@keyframes shimmer { to { background-position: -250% 0; } }
.spin { animation: yt-spin 1s linear infinite; }
@keyframes yt-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .media-card, .thumb img, .play-hint, .hero-search button { transition: none; }
  .spin { animation: none; }
}
@media (max-width: 900px) {
  .workspace { grid-template-columns: 1fr; }
  .status-pill { margin-left: 0; }
}
@media (max-width: 440px) {
  .media-card { grid-template-columns: 116px minmax(0, 1fr); }
}
</style>
