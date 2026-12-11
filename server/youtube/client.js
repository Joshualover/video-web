// YouTube 只读适配器：借仓库已有的 yt-dlp 子进程能力（server/music/ytdlp.js），
// 语义参考 MyDouyin 的 internal/core/mode_youtube.go（Apache-2.0）：只读搜索/详情/取流、
// 超时与代理失败给可理解的提示、字段归一化。这里按 Web 侧重写，不引入 Go 代码。
//
// 只取 progressive MP4（同一条流里既有视频又有音频）。YouTube 现在大量视频只给 DASH 分轨，
// Web 端没有 MSE 合并，所以宁可明确报错，也不返回一条播不出画面的地址。
import { execFile } from 'node:child_process'
import { childEnv, parseJsonOutput, resolveBinary } from '../music/ytdlp.js'
import { proxyForTools, proxyStatus } from '../net.js'

export const SEARCH_TIMEOUT_MS = 30000
export const VIDEO_TIMEOUT_MS = 30000
export const NO_PROGRESSIVE_MESSAGE =
  '这个视频没有可直接播放的 MP4（只提供 DASH 分轨），Web 端暂不支持合并，换个视频试试'

const MAX_OUTPUT = 64 * 1024 * 1024
const MAX_LIMIT = 30
// 默认的 yt-dlp client 常常只返回分轨；android_vr 是实测最容易拿到 itag 18 的 client。
// 只做一次回退，避免连续起多个进程把取流拖到几十秒。
const CLIENT_ATTEMPTS = ['', 'android_vr']

function httpError(status, message) {
  const err = new Error(message)
  err.status = status
  return err
}

function commonArgs() {
  const args = []
  const proxy = proxyForTools()
  if (proxy.enabled && proxy.url) args.push('--proxy', proxy.url)
  return args
}

// 可选：把浏览器的 YouTube 登录态交给 yt-dlp。只接受常见的浏览器名，且作为单个参数传入，
// 不经 shell；值非法时宁可不传，也不要让子进程因一个奇怪的参数失败。
export function cookieArgs(raw) {
  const value = String(raw || '').trim()
  if (!value || value.length > 80 || /[\r\n\0]/.test(value) || value.startsWith('-')) return []
  return ['--cookies-from-browser', value]
}

export function buildSearchArgs(wd, count = 12) {
  const keyword = String(wd || '').trim().slice(0, 200)
  const size = Math.min(Math.max(Math.round(Number(count) || 12), 1), MAX_LIMIT)
  return [
    '--dump-json',
    '--flat-playlist',
    '--no-warnings',
    '--no-playlist',
    '--socket-timeout',
    '15',
    '--retries',
    '1',
    `ytsearch${size}:${keyword}`
  ]
}

export function buildVideoArgs(id, client = '') {
  const args = ['--dump-json', '--no-warnings', '--no-playlist', '--socket-timeout', '15', '--retries', '1']
  if (client) args.push('--extractor-args', `youtube:player_client=${client}`)
  args.push(`https://www.youtube.com/watch?v=${id}`)
  return args
}

export function extractVideoId(raw) {
  const text = String(raw || '').trim()
  if (/^[\w-]{6,20}$/.test(text)) return text
  try {
    const url = new URL(text)
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0] || ''
      return /^[\w-]{6,20}$/.test(id) ? id : ''
    }
    if (!/(^|\.)youtube\.com$/i.test(url.hostname)) return ''
    const id = url.pathname.startsWith('/shorts/') || url.pathname.startsWith('/embed/')
      ? url.pathname.split('/')[2]
      : url.searchParams.get('v')
    return /^[\w-]{6,20}$/.test(String(id || '')) ? String(id) : ''
  } catch {
    return ''
  }
}

function runYtDlp(args, timeout) {
  return resolveBinary().then(
    (binary) =>
      new Promise((resolve) => {
        const childArgs = [
          ...commonArgs(),
          ...cookieArgs(process.env.YOUTUBE_COOKIES_FROM_BROWSER || ''),
          ...args
        ]
        execFile(
          binary.path,
          childArgs,
          { timeout, maxBuffer: MAX_OUTPUT, windowsHide: true, env: childEnv(binary.path) },
          (err, stdout, stderr) => {
            resolve({
              code: err?.code ?? 0,
              killed: Boolean(err?.killed),
              stdout: stdout ?? '',
              stderr: String(stderr ?? ''),
              spawnError: err?.code === 'ENOENT' ? 'ENOENT' : ''
            })
          }
        )
      })
  )
}

export function describeFailure(result, fallback) {
  if (result?.spawnError) return `${fallback}：找不到 yt-dlp 可执行文件`
  if (result?.killed) return `${fallback}：超过 ${Math.round((result.timeout || 30000) / 1000)} 秒，请稍后重试；持续超时请检查代理设置`
  const lines = String(result?.stderr || '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^ERROR/i.test(line))
    .map((line) => line.replace(/^ERROR:\s*/i, ''))
  const detail = lines[lines.length - 1] || ''
  return detail ? `${fallback}：${detail.slice(0, 300)}` : fallback
}

// yt-dlp 的 --dump-json 约定是「每条结果一行 JSON」：单视频只有一行，
// 搜索则是 N 行。旧版偶尔会给出 { entries: [...] }，两种都兼容。
export function parseDumpJson(text) {
  const raw = String(text || '').trim()
  if (!raw) throw new Error('yt-dlp 没有输出')
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const single = JSON.parse(raw)
      return single && !single._type && Array.isArray(single.entries) ? single.entries : [single]
    } catch {
      // 多行拼接不是单个 JSON，落到下面逐行解析
    }
  }
  const list = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  if (!list.length) throw new Error('yt-dlp 没有输出')
  return list
}

function absoluteUrl(raw) {
  const value = String(raw || '').trim()
  return /^https?:\/\//i.test(value) ? value : ''
}

function thumbnail(list) {
  const items = (Array.isArray(list) ? list : [])
    .map((item) => ({ url: absoluteUrl(item?.url), area: (Number(item?.width) || 0) * (Number(item?.height) || 0) }))
    .filter((item) => item.url)
    .sort((a, b) => b.area - a.area)
  return items[0]?.url || ''
}

function integer(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0
}

export function formatPublishDate(raw) {
  const text = String(raw || '').trim()
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`
  if (text && Number.isFinite(Number(text))) {
    const date = new Date(Number(text) * 1000)
    if (!Number.isNaN(date.getTime())) return date.toISOString().slice(0, 10)
  }
  return ''
}

function qualityLabel(format) {
  const height = integer(format?.height)
  if (height >= 2160) return '4K'
  if (height >= 1440) return '2K'
  return height ? `${height}p` : String(format?.format_note || format?.format_id || 'MP4')
}

// progressive = 一条 mp4 里同时有视频和音频（itag 18/22 等）。
// 显式排除 m3u8_native：它带音频但只是 HLS 清单，不是可直接 <video> 播的 mp4。
export function progressiveStreams(formats) {
  const list = (Array.isArray(formats) ? formats : [])
    .filter((format) => {
      const vcodec = String(format?.vcodec || '').trim()
      const acodec = String(format?.acodec || '').trim()
      const isMp4 = String(format?.ext || '').toLowerCase() === 'mp4' || /video\/mp4/i.test(String(format?.mimeType || ''))
      return (
        isMp4 &&
        vcodec && vcodec !== 'none' &&
        acodec && acodec !== 'none' &&
        !/m3u8/i.test(String(format?.protocol || '')) &&
        absoluteUrl(format?.url)
      )
    })
    .map((format) => ({
      id: String(format.format_id || format.itag || ''),
      itag: integer(format.itag),
      label: qualityLabel(format),
      format: 'MP4',
      codec: `${String(format.vcodec || '').split('.')[0]} + ${String(format.acodec || '').split('.')[0]}`,
      width: integer(format.width),
      height: integer(format.height),
      fps: Number(format.fps) || 0,
      bitrate: integer(format.tbr || format.bitrate),
      size: integer(format.filesize || format.filesize_approx),
      url: String(format.url)
    }))
  list.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate || a.label.localeCompare(b.label))
  return list
}

export function chooseStream(streams, quality = '') {
  const list = Array.isArray(streams) ? streams : []
  if (!list.length) throw httpError(422, NO_PROGRESSIVE_MESSAGE)
  const wanted = String(quality || '').trim().toLowerCase().replace(/p$/, '')
  if (!wanted) return list[0]
  const found = list.find((stream) =>
    [stream.id, String(stream.itag), String(stream.height), String(stream.label).toLowerCase().replace(/p$/, '')]
      .some((candidate) => candidate && String(candidate).toLowerCase() === wanted)
  )
  if (!found) throw httpError(400, `没有这个画质：${quality}。可选：${list.map((item) => item.label).join('、')}`)
  return found
}

// flat-playlist 的条目没有 formats；详情才有 streams。
export function normalizeSearchEntry(entry) {
  const id = String(entry?.id || '').trim()
  if (!/^[\w-]{6,20}$/.test(id)) return null
  return {
    id,
    title: String(entry?.title || '').trim() || id,
    author: String(entry?.channel || entry?.uploader || entry?.uploader_id || '').trim(),
    avatar: absoluteUrl(entry?.avatar || entry?.channel_thumbnail),
    cover: thumbnail(entry?.thumbnails) || absoluteUrl(entry?.thumbnail),
    duration: integer(entry?.duration),
    views: integer(entry?.view_count),
    published: formatPublishDate(entry?.upload_date || entry?.timestamp),
    pageUrl: absoluteUrl(entry?.webpage_url) || `https://www.youtube.com/watch?v=${id}`,
    streams: []
  }
}

export function normalizeVideo(raw) {
  const id = String(raw?.id || '').trim()
  if (!/^[\w-]{6,20}$/.test(id)) throw httpError(502, 'YouTube 返回的数据缺少有效视频 id')
  return {
    id,
    title: String(raw?.title || '').trim() || id,
    author: String(raw?.channel || raw?.uploader || '').trim(),
    avatar: absoluteUrl(raw?.avatar || raw?.channel_thumbnail),
    cover: thumbnail(raw?.thumbnails) || absoluteUrl(raw?.thumbnail),
    duration: integer(raw?.duration),
    views: integer(raw?.view_count),
    published: formatPublishDate(raw?.upload_date || raw?.timestamp),
    pageUrl: absoluteUrl(raw?.webpage_url) || `https://www.youtube.com/watch?v=${id}`,
    streams: progressiveStreams(raw?.formats)
  }
}

export async function fetchSearch({ wd, count = 12 } = {}) {
  const keyword = String(wd || '').trim()
  if (!keyword) throw httpError(400, '缺少搜索关键词')
  if (keyword.length > 200 || /[\r\n\0]/.test(keyword)) throw httpError(400, '搜索关键词过长或含非法字符')
  const result = await runYtDlp(buildSearchArgs(keyword, count), SEARCH_TIMEOUT_MS)
  if (result.code) throw new Error(describeFailure({ ...result, timeout: SEARCH_TIMEOUT_MS }, 'YouTube 搜索失败'))
  let data
  try {
    data = parseDumpJson(result.stdout)
  } catch (err) {
    throw new Error(`YouTube 返回的数据无法解析：${err.message}`)
  }
  const entries = Array.isArray(data) ? data : []
  const items = entries.map(normalizeSearchEntry).filter(Boolean)
  return { keyword, items }
}

export async function fetchVideo({ id } = {}) {
  const videoId = extractVideoId(id)
  if (!videoId) throw httpError(400, '视频 id 非法')
  let last = ''
  for (const client of CLIENT_ATTEMPTS) {
    const result = await runYtDlp(buildVideoArgs(videoId, client), VIDEO_TIMEOUT_MS)
    if (result.code) {
      last = describeFailure({ ...result, timeout: VIDEO_TIMEOUT_MS }, 'YouTube 取流失败')
      continue
    }
    let data
    try {
      const rows = parseDumpJson(result.stdout)
      data = rows[rows.length - 1]
    } catch (err) {
      last = `YouTube 返回的数据无法解析：${err.message}`
      continue
    }
    const availability = String(data?.availability || '').toLowerCase()
    if (['private', 'unavailable', 'requires_subscription'].includes(availability)) {
      last = '这个视频不可观看（私密、已删除或需要订阅）'
      continue
    }
    if (!progressiveStreams(data?.formats).length) {
      last = NO_PROGRESSIVE_MESSAGE
      continue
    }
    return normalizeVideo(data)
  }
  const err = new Error(last || 'YouTube 取流失败')
  if (last === NO_PROGRESSIVE_MESSAGE) err.status = 422
  throw err
}

export async function status() {
  let binary = ''
  let error = ''
  try {
    binary = (await resolveBinary()).version
  } catch (err) {
    error = err?.message || 'yt-dlp 不可用'
  }
  return {
    ready: Boolean(binary),
    readOnly: true,
    binary,
    error,
    cookiesFromBrowser: Boolean(String(process.env.YOUTUBE_COOKIES_FROM_BROWSER || '').trim()),
    proxy: proxyStatus(),
    searchTimeoutMs: SEARCH_TIMEOUT_MS,
    maxResults: MAX_LIMIT
  }
}

export const __test = {
  buildSearchArgs,
  buildVideoArgs,
  cookieArgs,
  extractVideoId,
  formatPublishDate,
  progressiveStreams,
  chooseStream,
  parseDumpJson,
  normalizeSearchEntry,
  normalizeVideo,
  describeFailure
}
