// 互通服务：一个 HTTP 端口，一套 JSON 接口，局域网内两台设备直接对话。
//
// 设计上的三句话：
//   1. 会话永远只存在它原来那台机器上。远端看的是「镜像 + 代理」，不改对方的库。
//   2. 「续聊」是发到对方那台机器上执行的：手机接电脑的活，活还在电脑上干（工具、文件都在那）。
//   3. 对方不支持外部发消息时，退化成「搬到本机」——新建一条会话把上下文带过来，不假装成功。
import http from 'node:http'
import {
  clip, httpJson, preferredIp, log, normalizeBase, now, safeInt, token, warn,
  PLUGIN, VERSION, PROTO,
} from './util.js'
import { loadIdentity, loadPeers, savePeers, upsertPeer, findPeer, rotateCode, dataDir } from './identity.js'
import { loadMirror, saveMirror, putPeerMirror, dropPeerMirror, summarizeMirror } from './store.js'
import { createDiscovery } from './discovery.js'
import { BridgeError } from './adapter.js'

const MAX_BODY = 1024 * 1024
const PAIR_WINDOW_MS = 60_000
const PAIR_MAX_FAILS = 5
const SECRET_HEADER = 'x-bridge-token'

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message)
    this.status = status
    this.code = code
    Object.assign(this, extra)
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) { reject(new HttpError(413, 'too-large', '请求体太大')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text.trim()) return resolve({})
      try { resolve(JSON.parse(text)) } catch { reject(new HttpError(400, 'bad-json', '请求体不是合法 JSON')) }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, value) {
  const buf = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Bridge-Token, X-Conversation-Id',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  })
  res.end(buf)
}

function statusPage(app) {
  const d = app.describe()
  const peers = app.peers.list.length
  const conv = d.host.conversations
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>对话互通 · ${d.device.name}</title>
<style>body{margin:0;background:#0b1220;color:#e8f0ff;font:16px/1.7 -apple-system,"Segoe UI","Noto Sans SC",sans-serif;
display:flex;min-height:100vh;align-items:center;justify-content:center}.card{max-width:600px;padding:36px;border-radius:20px;
background:#131c2f;border:1px solid #24344f}h1{margin:0 0 6px;font-size:22px}.ok{color:#4ade80}.k{color:#7d93b5;font-size:14px}
code{background:#0b1220;padding:2px 6px;border-radius:6px;color:#8fdcff}</style></head><body>
<div class="card"><h1>对话互通 <span class="ok">●</span></h1>
<p class="k">${d.device.name} · ${d.device.platform} · v${d.version} · 端口 ${d.httpPort}</p>
<p>本机会话 <b>${conv}</b> 条 · 已配对设备 <b>${peers}</b> 台</p>
<p class="k">配对码</p><p><code>${d.device.code}</code></p>
<p class="k">给另一台设备填的地址</p><p><code>${d.base || '（没找到局域网地址）'}</code></p>
<p class="k">接口：<code>/bridge/info</code> <code>/v1/conversations</code> <code>/bridge/peer/:id/conversations</code></p>
</div></body></html>`
}

export function createBridge({ ctx = null, config = {}, adapter }) {
  const cfg = {
    port: safeInt(config.port ?? process.env.DSH_CONV_BRIDGE_PORT, 47800, 1, 65535),
    udpPort: safeInt(config.udpPort ?? process.env.DSH_CONV_BRIDGE_UDP, 47801, 1, 65535),
    name: String(config.name || process.env.DSH_CONV_BRIDGE_NAME || '').trim(),
    dir: dataDir(config.dir || process.env.DSH_CONV_BRIDGE_DIR),
    bind: String(config.bind || '0.0.0.0'),
    autoDiscover: config.autoDiscover !== false,
    mirrorLimit: safeInt(config.mirrorLimit, 12, 1, 40),
    requestTimeoutMs: safeInt(config.requestTimeoutMs, 15000, 2000, 120000),
  }

  const { device, file: deviceFile } = loadIdentity(cfg.dir)
  if (cfg.name) device.name = cfg.name
  const store = loadPeers(cfg.dir)
  const mirror = loadMirror(cfg.dir)

  const app = {
    plugin: PLUGIN,
    version: VERSION,
    proto: PROTO,
    device,
    peers: { list: store.list, file: store.file },
    mirror: { peers: mirror.peers, file: mirror.file },
    adapter,
    cfg,
    httpPort: cfg.port,
    server: null,
    discovery: null,
    startedAt: now(),
    lastPairFails: new Map(),

    base() {
      const ip = preferredIp()
      return ip ? `http://${ip}:${cfg.port}` : `http://127.0.0.1:${cfg.port}`
    },

    describe() {
      const diag = adapter.diag ? adapter.diag() : {}
      return {
        ok: true,
        plugin: PLUGIN,
        version: VERSION,
        proto: PROTO,
        device: { id: device.id, name: device.name, platform: device.platform, code: device.code },
        host: {
          in_dsh: !!diag.in_host,
          service: diag.service || '',
          mode: diag.mode || '',
          conversations: app.lastCount,
        },
        httpPort: cfg.port,
        udpPort: cfg.udpPort,
        base: app.base(),
      }
    },
  }

  app.lastCount = 0

  // 对端名单变了（配对 / 解除 / 同步），通知面板刷新
  const peerListeners = new Set()
  app.onPeersChanged = (fn) => { peerListeners.add(fn); return () => peerListeners.delete(fn) }
  const peersChanged = () => {
    for (const fn of peerListeners) {
      try { fn() } catch { /* 忽略 */ }
    }
  }
  app.peersChanged = peersChanged

  const refreshCount = async () => {
    try { app.lastCount = (await adapter.list()).length } catch { app.lastCount = 0 }
    return app.lastCount
  }

  // ------------------------------------------------------------ 鉴权
  const tokensOf = () => {
    const t = new Map()
    t.set(device.token, { kind: 'local', id: device.id })
    for (const p of app.peers.list) if (p.token) t.set(p.token, { kind: 'peer', id: p.id })
    return t
  }

  function auth(req, url) {
    const header = String(req.headers[SECRET_HEADER] || '')
    const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
    const given = header || bearer || url.searchParams.get('token') || ''
    if (!given) throw new HttpError(401, 'no-token', '缺少令牌')
    const hit = tokensOf().get(given)
    if (!hit) throw new HttpError(403, 'bad-token', '令牌不对')
    if (hit.kind === 'peer') {
      const p = app.peers.list.find((x) => x.id === hit.id)
      if (p) { p.lastSeen = now(); savePeers(app.peers.file, app.peers.list) }
    }
    return hit
  }

  // ------------------------------------------------------------ 对端请求
  async function peerCall(peer, pathname, { method = 'GET', body, timeoutMs } = {}) {
    if (!peer || !peer.base) throw new HttpError(400, 'no-peer-base', '这台设备没有可用地址')
    const url = String(peer.base).replace(/\/+$/, '') + pathname
    const r = await httpJson(url, {
      method,
      body,
      headers: { [SECRET_HEADER]: peer.token || '' },
      timeoutMs: timeoutMs || cfg.requestTimeoutMs,
    })
    if (!r.ok) {
      const msg = (r.json && r.json.error && r.json.error.message) || r.error || `HTTP ${r.status}`
      const code = (r.json && r.json.error && r.json.error.code) || 'peer-failed'
      throw new HttpError(502, code, `对端（${peer.name || peer.base}）没成功：${msg}`)
    }
    return r.json
  }

  function pickPeer(key) {
    const p = findPeer(app.peers.list, key)
    if (!p) throw new HttpError(404, 'no-peer', '没有这台已配对设备，先配对')
    return p
  }

  // ------------------------------------------------------------ 配对
  function pairRate(ip, ok) {
    const nowMs = now()
    const cur = app.lastPairFails.get(ip) || { count: 0, until: 0 }
    if (cur.until && cur.until > nowMs) {
      throw new HttpError(429, 'pair-locked', '配对码错太多次，等一分钟再试')
    }
    if (ok) { app.lastPairFails.delete(ip); return }
    cur.count += 1
    if (cur.count >= PAIR_MAX_FAILS) { cur.count = 0; cur.until = nowMs + PAIR_WINDOW_MS }
    app.lastPairFails.set(ip, cur)
  }

  async function pairIncoming(body, req) {
    const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '')
    const code = String(body.code || '').trim().toUpperCase()
    if (!code) throw new HttpError(400, 'no-code', '缺少配对码')
    if (code !== String(device.code).toUpperCase()) {
      pairRate(ip, false)
      throw new HttpError(403, 'bad-code', '配对码不对，看看另一台设备上显示的那个')
    }
    pairRate(ip, true)
    const d = body.device && typeof body.device === 'object' ? body.device : {}
    const id = String(d.id || '').trim()
    if (!id) throw new HttpError(400, 'no-device', '对方没报设备号')
    if (id === device.id) throw new HttpError(400, 'self', '不能和自己配对')
    const base = normalizeBase(body.base || `${ip}:${body.port || cfg.port}`, cfg.port) || `http://${ip}:${cfg.port}`
    const issued = token()
    const peer = {
      id,
      name: String(d.name || base).slice(0, 60),
      platform: String(d.platform || '').slice(0, 20),
      base,
      token: issued,
      pairedAt: now(),
      lastSeen: now(),
      direction: 'in',
    }
    upsertPeer(app.peers.list, peer)
    savePeers(app.peers.file, app.peers.list)
    peersChanged()
    log(`已接受配对：${peer.name}（${base}）`)
    return { ok: true, token: issued, device: { id: device.id, name: device.name, platform: device.platform }, base: app.base() }
  }

  async function pairOutgoing(body) {
    const base = normalizeBase(body.base, cfg.port)
    if (!base) throw new HttpError(400, 'bad-base', '对方地址填得不对，形如 192.168.1.10:47800')
    const code = String(body.code || '').trim().toUpperCase()
    if (!code) throw new HttpError(400, 'no-code', '要填对方的配对码')
    const r = await httpJson(base + '/bridge/pair', {
      method: 'POST',
      body: {
        code,
        device: { id: device.id, name: device.name, platform: device.platform },
        base: app.base(),
        port: cfg.port,
      },
      timeoutMs: cfg.requestTimeoutMs,
    })
    if (!r.ok || !r.json || !r.json.ok) {
      const msg = (r.json && r.json.error && r.json.error.message) || r.error || `HTTP ${r.status}`
      throw new HttpError(502, 'pair-failed', `连不上或对方拒绝：${msg}`)
    }
    const info = await httpJson(base + '/bridge/info', { timeoutMs: 5000 })
    const remoteDevice = (r.json.device && r.json.device.id) ? r.json.device : (info.json && info.json.device) || {}
    if (remoteDevice.id === device.id) throw new HttpError(400, 'self', '这个地址就是本机')
    const peer = {
      id: String(remoteDevice.id || base),
      name: String(remoteDevice.name || base).slice(0, 60),
      platform: String(remoteDevice.platform || '').slice(0, 20),
      base,
      token: String(r.json.token || ''),
      pairedAt: now(),
      lastSeen: now(),
      direction: 'out',
    }
    upsertPeer(app.peers.list, peer)
    savePeers(app.peers.file, app.peers.list)
    peersChanged()
    log(`已连上 ${peer.name}（${base}）`)
    return { ok: true, peer: publicPeer(peer) }
  }

  function publicPeer(p) {
    return {
      id: p.id,
      name: p.name,
      platform: p.platform,
      base: p.base,
      pairedAt: p.pairedAt || 0,
      lastSeen: p.lastSeen || 0,
      online: !!(p.lastSeen && now() - p.lastSeen < 120_000),
      mirrored: !!app.mirror.peers[p.id],
      direction: p.direction || '',
    }
  }

  // ------------------------------------------------------------ 镜像
  async function syncPeer(peer, { limit = cfg.mirrorLimit, perConv = 30 } = {}) {
    const listRes = await peerCall(peer, '/v1/conversations', { timeoutMs: cfg.requestTimeoutMs })
    const convs = Array.isArray(listRes?.conversations) ? listRes.conversations.slice(0, limit) : []
    const detailed = []
    for (const c of convs) {
      let messages = []
      try {
        const m = await peerCall(peer, `/v1/conversations/${encodeURIComponent(c.id)}/messages?limit=${perConv}`, { timeoutMs: cfg.requestTimeoutMs })
        messages = Array.isArray(m?.messages) ? m.messages : []
      } catch (e) {
        messages = []
        warn(`同步 ${peer.name} 的会话 ${c.id} 消息失败：${e.message}`)
      }
      detailed.push({ ...c, messages })
    }
    putPeerMirror(app.mirror.peers, peer, detailed)
    saveMirror(app.mirror.file, app.mirror.peers)
    peer.lastSeen = now()
    savePeers(app.peers.file, app.peers.list)
    return { ok: true, peer: publicPeer(peer), conversations: detailed.length, at: now() }
  }

  // ------------------------------------------------------------ 路由
  async function handle(req, res, url) {
    const p = url.pathname.replace(/\/+$/, '') || '/'
    const method = req.method || 'GET'

    if (method === 'OPTIONS') return sendJson(res, 204, {})

    if (p === '/' && method === 'GET') {
      const buf = Buffer.from(statusPage(app), 'utf8')
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length })
      return res.end(buf)
    }
    if (p === '/bridge/ping') return sendJson(res, 200, { ok: true, pong: now(), plugin: PLUGIN, version: VERSION })
    if (p === '/bridge/info') {
      const d = app.describe()
      if (!app.lastCount) await refreshCount().catch(() => {})
      const fresh = app.describe()
      return sendJson(res, 200, { ...fresh, pairingRequired: true, peers: app.peers.list.length })
    }
    if (p === '/bridge/pair' && method === 'POST') return sendJson(res, 200, await pairIncoming(await readBody(req), req))

    // 以下都要令牌
    auth(req, url)

    if (p === '/bridge/state') {
      await refreshCount().catch(() => {})
      const d = app.describe()
      return sendJson(res, 200, {
        ...d,
        device: { ...d.device },
        peers: app.peers.list.map(publicPeer),
        mirror: summarizeMirror(app.mirror.peers),
        adapter: adapter.diag ? adapter.diag() : {},
        startedAt: app.startedAt,
      })
    }
    if (p === '/bridge/diag') return sendJson(res, 200, { ok: true, adapter: adapter.diag ? adapter.diag() : {}, cfg: { ...cfg, dir: cfg.dir, token: undefined } })
    if (p === '/bridge/code/rotate' && method === 'POST') {
      rotateCode(deviceFile, device)
      return sendJson(res, 200, { ok: true, code: device.code })
    }
    if (p === '/bridge/peers' && method === 'GET') {
      return sendJson(res, 200, { ok: true, peers: app.peers.list.map(publicPeer) })
    }
    if (p.startsWith('/bridge/peers/') && method === 'DELETE') {
      const id = decodeURIComponent(p.slice('/bridge/peers/'.length))
      const peer = findPeer(app.peers.list, id)
      if (!peer) throw new HttpError(404, 'no-peer', '没有这台设备')
      app.peers.list = app.peers.list.filter((x) => x.id !== peer.id)
      savePeers(app.peers.file, app.peers.list)
      dropPeerMirror(app.mirror.peers, peer.id)
      saveMirror(app.mirror.file, app.mirror.peers)
      peersChanged()
      return sendJson(res, 200, { ok: true })
    }
    if (p === '/bridge/pair/remote' && method === 'POST') return sendJson(res, 200, await pairOutgoing(await readBody(req)))
    if (p === '/bridge/discover' && method === 'POST') {
      const body = await readBody(req)
      if (!app.discovery) return sendJson(res, 200, { ok: true, found: [], note: '发现服务没起来（UDP 端口被占用？）' })
      const viaUdp = await app.discovery.ask(1200)
      let found = viaUdp
      if (body.scan) found = await app.discovery.scanLan({ budgetMs: safeInt(body.budgetMs, 9000, 2000, 30000) })
      const pairedIds = new Set(app.peers.list.map((x) => x.id))
      return sendJson(res, 200, {
        ok: true,
        scanned: !!body.scan,
        found: found.map((x) => ({
          id: x.id, name: x.name, platform: x.platform, base: x.base, via: x.via,
          paired: pairedIds.has(x.id), seenAt: x.seenAt,
        })),
      })
    }
    if (p === '/bridge/mirror' && method === 'GET') {
      return sendJson(res, 200, { ok: true, peers: app.mirror.peers })
    }
    if (p === '/bridge/sync' && method === 'POST') {
      const body = await readBody(req)
      const targets = body.peerId ? [pickPeer(body.peerId)] : app.peers.list
      if (!targets.length) throw new HttpError(400, 'no-peers', '还没配对其他设备')
      const out = []
      for (const peer of targets) {
        try { out.push(await syncPeer(peer, { limit: safeInt(body.limit, cfg.mirrorLimit, 1, 40) })) }
        catch (e) { out.push({ ok: false, peer: publicPeer(peer), error: e.message }) }
      }
      return sendJson(res, 200, { ok: true, results: out })
    }

    // 本机会话
    if (p === '/v1/conversations' && method === 'GET') {
      const conversations = await adapter.list()
      app.lastCount = conversations.length
      return sendJson(res, 200, { ok: true, device: { id: device.id, name: device.name }, conversations })
    }
    const convMatch = p.match(/^\/v1\/conversations\/([^/]+)(\/messages|\/cancel)?$/)
    if (convMatch) {
      const cid = decodeURIComponent(convMatch[1])
      const sub = convMatch[2] || ''
      if (!sub && method === 'GET') {
        const c = await adapter.one(cid)
        if (!c) throw new HttpError(404, 'no-conversation', '没有这条会话')
        return sendJson(res, 200, { ok: true, conversation: c })
      }
      if (sub === '/messages' && method === 'GET') {
        const limit = safeInt(url.searchParams.get('limit'), 40, 1, 200)
        const messages = await adapter.messages(cid, { limit })
        return sendJson(res, 200, { ok: true, conversationId: cid, messages })
      }
      if (sub === '/messages' && method === 'POST') {
        const body = await readBody(req)
        const text = String(body.text || '')
        const r = await adapter.send(cid, text, { timeoutMs: safeInt(body.timeoutMs, 120000, 5000, 600000) })
        return sendJson(res, 200, { ok: true, conversationId: cid, ...r })
      }
      if (sub === '/cancel' && method === 'POST') {
        const done = await adapter.cancel(cid)
        return sendJson(res, 200, { ok: done })
      }
    }

    // 对端代理
    const peerMatch = p.match(/^\/bridge\/peer\/([^/]+)\/conversations(?:\/([^/]+)(\/messages|\/handoff))?$/)
    if (peerMatch) {
      const peer = pickPeer(decodeURIComponent(peerMatch[1]))
      const cid = peerMatch[2] ? decodeURIComponent(peerMatch[2]) : ''
      const sub = peerMatch[3] || ''
      if (!cid && method === 'GET') {
        const r = await peerCall(peer, '/v1/conversations')
        return sendJson(res, 200, { ...r, peer: publicPeer(peer) })
      }
      if (cid && !sub && method === 'GET') {
        return sendJson(res, 200, await peerCall(peer, `/v1/conversations/${encodeURIComponent(cid)}`))
      }
      if (cid && sub === '/messages' && method === 'GET') {
        const limit = safeInt(url.searchParams.get('limit'), 40, 1, 200)
        return sendJson(res, 200, await peerCall(peer, `/v1/conversations/${encodeURIComponent(cid)}/messages?limit=${limit}`))
      }
      if (cid && sub === '/messages' && method === 'POST') {
        const body = await readBody(req)
        const r = await peerCall(peer, `/v1/conversations/${encodeURIComponent(cid)}/messages`, {
          method: 'POST',
          body: { text: String(body.text || ''), timeoutMs: safeInt(body.timeoutMs, 120000, 5000, 600000) },
          timeoutMs: Math.min(600000, safeInt(body.timeoutMs, 120000, 5000, 600000) + 15000),
        })
        return sendJson(res, 200, { ...r, viaPeer: publicPeer(peer) })
      }
      if (cid && sub === '/handoff' && method === 'POST') {
        const limit = safeInt(url.searchParams.get('limit'), 60, 1, 200)
        const detail = await peerCall(peer, `/v1/conversations/${encodeURIComponent(cid)}/messages?limit=${limit}`)
        const conv = await peerCall(peer, `/v1/conversations/${encodeURIComponent(cid)}`).catch(() => null)
        const messages = Array.isArray(detail?.messages) ? detail.messages : []
        const transcript = messages
          .map((m) => `${m.role === 'user' ? '我' : '助手'}：${clip(m.text, 1200)}`)
          .join('\n\n')
        const made = await adapter.handoff({
          title: conv?.conversation?.title || '',
          transcript,
          note: `这段对话原本在「${peer.name}」上（${peer.platform || '另一台设备'}）。`,
        })
        return sendJson(res, 200, { ok: true, ...made, fromPeer: publicPeer(peer), sourceConversationId: cid })
      }
    }

    throw new HttpError(404, 'no-route', `没有这个接口：${method} ${p}`)
  }

  function errorBody(e) {
    const known = e instanceof HttpError
    const code = e && e.code ? String(e.code) : (known ? 'error' : 'internal')
    const status = known ? e.status : (e instanceof BridgeError ? 400 : 500)
    const body = {
      ok: false,
      error: {
        code,
        message: (e && e.message) || '出错了',
        ...(e && e.hint ? { hint: e.hint } : {}),
        ...(e && e.candidates ? { candidates: e.candidates } : {}),
      },
    }
    if (!known && !(e instanceof BridgeError)) warn('请求处理失败：' + ((e && e.stack) || e))
    return { status, body }
  }

  // start 可能被调两次（宿主 apply 里一次、独立模式又一次），
  // 用同一个 promise 兜住，别去抢同一个端口。
  let starting = null
  function start() {
    if (app.server) return Promise.resolve(app)
    if (starting) return starting
    starting = boot().finally(() => { starting = null })
    return starting
  }

  async function boot() {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://x')
      handle(req, res, url).catch((e) => {
        const { status, body } = errorBody(e)
        try { sendJson(res, status, body) } catch { /* 忽略 */ }
      })
    })
    server.on('clientError', (err, socket) => {
      try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n') } catch { /* 忽略 */ }
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(cfg.port, cfg.bind, () => { server.off('error', reject); resolve() })
    })
    app.server = server
    log(`HTTP 已开在 ${cfg.bind}:${cfg.port}（${device.name} · ${device.platform}）`)

    if (cfg.autoDiscover) {
      app.discovery = createDiscovery({
        httpPort: cfg.port,
        udpPort: cfg.udpPort,
        describe: () => app.describe(),
        onSeen: () => {},
      })
      app.discovery.start()
    }

    // 启动时把会话数读一次，状态页直接有数
    refreshCount().catch(() => {})
    return app
  }

  async function close() {
    if (app.discovery) { app.discovery.stop(); app.discovery = null }
    if (app.server) {
      const s = app.server
      app.server = null
      await new Promise((resolve) => { try { s.close(() => resolve()) } catch { resolve() } })
    }
  }

  app.start = start
  app.close = close
  app.syncPeer = syncPeer
  app.pickPeer = pickPeer
  app.peerCall = peerCall
  app.publicPeer = publicPeer
  app.refreshCount = refreshCount
  app.pairRemote = pairOutgoing
  app.deviceFile = deviceFile
  app.rotateCode = () => rotateCode(deviceFile, device)
  return app
}
