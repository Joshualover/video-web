<script setup>
import { onMounted, reactive, ref } from 'vue'
import {
  AlertTriangle,
  Clapperboard,
  Cookie,
  ExternalLink,
  Film,
  Loader2,
  RefreshCw,
  Search,
  Settings2,
  X
} from 'lucide-vue-next'
import { hongguoApi } from '../lib/hongguo'
import { useUiStore } from '../stores/ui'

const uiStore = useUiStore()
const status = ref({ configured: false, deviceId: '', signature: '' })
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
const playing = ref(false)
const playUrl = ref('')
const activeEpisode = ref(null)
const videoError = ref('')
const deviceOpen = ref(false)
const deviceId = ref('')
const installId = ref('')
const savingDevice = ref(false)
const registering = ref(false)
const failedImages = reactive(new Set())

async function autoRegister() {
  registering.value = true
  try {
    const result = await hongguoApi.register()
    await refreshStatus()
    uiStore.toast(result?.hasTicket ? '匿名设备注册成功' : '设备已注册（无票据，可能受限）', 'success')
    load(true)
  } catch (err) { uiStore.toast(err?.message || '自动注册失败', 'error') }
  finally { registering.value = false }
}

async function refreshStatus() {
  try { status.value = await hongguoApi.status() }
  catch (err) { error.value = err?.message || '读取红果状态失败' }
}

async function load(reset = true) {
  if (loading.value) return
  loading.value = true
  error.value = ''
  try {
    const page = mode.value === 'search'
      ? await hongguoApi.search(keyword.value.trim(), reset ? '' : cursor.value)
      : await hongguoApi.feed(reset ? '' : cursor.value)
    const list = Array.isArray(page.items) ? page.items : []
    items.value = reset ? list : [...items.value, ...list.filter((i) => !items.value.some((o) => o.id === i.id))]
    cursor.value = page.nextCursor || ''
    hasMore.value = Boolean(page.hasMore)
  } catch (err) {
    if (status.value.configured) {
      error.value = err?.message || '加载失败'
      uiStore.toast(error.value, 'error')
    }
  } finally { loading.value = false }
}

function doSearch() {
  if (!keyword.value.trim()) return
  mode.value = 'search'; load(true)
}
function showFeed() { if (mode.value !== 'feed') { mode.value = 'feed'; load(true) } }

async function openDetail(item) {
  if (!item?.id) return
  detailOpen.value = true; loadingDetail.value = true; detail.value = null
  try {
    const data = await hongguoApi.detail(item.id)
    detail.value = { ...data.item, episodes: data.episodes || [] }
  } catch (err) { uiStore.toast(err?.message || '读取剧集详情失败', 'error') }
  finally { loadingDetail.value = false }
}

async function playEpisode(ep) {
  if (!detail.value?.id || !ep?.id) return
  playing.value = true; playUrl.value = ''; videoError.value = ''; activeEpisode.value = ep.id
  try {
    // bytevc 是加密 HEVC，浏览器无法直接播；走服务端解密+转码 H.264 端点。
    const token = import.meta.env?.VITE_PROXY_TOKEN || ''
    const q = new URLSearchParams({ series: detail.value.id, episode: ep.id })
    if (token) q.set('token', token)
    playUrl.value = `/api/hongguo/transcode?${q.toString()}`
  } catch (err) { uiStore.toast(err?.message || '取流失败', 'error') }
  finally { playing.value = false }
}

async function saveDevice() {
  savingDevice.value = true
  try {
    await hongguoApi.saveDevice(deviceId.value.trim(), installId.value.trim())
    await refreshStatus()
    deviceOpen.value = false
    uiStore.toast('设备身份已保存（0600）', 'success')
    load(true)
  } catch (err) { uiStore.toast(err?.message || '保存失败', 'error') }
  finally { savingDevice.value = false }
}

async function clearDevice() {
  try {
    await hongguoApi.clearDevice()
    await refreshStatus()
    items.value = []
    uiStore.toast('已清除设备身份', 'success')
  } catch (err) { uiStore.toast(err?.message || '清除失败', 'error') }
}

onMounted(() => refreshStatus().then(() => {
  if (status.value.configured) load(true)
  else autoRegister()
}))
</script>

<template>
  <section class="hg-page">
    <header class="toolbar">
      <div class="brand">
        <span class="brand-mark"><Clapperboard :size="20" /></span>
        <div class="brand-copy">
          <h1>红果短剧</h1>
          <p>竖屏短剧 · 发现 / 搜索 — 只读模式</p>
        </div>
        <span class="status-pill" :class="{ on: status.configured }">
          <span class="dot" />{{ status.configured ? `设备 ${status.deviceId}` : '未配置设备' }}
        </span>
      </div>
      <div class="toolbar-actions">
        <button type="button" class="chip" :class="{ active: mode === 'feed' }" @click="showFeed">发现</button>
        <form class="search" @submit.prevent="doSearch">
          <Search :size="16" />
          <input v-model="keyword" type="search" placeholder="搜索短剧 / 剧名" aria-label="搜索红果短剧" />
          <button type="submit" :disabled="loading"><Search :size="15" /></button>
        </form>
        <button class="icon-btn" type="button" title="设备身份设置" @click="deviceOpen = true"><Settings2 :size="17" /></button>
      </div>
    </header>

    <div class="notice">
      <AlertTriangle :size="16" />
      <span>签名（含 playback 的 Argus 551 / Ladon / medusa v5）与匿名设备注册协议均已按 openhongguo SDK 移植并对齐，进入页面自动注册设备。</span>
    </div>

    <div v-if="error" class="alert" role="alert">
      <AlertTriangle :size="17" />
      <span>{{ error }}</span>
      <button type="button" @click="load(true)"><RefreshCw :size="14" /> 重试</button>
    </div>

    <div v-if="!status.configured" class="empty-state panel onboarding">
      <Loader2 v-if="registering" :size="30" class="spin" />
      <Cookie v-else :size="30" />
      <h2>{{ registering ? '正在注册匿名设备…' : '设备身份未就绪' }}</h2>
      <p>签名与注册协议已按 openhongguo SDK 完整移植：进入页面会自动注册一台匿名设备（device_register），成功后即可浏览。若自动注册失败，可重试或手动填写 device_id / install_id。</p>
      <div class="onboarding-actions">
        <button type="button" class="primary-btn" :disabled="registering" @click="autoRegister">{{ registering ? '注册中…' : '重新注册设备' }}</button>
        <button type="button" class="ghost-btn" @click="deviceOpen = true">手动填写</button>
      </div>
    </div>

    <div v-else class="feed-wrap">
      <div class="panel-head">
        <h2>{{ mode === 'search' ? `「${keyword}」的结果` : '发现' }}</h2>
        <span v-if="loading" class="panel-count"><Loader2 class="spin" :size="14" /> 加载中…</span>
        <span v-else class="panel-count">{{ items.length }} 部短剧</span>
        <button type="button" class="refresh-btn" :disabled="loading" @click="load(true)"><RefreshCw :size="14" /> 刷新</button>
      </div>
      <div v-if="loading && !items.length" class="waterfall">
        <div v-for="n in 10" :key="n" class="series-card panel skeleton-card">
          <span class="series-cover skeleton-block" />
          <span class="series-body"><span class="skeleton-line" /><span class="skeleton-line short" /></span>
        </div>
      </div>
      <div v-else-if="!items.length" class="empty-state panel"><Film :size="28" /><p>没有短剧，换个关键词试试</p></div>
      <div v-else class="waterfall">
        <article v-for="item in items" :key="item.id" class="series-card panel" @click="openDetail(item)">
          <div class="series-cover">
            <img v-if="item.cover && !failedImages.has(item.id)" :src="item.cover" :alt="item.title" loading="lazy" @error="failedImages.add(item.id)" />
            <div v-else class="cover-fallback"><Clapperboard :size="26" /></div>
            <span v-if="item.episodes" class="ep-badge">{{ item.episodes }} 集</span>
            <span v-if="item.score" class="score-badge">{{ item.score }}</span>
          </div>
          <div class="series-body">
            <div class="series-title">{{ item.title || '未命名短剧' }}</div>
            <div class="series-meta">
              <span>{{ item.category || item.finished ? (item.category || '已完结') : '连载中' }}</span>
            </div>
          </div>
        </article>
      </div>
      <button v-if="hasMore" class="load-more" type="button" :disabled="loading" @click="load(false)">
        <Loader2 v-if="loading" :size="15" class="spin" />{{ loading ? '加载中…' : '加载更多' }}
      </button>
    </div>

    <div v-if="detailOpen" class="modal-mask" @click.self="detailOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="剧集详情">
        <div class="modal-head"><h2>剧集详情</h2><button type="button" class="icon-btn" @click="detailOpen = false"><X :size="17" /></button></div>
        <div v-if="loadingDetail" class="detail-loading"><Loader2 :size="26" class="spin" /><span>读取剧集…</span></div>
        <template v-else-if="detail">
          <div class="detail-cover"><img v-if="detail.cover" :src="detail.cover" alt="" /><div v-else class="cover-fallback"><Clapperboard :size="30" /></div></div>
          <h3 class="detail-title">{{ detail.title }}</h3>
          <p v-if="detail.desc" class="detail-desc">{{ detail.desc }}</p>
          <div v-if="playUrl" class="detail-player">
            <video :key="playUrl" :src="playUrl" controls playsinline preload="metadata" @waiting="uiStore.toast('首次播放需服务端解密并转码，请稍候（约 20-40 秒）', 'info')" @error="videoError = '转码播放失败，请稍后重试；也可直接在红果 App 观看'" />
            <div v-if="videoError" class="video-fallback">
              <AlertTriangle :size="18" />
              <span>{{ videoError }}</span>
              <a v-if="detail.pageUrl" class="fallback-link" :href="detail.pageUrl" target="_blank" rel="noopener noreferrer"><ExternalLink :size="14" /> 在红果 App / 网页打开</a>
            </div>
          </div>
          <div v-else-if="playing" class="detail-loading"><Loader2 :size="24" class="spin" /><span>取流中…</span></div>
          <div v-if="detail.episodes.length" class="episode-head">选集（{{ detail.episodes.length }}）</div>
          <div class="episode-grid">
            <button v-for="ep in detail.episodes" :key="ep.id" type="button" class="episode-chip" :class="{ active: activeEpisode === ep.id }" :disabled="playing" @click="playEpisode(ep)">
              {{ ep.index }} · {{ ep.title }}
            </button>
          </div>
          <p v-if="!playUrl" class="play-note"><AlertTriangle :size="14" /> 点选集播放：服务端会解密红果私有编码并转码为 H.264，首次需等待约 20-40 秒。</p>
          <a v-if="detail.pageUrl" class="detail-link" :href="detail.pageUrl" target="_blank" rel="noopener noreferrer"><ExternalLink :size="14" /> 在红果打开</a>
        </template>
        <div v-else class="detail-loading"><AlertTriangle :size="24" /><span>未获取到剧集内容</span></div>
      </div>
    </div>

    <div v-if="deviceOpen" class="modal-mask" @click.self="deviceOpen = false">
      <div class="modal" role="dialog" aria-modal="true" aria-label="设置设备身份">
        <div class="modal-head"><h2>设备身份</h2><button type="button" class="icon-btn" @click="deviceOpen = false"><X :size="17" /></button></div>
        <p class="modal-tip">通常无需手动填写（进入页面会自动注册）。如需覆盖，从红果 App 真机或抓包获取 <code>device_id</code> / <code>install_id</code>；以 0600 权限保存在 <code>data/hongguo-device.json</code>。</p>
        <label class="field">device_id<input v-model="deviceId" type="text" spellcheck="false" placeholder="如 7100000000000001" /></label>
        <label class="field">install_id（可选）<input v-model="installId" type="text" spellcheck="false" placeholder="如 7200000000000001" /></label>
        <div class="modal-actions">
          <button type="button" class="primary-btn" :disabled="savingDevice || !deviceId.trim()" @click="saveDevice">{{ savingDevice ? '保存中…' : '保存' }}</button>
          <button v-if="status.configured" type="button" class="ghost-btn" @click="clearDevice">清除</button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hg-page { --brand: #ff6a3d; --brand-soft: rgba(255,106,61,.14); max-width: 1360px; margin: 0 auto; padding: clamp(16px,3vw,30px); display: grid; gap: 16px; }
.toolbar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand-mark { display: grid; place-items: center; width: 44px; height: 44px; border-radius: 13px; color: #fff; background: linear-gradient(145deg,#ff9a5a,var(--brand)); box-shadow: 0 6px 18px rgba(255,106,61,.28); }
.brand-copy h1 { margin:0; font-size: clamp(19px,1.4vw + 15px,25px); letter-spacing:-.5px; }
.brand-copy p { margin:2px 0 0; color:var(--text-faint); font-size:12px; }
.status-pill { display:inline-flex; align-items:center; gap:6px; padding:4px 10px; border:1px solid var(--border); border-radius:999px; font-size:11px; color:var(--text-dim); }
.status-pill .dot { width:6px;height:6px;border-radius:50%;background:var(--text-faint); }
.status-pill.on { color:var(--ok); border-color:color-mix(in srgb,var(--ok) 45%,transparent); }
.status-pill.on .dot { background:var(--ok); }
.toolbar-actions { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-left:auto; }
.chip { border:1px solid var(--border); background:var(--panel); color:var(--text-dim); border-radius:9px; padding:8px 16px; font-size:13px; transition:color .15s,border-color .15s,background .15s,scale .12s; }
.chip:hover{color:var(--text)} .chip:active{scale:.96} .chip.active{color:#fff;border-color:var(--brand);background:var(--brand);font-weight:600}
.search { display:flex;align-items:center;gap:8px;min-width:220px;padding:5px 6px 5px 12px;border:1px solid var(--border);border-radius:10px;background:var(--panel);color:var(--text-faint);transition:border-color .15s; }
.search:focus-within{border-color:var(--brand)} .search input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--text)}
.search button{display:grid;place-items:center;border:0;border-radius:7px;background:var(--brand);color:#fff;padding:7px;transition:filter .15s,scale .12s}
.search button:hover:not(:disabled){filter:brightness(1.12)} .search button:active{scale:.93}
.icon-btn{display:inline-grid;place-items:center;width:40px;height:40px;border:1px solid var(--border);background:var(--panel);color:var(--text-dim);border-radius:10px;transition:color .15s,border-color .15s,scale .12s}
.icon-btn:hover{color:var(--brand);border-color:var(--brand)} .icon-btn:active{scale:.94}
.notice{display:flex;align-items:flex-start;gap:10px;padding:11px 14px;border:1px solid color-mix(in srgb,var(--warning) 40%,transparent);background:color-mix(in srgb,var(--warning) 9%,transparent);border-radius:10px;color:var(--warning);font-size:12.5px;line-height:1.6}
.alert{display:flex;align-items:center;gap:10px;padding:12px 14px;border:1px solid color-mix(in srgb,var(--danger) 40%,transparent);background:color-mix(in srgb,var(--danger) 10%,transparent);border-radius:10px;color:var(--danger);font-size:13px}
.alert span{flex:1} .alert button{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;color:inherit;font-size:13px}
.panel{background:var(--panel);border:1px solid var(--border);border-radius:14px}
.panel-head{display:flex;align-items:center;gap:10px} .panel-head h2{margin:0;font-size:16px}
.refresh-btn{display:inline-flex;align-items:center;gap:5px;margin-left:auto;border:1px solid var(--border);background:var(--panel-2);color:var(--text-dim);border-radius:8px;padding:5px 11px;font-size:12px;transition:color .15s,border-color .15s}
.refresh-btn:hover:not(:disabled){color:var(--brand);border-color:var(--brand)}
.panel-count{display:inline-flex;align-items:center;gap:5px;color:var(--text-faint);font-size:12px}
.onboarding{display:grid;place-content:center;justify-items:center;gap:12px;padding:64px 20px;text-align:center;color:var(--text-dim)}
.onboarding h2{margin:0;color:var(--text);font-size:18px} .onboarding p{margin:0;max-width:520px;font-size:13px;line-height:1.7}
.onboarding-actions{display:flex;gap:10px;flex-wrap:wrap;justify-content:center}
.primary-btn{border:0;border-radius:9px;background:var(--brand);color:#fff;padding:10px 20px;font-size:13px;font-weight:600;transition:filter .15s,scale .12s}
.primary-btn:hover:not(:disabled){filter:brightness(1.12)} .primary-btn:active{scale:.97}
.feed-wrap{display:grid;gap:14px}
.waterfall{columns:5;column-gap:12px}
@media(max-width:1200px){.waterfall{columns:4}} @media(max-width:900px){.waterfall{columns:3}} @media(max-width:600px){.waterfall{columns:2}}
.series-card{display:inline-block;width:100%;margin:0 0 12px;overflow:hidden;cursor:pointer;transition:transform .18s,border-color .18s,box-shadow .18s;break-inside:avoid}
.series-card:hover{transform:translateY(-3px);border-color:var(--brand);box-shadow:0 12px 28px rgba(0,0,0,.26)} .series-card:active{transform:translateY(-1px) scale(.99)}
.series-cover{position:relative;display:block;width:100%;aspect-ratio:3/4;background:var(--panel-3);overflow:hidden}
.series-cover img{width:100%;height:100%;object-fit:cover;transition:scale .35s ease} .series-card:hover .series-cover img{scale:1.05}
.cover-fallback{display:grid;place-items:center;width:100%;height:100%;color:var(--text-faint)}
.ep-badge,.score-badge{position:absolute;padding:2px 7px;border-radius:6px;background:rgba(0,0,0,.68);color:#fff;font-size:10px}
.ep-badge{left:6px;bottom:6px} .score-badge{right:6px;top:6px;color:#ffd166}
.series-body{display:grid;gap:5px;padding:9px 10px 11px}
.series-title{font-size:12.5px;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.series-meta{color:var(--text-dim);font-size:11px}
.load-more{width:100%;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid var(--border);background:var(--panel-2);color:var(--text-dim);border-radius:9px;padding:10px;font-size:13px;transition:border-color .15s,color .15s}
.load-more:hover:not(:disabled){border-color:var(--brand);color:var(--brand)}
.empty-state{display:grid;place-content:center;justify-items:center;gap:10px;padding:48px 16px;color:var(--text-faint);text-align:center} .empty-state p{margin:0;font-size:13px}
.modal-mask{position:fixed;inset:0;z-index:60;display:grid;place-items:center;padding:20px;background:var(--overlay-bg);backdrop-filter:blur(4px)}
.modal{width:min(560px,100%);max-height:86dvh;overflow:auto;background:var(--panel);border:1px solid var(--border);border-radius:16px;padding:22px;box-shadow:var(--shadow)}
.modal-head{display:flex;align-items:center;justify-content:space-between} .modal-head h2{margin:0;font-size:18px}
.modal-tip{color:var(--text-dim);font-size:12.5px;line-height:1.7}
.field{display:grid;gap:6px;font-size:12px;color:var(--text-dim);margin-top:12px}
.field input{padding:9px 11px;border:1px solid var(--border);border-radius:9px;background:var(--bg-soft);color:var(--text);font-family:ui-monospace,monospace;font-size:12px}
.modal-actions{display:flex;gap:10px;margin-top:16px}
.ghost-btn{border:1px solid var(--border);background:transparent;color:var(--text-dim);border-radius:9px;padding:10px 16px;font-size:13px}
.detail-loading{display:grid;place-content:center;justify-items:center;gap:10px;padding:48px 0;color:var(--text-faint);font-size:13px}
.detail-cover{width:100%;max-height:44dvh;overflow:hidden;border-radius:10px;background:#000} .detail-cover img{display:block;width:100%;max-height:44dvh;object-fit:contain}
.detail-title{margin:16px 0 0;font-size:16px;line-height:1.5} .detail-desc{margin:8px 0 0;color:var(--text-dim);font-size:13px;line-height:1.65;white-space:pre-wrap}
.episode-head{margin-top:16px;font-size:13px;color:var(--text-dim)}
.episode-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:7px;margin-top:8px;max-height:200px;overflow:auto}
.episode-chip{border:1px solid var(--border);background:var(--panel-2);color:var(--text-dim);border-radius:7px;padding:7px 4px;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:border-color .15s,color .15s}
.episode-chip:hover:not(:disabled){border-color:var(--brand);color:var(--text)}
.episode-chip.active{border-color:var(--brand);background:var(--brand-soft);color:var(--brand);opacity:1}
.detail-player{margin-top:14px;border-radius:10px;overflow:hidden;background:#000}
.detail-player video{display:block;width:100%;max-height:60dvh;object-fit:contain}
.video-fallback{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;background:color-mix(in srgb,var(--warning) 10%,transparent);color:var(--warning);font-size:12px;line-height:1.6}
.fallback-link{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:7px;background:var(--warning);color:#1d222b;font-weight:600;margin-left:auto}
.play-note{display:flex;align-items:center;gap:6px;color:var(--warning);font-size:12px;line-height:1.6;margin:14px 0 0}
.detail-link{display:inline-flex;align-items:center;gap:5px;color:var(--brand);font-size:12px;margin-top:12px}
.spin{animation:spin 1s linear infinite} @keyframes spin{to{transform:rotate(360deg)}}
.skeleton-block,.skeleton-line{display:block;border-radius:7px;background:linear-gradient(100deg,var(--panel-2) 30%,var(--panel-3) 50%,var(--panel-2) 70%) 0 0/250% 100%;animation:shimmer 1.6s linear infinite}
.skeleton-card .series-cover{background:none} .skeleton-line{height:11px;width:85%} .skeleton-line.short{width:55%}
@keyframes shimmer{to{background-position:-250% 0}}
:where(button,a,input,.series-card):focus-visible{outline:2px solid var(--brand);outline-offset:2px}
@media(prefers-reduced-motion:reduce){.spin,.skeleton-block,.skeleton-line{animation:none}.series-card,.series-cover img,button{transition:none}}
</style>
