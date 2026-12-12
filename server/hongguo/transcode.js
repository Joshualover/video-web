// 红果 bytevc1/bytevc2 是 CENC-AES-CTR 加密的 HEVC，浏览器无法直接解码。
// 本模块：下载流 → 从 spade_a 派生 AES key → ffmpeg 解密并转码 H.264/AAC → 缓存。
// 前端 <video> 指向 /api/hongguo/transcode，即可播放。
import crypto from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { deriveKey } from './drm.js'
import { DEFAULT_UA } from './sign.js'

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data')
const CACHE_DIR = path.join(DATA_DIR, 'hongguo-transcode')
const FFMPEG = process.env.HG_FFMPEG || 'ffmpeg'
const MAX_CACHE = 30 // 最多缓存 30 个转码文件

function ensureDir() { fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 }) }
function cachePath(key) { return path.join(CACHE_DIR, `${key}.mp4`) }

// 清理最旧缓存
function pruneCache() {
  try {
    const files = fs.readdirSync(CACHE_DIR).filter((f) => f.endsWith('.mp4'))
      .map((f) => ({ f, t: fs.statSync(path.join(CACHE_DIR, f)).mtimeMs }))
      .sort((a, b) => a.t - b.t)
    while (files.length > MAX_CACHE) fs.unlinkSync(path.join(CACHE_DIR, files.shift().f))
  } catch {}
}

// 下载完整流到临时文件（二进制安全，走出口校验与 agentFor）。
async function download(urlText, dest) {
  const { assertPublicTarget, ALLOW_INSECURE_TLS } = await import('../proxy-core.js')
  const { agentFor } = await import('../net.js')
  await assertPublicTarget(urlText)
  const url = new URL(urlText)
  const mod = url.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest)
    const req = mod.get(url, { agent: agentFor(url), rejectUnauthorized: !ALLOW_INSECURE_TLS, timeout: 180000, headers: { 'User-Agent': DEFAULT_UA, Accept: '*/*' } }, (res) => {
      if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); reject(new Error(`CDN HTTP ${res.statusCode}`)); return }
      res.pipe(file)
      file.on('finish', () => file.close(() => resolve(dest)))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('下载超时')))
    req.on('error', reject)
  })
}

// 用 ffmpeg 解密 + 转码
function transcode(input, keyHex, output) {
  return new Promise((resolve, reject) => {
    const args = [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-decryption_key', keyHex,
      '-i', input,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26',
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart',
      output
    ]
    const proc = spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    proc.stderr.on('data', (c) => { err += c.toString(); if (err.length > 8192) err = err.slice(-8192) })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg 转码失败(${code}): ${err.slice(-300)}`))
      else resolve(output)
    })
  })
}

// 主入口：返回缓存文件路径。stream 对象含 playUrl / spadeA / protected。
export async function ensureTranscoded(stream) {
  if (!stream?.playUrl) throw new Error('缺少播放地址')
  ensureDir()
  const key = crypto.createHash('sha256').update(`${stream.playUrl}|${stream.spadeA || ''}`).digest('hex').slice(0, 32)
  const dest = cachePath(key)
  // 命中缓存
  try {
    const st = fs.statSync(dest)
    if (st.size > 1024) return { file: dest, cached: true }
  } catch {}
  // 下载 → 派生 key → 转码
  const tmpIn = path.join(CACHE_DIR, `${key}.src.mp4`)
  const tmpOut = path.join(CACHE_DIR, `${key}.tmp.mp4`)
  try {
    await download(stream.playUrl, tmpIn)
    let keyHex = ''
    if (stream.protected && stream.spadeA) {
      keyHex = deriveKey(stream.spadeA).hex
    }
    await transcode(tmpIn, keyHex, tmpOut)
    await fsp.rename(tmpOut, dest)
    pruneCache()
    return { file: dest, cached: false }
  } finally {
    await fsp.unlink(tmpIn).catch(() => {})
    await fsp.unlink(tmpOut).catch(() => {})
  }
}

export const __test = { deriveKey, cachePath }
