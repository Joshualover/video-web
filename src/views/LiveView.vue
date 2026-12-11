<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import videojs from 'video.js'
import {
  AlertTriangle,
  ExternalLink,
  Grid2X2,
  LayoutGrid,
  Loader2,
  Play,
  Radio,
  RefreshCw,
  Search,
  Square,
  X
} from 'lucide-vue-next'
import { liveApi, LIVE_PLATFORMS, mediaType, viewerText } from '../lib/live'
import { apiAuthHeaders } from '../lib/fetch'

const platform = ref('all')
const keyword = ref('')
const customUrl = ref('')
const rooms = ref([])
const warnings = ref([])
const loading = ref(false)
const error = ref('')
const searchMode = ref(false)
const layout = ref('1x1')
const selected = ref([])

const players = new Map()
const playerRefs = new Map()

const slots = computed(() => (layout.value === '2x2' ? 4 : 1))
const visibleRooms = computed(() =>
  rooms.value.filter((room) => !searchMode.value || platform.value === 'all' || isPlatformMatch(room))
)
const selectedRooms = computed(() =>
  Array.from({ length: slots.value }, (_, index) => selected.value[index] || null)
)

function isPlatformMatch(room) {
  return platform.value === 'all' || room.platform === platform.value
}

function platformLabel(value) {
  return LIVE_PLATFORMS.find((item) => item.id === value)?.label || value || '未知'
}

async function loadRooms() {
  loading.value = true
  error.value = ''
  try {
    const data = searchMode.value
      ? await liveApi.search(keyword.value, platform.value)
      : await liveApi.rooms({ platform: platform.value })
    rooms.value = data.rooms || []
    warnings.value = data.warnings || []
    selected.value = rooms.value.slice(0, slots.value).map((room) => room.id)
  } catch (err) {
    rooms.value = []
    error.value = err.message || '加载直播间失败'
  } finally {
    loading.value = false
  }
}

async function doSearch() {
  const wd = keyword.value.trim()
  if (!wd) {
    searchMode.value = false
    loadRooms()
    return
  }
  searchMode.value = true
  await loadRooms()
}

function setPlatform(value) {
  platform.value = value
  if (value === 'custom') {
    rooms.value = []
    warnings.value = []
    return
  }
  searchMode.value = false
  keyword.value = ''
  loadRooms()
}

function setLayout(value) {
  layout.value = value
  if (value === '1x1') selected.value = selected.value.slice(0, 1)
}

function toggleRoom(room) {
  const active = selected.value.includes(room.id)
  if (active) {
    selected.value = selected.value.filter((id) => id !== room.id)
    disposePlayer(room.id)
    return
  }
  const next = [...selected.value, room.id]
  selected.value = next.slice(-slots.value)
  for (const id of selected.value) {
    if (!selected.value.includes(id)) disposePlayer(id)
  }
}

function disposePlayer(id) {
  const player = players.get(id)
  if (player && !player.isDisposed()) player.dispose()
  players.delete(id)
  playerRefs.delete(id)
}

function disposeAll() {
  for (const id of [...players.keys()]) disposePlayer(id)
}

async function mountPlayer(room, element) {
  if (!room || !element || players.has(room.id)) return
  let info
  try {
    if (room.platform === 'custom') {
      info = { streamUrl: room.streamUrl }
    } else {
      info = await liveApi.stream(room.platform, room.id)
    }
  } catch (err) {
    error.value = `${room.title || room.id}：${err.message || '取流失败'}`
    return
  }
  if (!element.isConnected) return
  const player = videojs(element, {
    autoplay: true,
    controls: true,
    fluid: false,
    fill: true,
    liveui: true,
    html5: {
      vhs: { overrideNative: !(videojs.browser && videojs.browser.IS_SAFARI) }
    }
  })
  players.set(room.id, player)
  playerRefs.set(room.id, element)
  player.src({ src: info.streamUrl, type: mediaType(info.streamUrl) })
  player.play().catch(() => {})
}

function bindPlayer(room, element) {
  if (element) mountPlayer(room, element)
  else disposePlayer(room.id)
}

async function addCustom() {
  const url = customUrl.value.trim()
  if (!/^https?:\/\//i.test(url)) {
    error.value = '请输入 http/https 开头的直播源地址'
    return
  }
  error.value = ''
  try {
    const info = await liveApi.customStream(url)
    const source = info.streamUrl || url
    const token = apiAuthHeaders().Authorization?.replace(/^Bearer\s+/i, '')
    const proxiedSource = `/api/live/media?url=${encodeURIComponent(source)}${token ? `&token=${encodeURIComponent(token)}` : ''}`
    const id = `custom:${Date.now()}`
    rooms.value = [
      { id, platform: 'custom', title: url, author: '自填源', cover: '', streamUrl: proxiedSource, viewerCount: 0, pageUrl: '' },
      ...rooms.value
    ]
    platform.value = 'custom'
    selected.value = [id]
    customUrl.value = ''
  } catch (err) {
    error.value = err.message || '自填直播源不被允许'
  }
}

onMounted(loadRooms)
onBeforeUnmount(disposeAll)
</script>

<template>
  <section class="live-page">
    <header class="toolbar panel">
      <div class="brand">
        <span class="brand-mark"><Radio :size="20" /></span>
        <div class="brand-copy">
          <h1>聚合直播</h1>
          <p>只读模式 · 流地址实时解析，请勿长期缓存</p>
        </div>
      </div>
      <div class="toolbar-actions">
        <nav class="chip-row" aria-label="直播平台">
          <button
            v-for="item in LIVE_PLATFORMS"
            :key="item.id"
            type="button"
            class="chip"
            :class="{ active: platform === item.id }"
            @click="setPlatform(item.id)"
          >{{ item.label }}</button>
        </nav>
        <form class="search" @submit.prevent="doSearch">
          <Search :size="15" />
          <input v-model="keyword" type="search" placeholder="搜索直播间 / 主播" maxlength="50" />
          <button type="submit" :disabled="loading">搜索</button>
        </form>
        <button type="button" class="icon-btn" title="刷新" :disabled="loading" @click="loadRooms"><RefreshCw :size="16" /></button>
        <div class="layout-switch" aria-label="播放布局">
          <button type="button" class="icon-btn" :class="{ active: layout === '1x1' }" title="单窗" @click="setLayout('1x1')"><Square :size="16" /></button>
          <button type="button" class="icon-btn" :class="{ active: layout === '2x2' }" title="四宫格" @click="setLayout('2x2')"><Grid2X2 :size="16" /></button>
        </div>
      </div>
    </header>

    <div v-if="platform === 'custom'" class="custom-row panel">
      <Radio :size="17" />
      <input v-model="customUrl" type="url" placeholder="粘贴自己的 m3u8 / flv 直播源（域名需服务端白名单）" />
      <button type="button" class="primary-btn" @click="addCustom">加入播放</button>
      <span class="tip">可用 LIVE_CUSTOM_HOSTS 登记自填源域名</span>
    </div>

    <div v-if="error" class="alert" role="alert"><AlertTriangle :size="17" /><span>{{ error }}</span></div>
    <div v-if="warnings.length" class="warnings">
      <p v-for="warning in warnings" :key="warning"><AlertTriangle :size="14" /> {{ warning }}</p>
    </div>

    <section class="players" :class="`layout-${layout}`">
      <div v-for="(room, index) in selectedRooms" :key="index" class="player-card panel">
        <div class="player-head">
          <span class="platform-tag" :class="room?.platform || 'empty'">{{ room ? platformLabel(room.platform) : `窗口 ${index + 1}` }}</span>
          <span class="player-title">{{ room?.title || '点击右侧直播卡片加入播放' }}</span>
          <button v-if="room" type="button" class="icon-btn small" title="关闭窗口" @click="toggleRoom(room)"><X :size="14" /></button>
        </div>
        <div class="player-slot">
          <video v-if="room" :ref="(el) => bindPlayer(room, el)" class="video-js" playsinline></video>
          <div v-else class="player-empty"><LayoutGrid :size="30" /><span>等待选择直播间</span></div>
        </div>
      </div>
    </section>

    <section class="room-section">
      <div class="panel-head">
        <h2>{{ searchMode ? '搜索结果' : '正在直播' }}</h2>
        <span v-if="loading" class="panel-count"><Loader2 class="spin" :size="14" /> 加载中…</span>
        <span v-else class="panel-count">{{ visibleRooms.length }} 个房间</span>
      </div>

      <div v-if="loading && !visibleRooms.length" class="room-grid">
        <div v-for="n in 8" :key="n" class="room-card panel skeleton-card">
          <span class="room-cover skeleton-block" />
          <span class="room-body"><span class="skeleton-line" /><span class="skeleton-line short" /></span>
        </div>
      </div>
      <div v-else-if="!visibleRooms.length && !error" class="empty-state panel">
        <Radio :size="28" />
        <p>暂无直播间，换个平台或关键词试试</p>
      </div>
      <div v-else class="room-grid">
        <article
          v-for="room in visibleRooms"
          :key="room.id"
          class="room-card panel"
          :class="{ active: selected.includes(room.id) }"
          @click="toggleRoom(room)"
        >
          <div class="room-cover">
            <img v-if="room.cover" :src="room.cover" :alt="room.title" loading="lazy" />
            <div v-else class="cover-fallback"><Radio :size="26" /></div>
            <div class="room-badges">
              <span class="platform-tag" :class="room.platform">{{ platformLabel(room.platform) }}</span>
              <span class="viewer">{{ viewerText(room.viewerCount) }}</span>
            </div>
            <span class="play-hint"><Play :size="18" fill="currentColor" /></span>
          </div>
          <div class="room-body">
            <div class="room-title">{{ room.title || '未命名直播间' }}</div>
            <div class="room-meta">
              <span>{{ room.author || '主播未知' }}</span>
              <a v-if="room.pageUrl" class="room-link" :href="room.pageUrl" target="_blank" rel="noreferrer" @click.stop>
                原页面 <ExternalLink :size="12" />
              </a>
            </div>
          </div>
        </article>
      </div>
    </section>
  </section>
</template>

<style scoped>
.live-page { --brand: #2dd4bf; --brand-soft: rgba(45, 212, 191, .14); max-width: 1360px; margin: 0 auto; padding: clamp(16px, 3vw, 30px); display: grid; gap: 18px; }
.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; }
.toolbar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; padding: 16px 18px; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand-mark { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 13px; color: #062b27; background: linear-gradient(145deg, #5eead4, var(--brand)); box-shadow: 0 6px 18px rgba(45, 212, 191, .26); }
.brand-copy h1 { margin: 0; font-size: clamp(19px, 1.4vw + 15px, 25px); letter-spacing: -.5px; }
.brand-copy p { margin: 2px 0 0; color: var(--text-faint); font-size: 12px; }
.toolbar-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-left: auto; }
.chip-row { display: flex; gap: 3px; padding: 3px; border: 1px solid var(--border); background: var(--bg-soft); border-radius: 10px; }
.chip { border: 0; background: transparent; color: var(--text-dim); border-radius: 7px; padding: 7px 13px; font-size: 13px; transition: background .15s, color .15s, scale .12s; }
.chip:hover { color: var(--text); }
.chip:active { scale: .96; }
.chip.active { color: #062b27; background: var(--brand); font-weight: 600; }
.search { display: flex; align-items: center; gap: 8px; min-width: 200px; padding: 7px 8px 7px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel-2); color: var(--text-faint); transition: border-color .15s; }
.search:focus-within { border-color: var(--brand); }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text); }
.search button { border: 0; border-radius: 7px; background: var(--brand); color: #062b27; padding: 6px 13px; font-size: 13px; font-weight: 600; transition: filter .15s, scale .12s; }
.search button:hover:not(:disabled) { filter: brightness(1.08); }
.search button:active { scale: .94; }
.icon-btn { display: inline-grid; place-items: center; width: 38px; height: 38px; border: 1px solid var(--border); background: var(--panel-2); color: var(--text-dim); border-radius: 10px; transition: color .15s, border-color .15s, scale .12s; }
.icon-btn:hover:not(:disabled) { color: var(--brand); border-color: var(--brand); }
.icon-btn:active { scale: .94; }
.icon-btn.active { color: #062b27; background: var(--brand); border-color: var(--brand); }
.icon-btn.small { width: 28px; height: 28px; border-radius: 8px; }
.layout-switch { display: flex; gap: 5px; }
.custom-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 14px 16px; color: var(--text-dim); }
.custom-row input { flex: 1; min-width: 220px; padding: 9px 12px; border: 1px solid var(--border-strong); border-radius: 9px; background: var(--panel-2); color: var(--text); }
.custom-row .tip { color: var(--text-faint); font-size: 11px; }
.primary-btn { border: 0; border-radius: 9px; background: var(--brand); color: #062b27; padding: 9px 16px; font-size: 13px; font-weight: 600; white-space: nowrap; transition: filter .15s, scale .12s; }
.primary-btn:hover:not(:disabled) { filter: brightness(1.08); }
.primary-btn:active { scale: .97; }
.alert { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent); background: color-mix(in srgb, var(--danger) 10%, transparent); border-radius: 10px; color: var(--danger); font-size: 13px; }
.warnings { display: grid; gap: 6px; }
.warnings p { display: flex; align-items: center; gap: 7px; margin: 0; color: var(--warning); font-size: 12px; }
.players { display: grid; gap: 14px; }
.layout-1x1 { grid-template-columns: 1fr; }
.layout-2x2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.player-card { padding: 12px; min-width: 0; }
.player-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.player-title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.player-slot { position: relative; height: clamp(220px, 34vh, 420px); border-radius: 10px; background: #000; overflow: hidden; }
.player-slot :deep(.video-js) { position: absolute; inset: 0; width: 100%; height: 100%; }
.player-slot :deep(.video-js .vjs-tech) { width: 100%; height: 100%; object-fit: contain; }
.layout-2x2 .player-slot { height: clamp(180px, 26vh, 300px); }
.player-empty { display: grid; place-content: center; justify-items: center; gap: 10px; height: 100%; color: var(--text-faint); font-size: 13px; }
.room-section { display: grid; gap: 14px; }
.panel-head { display: flex; align-items: center; gap: 10px; }
.panel-head h2 { margin: 0; font-size: 16px; }
.panel-count { display: inline-flex; align-items: center; gap: 5px; color: var(--text-faint); font-size: 12px; font-variant-numeric: tabular-nums; }
.room-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 14px; }
.room-card { overflow: hidden; cursor: pointer; transition: transform .18s, border-color .18s, box-shadow .18s; }
.room-card:hover { transform: translateY(-4px); border-color: var(--brand); box-shadow: 0 12px 28px rgba(0, 0, 0, .28); }
.room-card:active { transform: translateY(-2px) scale(.99); }
.room-card.active { border-color: var(--brand); box-shadow: 0 0 0 2px var(--brand-soft); }
.room-cover { position: relative; display: block; aspect-ratio: 16 / 9; background: var(--panel-3); overflow: hidden; }
.room-cover img { width: 100%; height: 100%; object-fit: cover; transition: scale .35s ease; }
.room-card:hover .room-cover img { scale: 1.06; }
.cover-fallback { display: grid; place-items: center; width: 100%; height: 100%; color: var(--text-faint); }
.platform-tag { padding: 3px 8px; border-radius: 6px; background: rgba(0, 0, 0, .62); color: #fff; font-size: 11px; }
.platform-tag.bilibili { background: var(--brand); color: #062b27; }
.room-badges { position: absolute; top: 8px; left: 8px; right: 8px; display: flex; justify-content: space-between; gap: 6px; }
.viewer { padding: 3px 8px; border-radius: 6px; background: rgba(0, 0, 0, .68); color: #fff; font-size: 11px; font-variant-numeric: tabular-nums; }
.play-hint { position: absolute; inset: 0; display: grid; place-items: center; color: #fff; opacity: 0; transition: opacity .2s; }
.room-card:hover .play-hint, .room-card:focus-visible .play-hint { opacity: 1; }
.room-body { padding: 11px 13px 13px; display: grid; gap: 7px; }
.room-title { font-size: 13px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 38px; }
.room-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--text-dim); font-size: 12px; }
.room-link { display: inline-flex; align-items: center; gap: 4px; color: var(--brand); }
.empty-state { display: grid; place-content: center; justify-items: center; gap: 10px; padding: 48px 16px; color: var(--text-faint); text-align: center; }
.empty-state p { margin: 0; font-size: 13px; }
.skeleton-block, .skeleton-line { display: block; border-radius: 8px; background: linear-gradient(100deg, var(--panel-2) 30%, var(--panel-3) 50%, var(--panel-2) 70%) 0 0 / 250% 100%; animation: shimmer 1.6s linear infinite; }
.skeleton-card .room-cover { background: none; }
.skeleton-line { height: 12px; width: 90%; }
.skeleton-line.short { width: 55%; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes shimmer { to { background-position: -250% 0; } }
:where(button, a, input, select, textarea, .room-card):focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .spin, .skeleton-block, .skeleton-line { animation: none; }
  .room-card, .room-cover img, button { transition: none; }
}
@media (max-width: 767px) {
  .layout-2x2 { grid-template-columns: 1fr; }
  .toolbar-actions { margin-left: 0; width: 100%; }
  .search { flex: 1; }
}
</style>
