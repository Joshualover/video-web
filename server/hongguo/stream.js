// 红果取流：播放 URL 解密（0xa8 信封）+ 三条 playback route + DRM 字段透传。
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { signGET, signPOST, signPlaybackLegacy, signPlaybackV5, DEFAULT_UA } from './sign.js'
import { userAgent as appUserAgent } from './register.js'
import { HongguoError, ensureDevice, deviceQueryPairs, guestCookies, request, API_ORIGIN, VERSION_NAME } from './client.js'

// ---- 播放 URL 解密（0xa8 key_seed 信封）---------------------------------

const URL_SEED_CONSTANTS = Buffer.from([
  0x4d,0xd4,0xc2,0xe6,0xb8,0x31,0x62,0x09,0x0e,0x52,0xb3,0xc7,0xa6,0x73,0x3b,0xa4,
  0x1c,0xb2,0x46,0x2b,0x82,0x9a,0xb5,0x8a,0x19,0x6b,0x39,0xdb,0x57,0x17,0x75,0x24,
  0xf4,0x9b,0xaf,0x7f,0x08,0xe8,0xd6,0x8d,0x26,0xa7,0x2e,0x37,0xc1,0xa9,0x5a,0x2f,
  0x1f,0x05,0xa5,0x18,0x92,0xae,0xf2,0x94,0x97,0x32,0xb6,0x2a,0x38,0xaa,0xdd,0x58
])

function decodeUrlBase64(value) {
  const v = String(value || '').trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return Buffer.from(v, 'base64url')
}

export function decodePlaybackUrl(value, seed) {
  const v = String(value || '').trim()
  if (v.startsWith('https://') || v.startsWith('http://')) return v
  let raw = decodeUrlBase64(v)
  if (!raw.length) throw new HongguoError(502, '播放地址不是可识别的编码数据')
  if (raw[0] === 0xa8) {
    if (raw.length < 20 || raw[2] !== 1 || raw[3] !== 0 || (raw.length - 4) % 16 !== 0) {
      throw new HongguoError(502, '播放地址信封格式无效')
    }
    const seedBytes = decodeUrlBase64(seed)
    if (!seedBytes.length) throw new HongguoError(502, '播放地址缺少 key_seed')
    const first = crypto.createHash('sha512').update(seedBytes).digest()
    const key = crypto.createHash('sha512').update(Buffer.concat([first, URL_SEED_CONSTANTS])).digest()
    const decipher = crypto.createDecipheriv('aes-128-cbc', key.subarray(0, 16), key.subarray(16, 32))
    decipher.setAutoPadding(false)
    let plain = Buffer.concat([decipher.update(raw.subarray(4)), decipher.final()])
    const pad = plain[plain.length - 1]
    if (pad > 0 && pad <= 16) plain = plain.subarray(0, plain.length - pad)
    raw = plain
  }
  const decoded = raw.toString('utf8').replace(/\0+$/, '').trim()
  if (!decoded.startsWith('https://') && !decoded.startsWith('http://')) {
    throw new HongguoError(502, '播放地址解密后不是 HTTP(S) 地址')
  }
  return decoded
}

// 解析 playback 响应：data.video_model_data.<episodeId>.video_model 是 JSON 字符串。
function parsePlaybackResponse(json, episodeID) {
  const data = json?.data || {}
  let entry = data
  const vmd = data.video_model_data
  if (vmd && typeof vmd === 'object') entry = vmd[episodeID] || vmd[Object.keys(vmd)[0]] || vmd
  // 按 ctKey 分组
  for (const key of ['1004', '11', '29']) {
    if (entry?.[key] && typeof entry[key] === 'object') { entry = entry[key]; break }
  }
  let vm = entry?.video_model
  if (typeof vm === 'string') { try { vm = JSON.parse(vm) } catch { vm = null } }
  if (!vm) throw new HongguoError(502, '播放响应缺少 video_model')
  const seed = String(vm.key_seed || entry.key_seed || data.key_seed || '')
  const vlist = Array.isArray(vm.video_list) ? vm.video_list : (vm.dynamic_video?.dynamic_video_list || [])
  const streams = vlist.map((item) => {
    const meta = item.video_meta || item
    let playUrl = ''
    try { playUrl = decodePlaybackUrl(item.main_url || item.backup_url || item.m3u8 || '', seed) } catch {}
    const enc = item.encrypt_info || meta.encrypt_info || {}
    return {
      definition: String(meta.definition || ''), quality: String(meta.quality || meta.quality_desc || ''),
      codec: String(meta.codec_type || ''), width: Number(meta.vwidth) || 0, height: Number(meta.vheight) || 0,
      playUrl, protected: Boolean(enc.encrypt), spadeA: String(enc.spade_a || ''), method: String(enc.encryption_method || '')
    }
  }).filter((x) => x.playUrl)
  if (!streams.length) throw new HongguoError(502, '播放响应未解析到可播放流')
  streams.sort((a, b) => (b.height || 0) - (a.height || 0))
  return { streams, duration: Number(vm.video_duration || entry.video_duration || 0) }
}

// 取流：用 playback legacy 签名（Argus 551 + Ladon + medusa v5）请求 video_model。
export async function playEpisodeLegacy(seriesId, episodeId) {
  const sid = String(seriesId || '').trim()
  const eid = String(episodeId || '').trim()
  if (!sid || !eid) throw httpError(400, '缺少剧集或选集 id')
  const device = await ensureDevice()
  const pairs = deviceQueryPairs(device)
  const body = JSON.stringify({ video_id: eid, biz_param: { video_id_type: 0, need_all_video_definition: true, video_platform: 3 } })
  const signed = signPlaybackLegacy('/novel/player/video_model/v1/', pairs, Date.now(), device.deviceId, VERSION_NAME, Buffer.from(body))
  const url = `${API_ORIGIN}/novel/player/video_model/v1/?${signed.query}`
  const nowMs = Date.now()
  // 参考实现取流时明确删除 Cookie（req.Header.Del("Cookie")），并带 x-ss-dp/lc/x-reading-request。
  const reply = await request(url, {
    method: 'POST', body,
    headers: {
      ...signed.headers,
      Accept: 'application/json; charset=utf-8,application/x-protobuf',
      'x-xs-from-web': '0',
      'x-ss-dp': '8662',
      lc: '101',
      'x-reading-request': `${nowMs}-${crypto.randomInt(0, 2 ** 31)}`,
      'User-Agent': appUserAgent(undefined, '74332')
    }
  })
  if (reply.status !== 200 || !reply.text.trim()) {
    throw new HongguoError(502, `红果取流失败（HTTP ${reply.status}）：可能是设备身份/签名未被接受`)
  }
  return parsePlaybackResponse(JSON.parse(reply.text), eid)
}

// video_tab GET route：SignPlaybackV5 无 body，最轻量的取流路径。
export async function playEpisodeVideoTab(seriesId, episodeId) {
  const sid = String(seriesId || '').trim(), eid = String(episodeId || '').trim()
  if (!sid || !eid) throw httpError(400, '缺少剧集或选集 id')
  const d = await ensureDevice()
  const pairs = [
    ['aid','8662'],['app_name','novelread'],['version_code','74332'],['version_name',VERSION_NAME],
    ['channel','xiaomi_8662_64'],['device_platform','android'],['device_type','23127PN0CC'],['os_version','14'],
    ['update_version_code','74332'],['iid', d.installId||d.deviceId],['cdid', d.cdid||''],['device_id', d.deviceId],
    ['video_id', eid],['video_id_type','0'],['device_level','1'],['need_all_video_definition','1'],
    ['need_mp4_align','0'],['use_os_player','0'],['video_platform','1024'],['source','0'],['from_video_id','']
  ]
  const signed = signPlaybackV5(pairs, Date.now(), null)
  const url = `${API_ORIGIN}/reading/bookapi/video_tab/multi_video_model/v1/?${signed.query}`
  const reply = await request(url, { method: 'GET', direct: true, headers: {
    ...signed.headers, Accept: 'application/json; charset=utf-8,application/x-protobuf',
    'x-xs-from-web':'0','x-ss-dp':'8662',lc:'101',
    'x-reading-request':`${Date.now()}-${crypto.randomInt(0,2**31)}`,'User-Agent':appUserAgent(undefined, '74332')
  }})
  if (reply.status !== 200 || !reply.text.trim()) throw new HongguoError(502, `video_tab 取流空响应（HTTP ${reply.status}）`)
  return parsePlaybackResponse(JSON.parse(reply.text), eid)
}

// 取流主路径：V5 player（gzip body + SignPlaybackV5），与 SDK RouteV5Player 一致。
export async function playEpisodeV5(seriesId, episodeId) {
  const sid = String(seriesId || '').trim()
  const eid = String(episodeId || '').trim()
  if (!sid || !eid) throw httpError(400, '缺少剧集或选集 id')
  const device = await ensureDevice()
  // 字段顺序按 Go json.Marshal（map key 排序）：biz_param, dr_scene, mixed_video_id_map
  const rawBody = JSON.stringify({
    biz_param: { detail_page_version: 0, device_level: 1, disable_digg_stat: false, disable_video_relate_book: false, need_all_video_definition: true, need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024 },
    dr_scene: 'player',
    mixed_video_id_map: { '1004': [eid] }
  })
  const body = gzipGoCompatible(Buffer.from(rawBody))
  const d = device
  const pairs = [
    ['device_platform','android'],['os','android'],['ssmix','a'],['_rticket',''],
    ['cdid', d.cdid||''],['channel','xiaomi_8662_64'],['aid','8662'],['app_name','novelread'],
    ['version_code','74332'],['version_name',VERSION_NAME],['manifest_version_code','74332'],['update_version_code','74332'],
    ['resolution','1200*2670'],['dpi','460'],['device_type','23127PN0CC'],['device_brand','Xiaomi'],['language','zh'],
    ['os_api','34'],['os_version','14'],['ac','wifi'],['host_abi','arm64-v8a'],['dragon_device_type','phone'],
    ['pv_player','74332'],['compliance_status','0'],['need_personal_recommend','1'],['player_so_load','1'],['is_android_pad_screen','0'],
    ['iid', d.installId||d.deviceId],['device_id', d.deviceId]
  ]
  const signed = signPlaybackV5(pairs, Date.now(), body)
  const url = `${API_ORIGIN}/novel/player/multi_video_model/player/v1?${signed.query}`
  const reply = await request(url, {
    method: 'POST', body,
    headers: {
      ...signed.headers,
      'Content-Encoding': 'gzip',
      Accept: 'application/json; charset=utf-8,application/x-protobuf',
      'x-xs-from-web': '0', 'x-ss-dp': '8662', lc: '101',
      'x-reading-request': `${Date.now()}-${crypto.randomInt(0, 2 ** 31)}`,
      'User-Agent': appUserAgent(undefined, '74332')
    }
  })
  if (reply.status !== 200 || !reply.text.trim()) throw new HongguoError(502, `V5 取流返回空响应（HTTP ${reply.status}）`)
  return parsePlaybackResponse(JSON.parse(reply.text), eid)
}

export async function playEpisode(seriesId, episodeId) {
  const errors = []
  for (const [name, fn] of [['video_tab', playEpisodeVideoTab], ['v5', playEpisodeV5], ['legacy', playEpisodeLegacy]]) {
    try { return await fn(seriesId, episodeId) }
    catch (err) { errors.push(`${name}=${err.message}`) }
  }
  throw new HongguoError(502, `取流失败（已尝试全部 route）：${errors.join('; ')}`)
}

