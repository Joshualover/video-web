<script setup>
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import {
  ChevronDown,
  Bookmark,
  Clapperboard,
  Film,
  History,
  ListVideo,
  Moon,
  Music,
  Music2,
  Radio,
  Search,
  Settings,
  Smartphone,
  Star,
  Sun,
  Tv,
  Tv2,
  Youtube,
  Zap
} from 'lucide-vue-next'
import { usePlaylistStore } from '../stores/playlist'
import { useUiStore } from '../stores/ui'

const route = useRoute()
const playlistStore = usePlaylistStore()
const uiStore = useUiStore()

const menuOpen = ref(false)

// 五个只读视频平台收进一个下拉；图标/配色与各平台页面保持一致。
const platformItems = [
  { id: 'douyin', to: '/douyin', label: '抖音', icon: Smartphone, color: '#fe2c55' },
  { id: 'bili', to: '/bili', label: 'B站', icon: Tv2, color: '#fb7299' },
  { id: 'youtube', to: '/youtube', label: 'YouTube', icon: Youtube, color: '#ff4e4e' },
  { id: 'tiktok', to: '/tiktok', label: 'TikTok', icon: Music2, color: '#25f4ee' },
  { id: 'live', to: '/live', label: '直播', icon: Radio, color: '#2dd4bf' },
  { id: 'xhs', to: '/xhs', label: '小红书', icon: Bookmark, color: '#ff2442' },
  { id: 'hongguo', to: '/hongguo', label: '红果', icon: Clapperboard, color: '#ff6a3d' }
]

const activePlatform = computed(
  () => platformItems.find((item) => route.path === item.to || route.path.startsWith(`${item.to}/`)) || null
)

const navItems = [
  { to: '/', label: '首页', icon: Film },
  { to: '/music', label: '音乐', icon: Music },
  { key: 'platform' },
  { to: '/m3u', label: 'm3u', icon: ListVideo },
  { to: '/channels', label: '频道', icon: Tv, disabled: computed(() => !playlistStore.playlist) },
  { to: '/favorites', label: '收藏', icon: Star },
  { to: '/recents', label: '最近', icon: History },
  { to: '/search', label: '搜片', icon: Search },
  { to: '/settings', label: '设置', icon: Settings }
]

const activeName = computed(() => {
  if (route.path.startsWith('/music')) return '音乐'
  if (route.path === '/m3u') return 'm3u'
  if (route.path === '/channels' || route.path === '/groups' || route.path === '/player') return '频道'
  if (route.path === '/favorites') return '收藏'
  if (route.path === '/recents') return '最近'
  if (route.path === '/search') return '搜片'
  if (route.path === '/settings') return '设置'
  return '首页'
})

function onMenuToggle(event) {
  menuOpen.value = event.newState === 'open'
}

function closeMenu() {
  // 直接用原生 DOM：模板 ref 在带 popover 属性的元素上不一定返回 HTMLElement。
  document.getElementById('platform-menu')?.hidePopover()
}
</script>

<template>
  <header class="top-bar">
    <router-link to="/" class="brand">
      <span class="brand-mark"><Clapperboard :size="20" /></span>
      <span class="brand-name">流光播放器</span>
      <span class="brand-sub">m3u / m3u8</span>
    </router-link>

    <nav class="top-nav" aria-label="主导航">
      <template v-for="item in navItems" :key="item.to || item.key">
        <div v-if="item.key === 'platform'" class="platform-nav">
          <button
            type="button"
            class="platform-trigger"
            :class="{ active: menuOpen || activePlatform }"
            :aria-expanded="menuOpen"
            aria-controls="platform-menu"
            popovertarget="platform-menu"
            popovertargetaction="toggle"
          >
            <component :is="activePlatform?.icon || Clapperboard" :size="16" />
            <span>{{ activePlatform?.label || '视频平台' }}</span>
            <ChevronDown class="chev" :class="{ open: menuOpen }" :size="14" />
          </button>
          <div
            id="platform-menu"
            class="platform-menu"
            popover="auto"
            aria-label="选择视频平台"
            @toggle="onMenuToggle"
          >
            <p class="platform-menu-head">只读视频平台</p>
            <router-link
              v-for="platform in platformItems"
              :key="platform.id"
              :to="platform.to"
              class="platform-option"
              :class="{ current: activePlatform?.id === platform.id }"
              :aria-current="activePlatform?.id === platform.id ? 'page' : undefined"
              @click="closeMenu"
            >
              <span class="platform-ico" :style="{ '--p-color': platform.color }">
                <component :is="platform.icon" :size="16" />
              </span>
              <span class="platform-label">{{ platform.label }}</span>
              <span v-if="activePlatform?.id === platform.id" class="current-tag">当前</span>
            </router-link>
          </div>
        </div>
        <router-link
          v-else
          :to="item.to"
          class="nav-link"
          :class="{
            active: activeName === item.label,
            disabled: item.disabled?.value
          }"
          :aria-disabled="item.disabled?.value ? 'true' : undefined"
          @click="item.disabled?.value && $event.preventDefault()"
        >
          <component :is="item.icon" :size="16" />
          <span>{{ item.label }}</span>
        </router-link>
      </template>
    </nav>

    <div class="top-meta">
      <span v-if="playlistStore.playlist" class="meta-chip">
        <Zap :size="13" />
        {{ playlistStore.playlist.channelCount }} 个频道
      </span>
      <button
        class="icon-btn"
        type="button"
        :title="uiStore.theme === 'dark' ? '切换到白天主题' : '切换到夜晚主题'"
        @click="uiStore.toggleTheme()"
      >
        <Sun v-if="uiStore.theme === 'dark'" :size="17" />
        <Moon v-else :size="17" />
      </button>
    </div>
  </header>
</template>

<style scoped>
.platform-nav { display: inline-flex; }
.platform-trigger {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 12px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-dim);
  font-size: 14px;
  cursor: pointer;
  transition: background .15s ease, color .15s ease, border-color .15s ease, scale .12s ease;
}
.platform-trigger:hover { background: var(--panel-2); color: var(--text); }
.platform-trigger:active { scale: .97; }
.platform-trigger.active {
  background: var(--accent-soft);
  color: var(--accent-strong);
  border-color: color-mix(in srgb, var(--accent) 40%, transparent);
}
.platform-trigger .chev { transition: rotate .18s ease; }
.platform-trigger .chev.open { rotate: 180deg; }
.platform-trigger:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

/* 无 Anchor Positioning 时退化为固定在顶栏下方的面板；支持时用隐式 anchor 贴在触发器下方。 */
.platform-menu {
  position: fixed;
  inset-block-start: 54px;
  inset-inline-end: 20px;
  min-width: 208px;
  margin: 0;
  padding: 8px;
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  background: var(--panel);
  color: var(--text);
  box-shadow: var(--shadow);
  z-index: 100;
}
@supports (position-area: block-end) {
  .platform-menu {
    inset: auto;
    position-area: block-end span-inline-end;
    position-try-fallbacks: flip-block, flip-inline;
  }
}
.platform-menu-head {
  margin: 0;
  padding: 6px 10px 8px;
  color: var(--text-faint);
  font-size: 11px;
}
.platform-option {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: 8px;
  color: var(--text-dim);
  font-size: 13px;
  text-decoration: none;
  transition: background .15s ease, color .15s ease;
}
.platform-option:hover { background: var(--panel-2); color: var(--text); }
.platform-option:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.platform-option.current { color: var(--text); font-weight: 600; }
.platform-ico {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--p-color) 16%, transparent);
  color: var(--p-color);
  flex-shrink: 0;
}
.platform-label { flex: 1; }
.current-tag { font-size: 10px; color: var(--accent-strong); }

@media (prefers-reduced-motion: no-preference) {
  .platform-menu {
    transition: opacity .15s ease, translate .15s ease, display .15s, overlay .15s;
    transition-behavior: allow-discrete;
  }
  @starting-style {
    .platform-menu:popover-open { opacity: 0; translate: 0 -6px; }
  }
  .platform-menu:popover-open { opacity: 1; translate: 0 0; }
}
</style>
