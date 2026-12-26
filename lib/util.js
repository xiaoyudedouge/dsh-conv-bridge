// 小工具：零依赖，不引任何 npm 包。
// 安卓上的 dsh 运行在受限环境里，能不添加依赖就不添加。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export const PLUGIN = 'dsh-conv-bridge'
export const VERSION = '1.0.2'
export const PROTO = 1

export function log(...args) {
  try { console.log('[conv-bridge]', ...args) } catch { /* 忽略 */ }
}

export function warn(...args) {
  try { console.warn('[conv-bridge]', ...args) } catch { /* 忽略 */ }
}

export function now() {
  return Date.now()
}

/** DSH 的家目录：优先吃宿主给的环境变量，取不到再退回 ~/.dsh。 */
export function dshHome() {
  const env = process.env
  const direct = env.DSH_HOME || env.DSH_ANDROID_HOME || env.DSH_DATA_HOME
  if (direct && String(direct).trim()) return path.resolve(String(direct).trim())
  const profileDir = env.DSH_PROFILE_DIR
  if (profileDir && String(profileDir).trim()) return path.resolve(path.dirname(String(profileDir).trim()))
  return path.join(os.homedir(), '.dsh')
}

export function dataDir(custom) {
  if (custom && String(custom).trim()) return path.resolve(String(custom).trim())
  return path.join(dshHome(), 'conv-bridge')
}

export function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }) } catch { /* 忽略 */ }
  return dir
}

export function readJson(file, fallback = null) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    if (!raw.trim()) return fallback
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

/** 原子写：先写临时文件再 rename，避免半截 JSON 把配置写坏。 */
export function writeJson(file, value) {
  try {
    ensureDir(path.dirname(file))
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2))
    fs.renameSync(tmp, file)
    return true
  } catch (e) {
    warn('写文件失败 ' + file + '：' + (e && e.message))
    return false
  }
}

export function randomId(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex')
}

/** 配对码：避开容易看错的 0/O/1/I。 */
export function pairingCode(len = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const buf = crypto.randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i += 1) out += alphabet[buf[i] % alphabet.length]
  return out
}

export function token(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url')
}

export function hostPlatform() {
  const p = process.platform
  if (p === 'android') return 'android'
  if (p === 'win32') return 'windows'
  if (p === 'darwin') return 'macos'
  return p || 'unknown'
}

export function deviceGuess() {
  const p = hostPlatform()
  if (p === 'android') return '安卓'
  if (p === 'windows') return 'Windows'
  return p
}

export function hostName() {
  try {
    const h = os.hostname()
    if (h && h.trim()) return h.trim().slice(0, 40)
  } catch { /* 忽略 */ }
  return deviceGuess() + ' 设备'
}

export function clip(text, max = 4000) {
  const s = String(text == null ? '' : text)
  return s.length > max ? s.slice(0, max) + '…' : s
}

/** 把用户填的地址规整成 http(s)://host:port 形式。 */
export function normalizeBase(input, defaultPort = 47800) {
  let s = String(input || '').trim()
  if (!s) return ''
  s = s.replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s
  try {
    const u = new URL(s)
    if (!u.port && defaultPort) u.port = String(defaultPort)
    const p = u.pathname.replace(/\/+$/, '')
    // 允许用户把 /v1 或 /bridge 一起粘进来
    u.pathname = p && p !== '/v1' && p !== '/bridge' ? p : ''
    return u.origin + (u.pathname === '/' ? '' : u.pathname)
  } catch {
    return ''
  }
}

/** 带超时的 JSON 请求；永远不抛，把失败折成 {ok:false}。 */
export async function httpJson(url, { method = 'GET', body, headers = {}, timeoutMs = 8000 } = {}) {
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(timeoutMs) }
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  try {
    const r = await fetch(url, init)
    const text = await r.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* 不是 JSON */ }
    return { ok: r.ok, status: r.status, json, text }
  } catch (e) {
    return { ok: false, status: 0, json: null, text: '', error: (e && e.message) || String(e) }
  }
}

export function localIps() {
  const out = []
  try {
    const ifaces = os.networkInterfaces()
    for (const name of Object.keys(ifaces || {})) {
      for (const info of ifaces[name] || []) {
        const v4 = info && (info.family === 'IPv4' || info.family === 4)
        if (v4 && !info.internal) out.push({ iface: name, address: info.address, netmask: info.netmask })
      }
    }
  } catch { /* 忽略 */ }
  return out
}

/** 挑一个「对方最可能连得上」的局域网地址：私网段优先，链路本地（169.254）垫底。 */
export function preferredIp() {
  const score = (ip) => {
    if (/^192\.168\./.test(ip)) return 100
    if (/^10\./.test(ip)) return 90
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 80
    if (/^169\.254\./.test(ip)) return 10
    if (/^127\./.test(ip)) return 0
    return 40
  }
  const ips = localIps().map((x) => x.address).sort((a, b) => score(b) - score(a))
  return ips[0] || ''
}

export function isLoopbackIp(ip) {
  return /^127\./.test(String(ip || '')) || ip === '::1'
}

export function safeInt(v, def, min, max) {
  const n = Number(v)
  if (!Number.isFinite(n)) return def
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
