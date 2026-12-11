<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Cookie,
  ExternalLink,
  Heart,
  Loader2,
  MessageCircle,
  Play,
  RefreshCw,
  Search,
  X
} from 'lucide-vue-next'
import { douyinApi, formatCount, formatSeconds } from '../lib/douyin'
import { useUiStore } from '../stores/ui'

const uiStore = useUiStore()
const status = ref({ configured: false, channels: [], tabs: [] })
const channel = ref('recommend')
const tab = ref('')
const keyword = ref('')
const mode = ref('feed')
const items = ref([])
const cursor = ref('')
const searchId = ref('')
const hasMore = ref(true)
const loading = ref(false)
const error = ref('')
const selected = ref(0)
const quality = ref('')
const cookieOpen = ref(false)
const cookieText = ref('')
const savingCookie = ref(false)
const videoRef = ref(null)
const failedImages = reactive(new Set())

const current = computed(() => items.value[selected.value] || null)
const activeSources = computed(() => (current.value?.qualities || []).filter((item) => item.url))
const src = computed(() => {
  const picked = activeSources.value.find((item) => item.label === quality.value)
  return picked?.url || current.value?.playUrl || ''
})
const isAlbum = computed(() => Boolean(current.value?.images?.length))

async function load(reset = true) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const page =
      mode.value === 'search'
        ? await douyinApi.search(keyword.value.trim(), reset ? 0 : cursor.value, searchId.value)
        : await douyinApi.feed(channel.value, reset ? '' : cursor.value, tab.value)
    const list = Array.isArray(page.items) ? page.items : []
    items.value = reset ? list : [...items.value, ...list.filter((item) => !items.value.some((old) => old.id === item.id))]
    cursor.value = page.nextCursor || ''
    searchId.value = page.searchId || ''
    hasMore.value = Boolean(page.hasMore)
    if (reset) selected.value = 0
  } catch (err) {
    error.value = err?.message || '加载失败'
    uiStore.toast(error.value, 'error')
  } finally {
    loading.value = false
  }
}

function switchChannel(id) {
  if (mode.value === 'feed' && channel.value === id) return
  mode.value = 'feed'
  channel.value = id
  items.value = []
  cursor.value = ''
  hasMore.value = true
  load(true)
}

function doSearch() {
  const wd = keyword.value.trim()
  if (!wd) return
  mode.value = 'search'
  items.value = []
  cursor.value = ''
  hasMore.value = true
  load(true)
}

function chooseTab(value) {
  tab.value = value
  items.value = []
  load(true)
}

function select(index) {
  if (index < 0 || index >= items.value.length) return
  selected.value = index
  quality.value = ''
  if (videoRef.value) videoRef.value.currentTime = 0
}

function next() {
  if (selected.value + 1 < items.value.length) select(selected.value + 1)
  else if (hasMore.value) load(false)
}

function prev() {
  if (selected.value > 0) select(selected.value - 1)
}

function loadMore() {
  load(false)
}

async function refreshStatus() {
  try {
    status.value = await douyinApi.status()
  } catch (err) {
    error.value = err?.message || '读取抖音状态失败'
  }
}

async function saveCookie() {
  savingCookie.value = true
  try {
    await douyinApi.saveCookie(cookieText.value.trim())
    await refreshStatus()
    cookieOpen.value = false
    uiStore.toast('Cookie 已保存到服务端 data/douyin.json', 'success')
    load(true)
  } catch (err) {
    uiStore.toast(err?.message || '保存 Cookie 失败', 'error')
  } finally {
    savingCookie.value = false
  }
}

async function clearStoredCookie() {
  try {
    await douyinApi.clearCookie()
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
  if (event.key === 'ArrowRight') next()
  else if (event.key === 'ArrowLeft') prev()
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
watch(cookieOpen, (open) => {
  if (open) cookieText.value = ''
})
</script>

<template>
  <section class="dy-page">
    <header class="dy-head">
      <div class="dy-title">
        <h1>抖音</h1>
        <span class="dy-badge">{{ status.configured ? '已配置 Cookie' : '游客模式' }}</span>
      </div>
      <nav class="dy-tabs" aria-label="抖音频道">
        <button
          v-for="item in status.channels.length ? status.channels : [{ id: 'recommend', title: '推荐' }, { id: 'picks', title: '精选' }]"
          :key="item.id"
          type="button"
          class="dy-tab"
          :class="{ active: mode === 'feed' && channel === item.id }"
          @click="switchChannel(item.id)"
        >
          {{ item.title }}
        </button>
      </nav>
      <form class="dy-search" @submit.prevent="doSearch">
        <Search :size="15" />
        <input v-model="keyword" type="search" placeholder="搜抖音视频" aria-label="搜索抖音视频" />
        <button type="submit" :disabled="loading">搜索</button>
      </form>
      <button class="dy-icon-btn" type="button" title="设置 Cookie" @click="cookieOpen = true">
        <Cookie :size="16" />
      </button>
    </header>

    <div v-if="mode === 'feed' && channel === 'picks'" class="dy-subtabs">
      <button
        v-for="item in status.tabs"
        :key="item.value"
        type="button"
        class="dy-chip"
        :class="{ active: tab === item.value }"
        @click="chooseTab(item.value)"
      >
        {{ item.label }}
      </button>
    </div>

    <div v-if="error" class="dy-error">
      <AlertTriangle :size="16" />
      <span>{{ error }}</span>
      <button type="button" @click="load(true)"><RefreshCw :size="14" /> 重试</button>
    </div>

    <div v-if="mode === 'search'" class="dy-search-hint">
      「{{ keyword }}」的搜索结果 · {{ items.length }} 条
    </div>

    <div class="dy-layout">
      <div class="dy-stage">
        <template v-if="current">
          <video
            v-if="!isAlbum && src"
            :key="current.id + '|' + src"
            ref="videoRef"
            class="dy-video"
            :src="src"
            controls
            playsinline
            preload="metadata"
            @ended="next"
            @error="uiStore.toast('视频加载失败，可试试其它画质', 'error')"
          />
          <div v-else-if="isAlbum" class="dy-album">
            <img
              :src="current.images[0].url"
              :alt="current.desc || '抖音图文'"
              @error="failedImages.add(current.id)"
            />
            <span class="dy-album-count">图文 · {{ current.images.length }} 张</span>
          </div>
          <div v-else class="dy-empty-video"><Play :size="28" /><span>这条视频没有可用的播放地址</span></div>

          <div class="dy-stage-actions">
            <button type="button" :disabled="selected === 0" @click="prev"><ChevronLeft :size="16" /> 上一条</button>
            <button type="button" @click="next">下一条 <ChevronRight :size="16" /></button>
          </div>
        </template>
        <div v-else-if="loading" class="dy-empty-video"><Loader2 :size="26" class="spin" /><span>正在加载抖音…</span></div>
        <div v-else class="dy-empty-video"><Play :size="28" /><span>暂无视频，试试「推荐」或搜索关键词</span></div>
      </div>

      <aside v-if="current" class="dy-side">
        <div class="dy-author">
          <img v-if="current.avatar && !failedImages.has(current.id + '-avatar')" :src="current.avatar" alt="" @error="failedImages.add(current.id + '-avatar')" />
          <strong>{{ current.author || '抖音用户' }}</strong>
        </div>
        <p class="dy-desc">{{ current.desc }}</p>
        <div class="dy-stats">
          <span><Heart :size="14" /> {{ formatCount(current.likes) }}</span>
          <span><MessageCircle :size="14" /> {{ formatCount(current.comments) }}</span>
          <span v-if="current.duration">{{ formatSeconds(current.duration) }}</span>
          <a :href="current.pageUrl" target="_blank" rel="noopener noreferrer" title="在抖音打开"><ExternalLink :size="14" /></a>
        </div>
        <label v-if="activeSources.length" class="dy-quality">
          画质
          <select v-model="quality">
            <option value="">智能</option>
            <option v-for="item in activeSources" :key="item.label" :value="item.label">{{ item.label }}</option>
          </select>
        </label>
        <div class="dy-list-title">本批视频（{{ items.length }}）</div>
        <div class="dy-list">
          <button
            v-for="(item, index) in items"
            :key="item.id"
            type="button"
            class="dy-list-item"
            :class="{ active: index === selected }"
            @click="select(index)"
          >
            <img v-if="item.cover && !failedImages.has(item.id)" :src="item.cover" alt="" @error="failedImages.add(item.id)" />
            <span class="dy-list-text">{{ item.desc || item.author || '抖音视频' }}</span>
            <span class="dy-list-index">{{ index + 1 }}</span>
          </button>
        </div>
        <button v-if="hasMore" class="dy-more-btn" type="button" :disabled="loading" @click="loadMore">
          {{ loading ? '加载中…' : '加载更多' }}
        </button>
      </aside>
    </div>

    <div v-if="cookieOpen" class="dy-modal-mask" @click.self="cookieOpen = false">
      <div class="dy-modal" role="dialog" aria-label="设置抖音 Cookie">
        <div class="dy-modal-head">
          <h2>抖音 Cookie</h2>
          <button type="button" class="dy-icon-btn" @click="cookieOpen = false"><X :size="16" /></button>
        </div>
        <p class="dy-modal-tip">
          搜索与关注流需要登录态。在浏览器登录抖音后，从开发者工具里复制整条 Cookie 粘贴到下面；
          服务端以 0600 权限保存在 <code>data/douyin.json</code>，不会下发到页面。遇到「要求验证」时，先在浏览器过一次验证再更新 Cookie。
        </p>
        <textarea v-model="cookieText" rows="7" spellcheck="false" placeholder="msToken=...; ttwid=...; sessionid=..." />
        <div class="dy-modal-actions">
          <button type="button" class="dy-more-btn" :disabled="savingCookie || !cookieText.trim()" @click="saveCookie">
            {{ savingCookie ? '保存中…' : '保存 Cookie' }}
          </button>
          <button v-if="status.configured" type="button" class="dy-ghost-btn" @click="clearStoredCookie">清除已保存的 Cookie</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.dy-page { max-width: 1180px; margin: 0 auto; padding: 20px 18px 40px; }
.dy-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.dy-title { display: flex; align-items: baseline; gap: 10px; }
.dy-title h1 { margin: 0; font-size: 22px; }
.dy-badge { font-size: 11px; color: var(--text-dim); border: 1px solid var(--border); border-radius: 999px; padding: 2px 8px; }
.dy-tabs { display: flex; gap: 4px; }
.dy-tab, .dy-chip {
  border: 1px solid transparent; background: transparent; color: var(--text-dim);
  border-radius: 6px; padding: 6px 14px; font-size: 14px;
}
.dy-tab:hover, .dy-chip:hover { background: var(--panel-2); color: var(--text); }
.dy-tab.active, .dy-chip.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
.dy-search {
  display: flex; align-items: center; gap: 6px; margin-left: auto; min-width: 240px;
  background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 4px 6px 4px 10px;
}
.dy-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--text); }
.dy-search button { border: 0; border-radius: 5px; background: var(--accent); color: #fff; padding: 5px 12px; }
.dy-icon-btn { border: 1px solid var(--border); background: var(--panel); color: var(--text-dim); border-radius: 7px; padding: 7px; display: inline-flex; }
.dy-icon-btn:hover { color: var(--text); }
.dy-subtabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 14px 0 2px; }
.dy-chip { border-color: var(--border); padding: 4px 10px; font-size: 12px; }
.dy-error {
  display: flex; align-items: center; gap: 8px; margin-top: 14px; padding: 10px 12px;
  border: 1px solid rgba(248, 113, 113, 0.4); background: rgba(248, 113, 113, 0.08); border-radius: 8px; color: var(--danger);
}
.dy-error span { flex: 1; }
.dy-error button { display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: inherit; }
.dy-search-hint { margin: 16px 0 2px; color: var(--text-dim); font-size: 13px; }
.dy-layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 18px; margin-top: 16px; }
.dy-stage {
  display: flex; flex-direction: column; align-items: center; gap: 10px;
  background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 16px; min-height: 420px;
}
.dy-video { max-height: 68vh; max-width: 100%; background: #000; border-radius: 6px; }
.dy-album { position: relative; max-height: 68vh; }
.dy-album img { max-height: 68vh; max-width: 100%; border-radius: 6px; }
.dy-album-count { position: absolute; left: 10px; bottom: 10px; background: rgba(0,0,0,.65); color: #fff; font-size: 12px; padding: 3px 8px; border-radius: 10px; }
.dy-empty-video { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; color: var(--text-faint); min-height: 380px; }
.dy-stage-actions { display: flex; gap: 10px; }
.dy-stage-actions button, .dy-more-btn, .dy-ghost-btn {
  border: 1px solid var(--border); background: var(--panel-2); color: var(--text);
  border-radius: 7px; padding: 7px 14px; font-size: 13px;
}
.dy-stage-actions button:hover:not(:disabled), .dy-more-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.dy-side { background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.dy-author { display: flex; align-items: center; gap: 8px; }
.dy-author img { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; background: var(--panel-3); }
.dy-desc { margin: 0; font-size: 13px; line-height: 1.6; white-space: pre-wrap; }
.dy-stats { display: flex; align-items: center; gap: 12px; color: var(--text-dim); font-size: 12px; }
.dy-stats span, .dy-stats a { display: inline-flex; align-items: center; gap: 4px; }
.dy-quality { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-dim); }
.dy-quality select { flex: 1; background: var(--panel-2); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 4px 6px; }
.dy-list-title { font-size: 12px; color: var(--text-faint); border-top: 1px solid var(--border); padding-top: 10px; }
.dy-list { display: flex; flex-direction: column; gap: 4px; max-height: 360px; overflow: auto; }
.dy-list-item { display: flex; align-items: center; gap: 8px; text-align: left; border: 1px solid transparent; background: transparent; color: var(--text-dim); border-radius: 6px; padding: 5px; font-size: 12px; }
.dy-list-item:hover { background: var(--panel-2); }
.dy-list-item.active { border-color: var(--accent); color: var(--text); background: var(--accent-soft); }
.dy-list-item img { width: 34px; height: 44px; object-fit: cover; border-radius: 4px; background: var(--panel-3); }
.dy-list-text { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dy-list-index { font-size: 11px; color: var(--text-faint); }
.dy-modal-mask { position: fixed; inset: 0; z-index: 60; background: var(--overlay-bg); display: flex; align-items: center; justify-content: center; padding: 20px; }
.dy-modal { width: min(560px, 100%); background: var(--panel); border: 1px solid var(--border); border-radius: 10px; padding: 20px; box-shadow: var(--shadow); }
.dy-modal-head { display: flex; justify-content: space-between; align-items: center; }
.dy-modal-head h2 { margin: 0; font-size: 17px; }
.dy-modal-tip { color: var(--text-dim); font-size: 12px; line-height: 1.7; }
.dy-modal textarea { width: 100%; resize: vertical; background: var(--bg-soft); color: var(--text); border: 1px solid var(--border); border-radius: 6px; padding: 10px; font-family: ui-monospace, monospace; font-size: 12px; }
.dy-modal-actions { display: flex; gap: 10px; margin-top: 12px; }
.dy-ghost-btn { background: transparent; color: var(--text-dim); }
.spin { animation: dy-spin 1s linear infinite; }
@keyframes dy-spin { to { transform: rotate(360deg); } }
@media (max-width: 900px) {
  .dy-layout { grid-template-columns: 1fr; }
  .dy-search { margin-left: 0; width: 100%; }
}
</style>
