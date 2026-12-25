// 局域网里找同类插件：先 UDP 广播问一声，广播被路由器拦了再退到同网段扫端口。
//
// 只在用户点「扫描」时全量扫；UDP 是常驻的，收到问询就回一句自己的名字，
// 这样对面点扫描时能立刻看到本机，不需要两边同时点。
import dgram from 'node:dgram'
import net from 'node:net'
import { localIps, log, normalizeBase, now, warn } from './util.js'

export const MAGIC = 'DSH-CONV-BRIDGE'

export function createDiscovery({ httpPort, udpPort, describe, onSeen }) {
  const found = new Map()
  let socket = null
  let closed = false

  const remember = (entry) => {
    if (!entry || !entry.id) return
    const prev = found.get(entry.id) || {}
    const merged = { ...prev, ...entry, seenAt: now() }
    found.set(entry.id, merged)
    try { onSeen && onSeen(merged) } catch { /* 忽略 */ }
  }

  function start() {
    if (socket || closed) return
    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
    } catch (e) {
      warn('UDP 建不起来：' + (e && e.message))
      return
    }
    socket.on('error', (e) => {
      warn('UDP 出错：' + (e && e.message))
      try { socket.close() } catch { /* 忽略 */ }
      socket = null
    })
    socket.on('message', (buf, rinfo) => {
      let msg = null
      try { msg = JSON.parse(buf.toString('utf8')) } catch { return }
      if (!msg || msg.magic !== MAGIC) return
      if (msg.self && msg.self === describe().device.id) return
      if (msg.type === 'who') {
        if (msg.self && msg.self === describe().device.id) return
        reply(rinfo)
      } else if (msg.type === 'hello') {
        remember({
          id: msg.id,
          name: msg.name,
          platform: msg.platform,
          port: msg.port || httpPort,
          base: normalizeBase(msg.base || `${rinfo.address}:${msg.port || httpPort}`, httpPort),
          address: rinfo.address,
          via: 'udp',
        })
      }
    })
    socket.bind(udpPort, () => {
      try { socket.setBroadcast(true) } catch { /* 忽略 */ }
      log(`UDP 发现已开在 ${udpPort}`)
    })
  }

  function reply(rinfo) {
    if (!socket) return
    const d = describe()
    const payload = Buffer.from(JSON.stringify({
      magic: MAGIC,
      type: 'hello',
      id: d.device.id,
      name: d.device.name,
      platform: d.device.platform,
      port: d.httpPort || httpPort,
      version: d.version,
    }))
    try { socket.send(payload, rinfo.port, rinfo.address) } catch { /* 忽略 */ }
  }

  /** 广播一声「有人在吗」，等 1.5 秒收回复。 */
  function ask(waitMs = 1500) {
    if (!socket) start()
    const d = describe()
    const payload = Buffer.from(JSON.stringify({
      magic: MAGIC, type: 'who', self: d.device.id, name: d.device.name, platform: d.device.platform,
    }))
    const targets = new Set(['255.255.255.255'])
    for (const ip of localIps()) {
      const parts = ip.address.split('.')
      const mask = (ip.netmask || '255.255.255.0').split('.').map(Number)
      const addr = parts.map(Number)
      const bcast = addr.map((n, i) => (n & mask[i]) | (~mask[i] & 255))
      targets.add(bcast.join('.'))
    }
    for (const t of targets) {
      try { socket.send(payload, udpPort, t) } catch { /* 忽略 */ }
    }
    return new Promise((resolve) => setTimeout(() => resolve([...found.values()]), waitMs))
  }

  function tcpProbe(host, port, timeoutMs = 400) {
    return new Promise((resolve) => {
      const s = net.connect({ host, port })
      let done = false
      const finish = (ok) => {
        if (done) return
        done = true
        try { s.destroy() } catch { /* 忽略 */ }
        resolve(ok)
      }
      s.setTimeout(timeoutMs, () => finish(false))
      s.once('connect', () => finish(true))
      s.once('error', () => finish(false))
    })
  }

  async function fetchInfo(base) {
    try {
      const r = await fetch(base + '/bridge/info', { signal: AbortSignal.timeout(1500) })
      if (!r.ok) return null
      const j = await r.json()
      if (!j || !j.ok || !j.device || !j.device.id) return null
      return j
    } catch {
      return null
    }
  }

  /** 同网段扫端口。只在用户手动点「扫描」时跑，默认并发 32。 */
  async function scanLan({ concurrency = 32, budgetMs = 9000 } = {}) {
    const self = describe().device.id
    const ips = localIps()
    const hosts = []
    for (const ip of ips) {
      if (/^169\.254\./.test(ip.address) || /^127\./.test(ip.address)) continue
      const p = ip.address.split('.')
      if (p.length !== 4) continue
      const selfLast = Number(p[3])
      for (let i = 1; i <= 254; i += 1) {
        if (i === selfLast) continue
        hosts.push(`${p[0]}.${p[1]}.${p[2]}.${i}`)
      }
    }
    const deadline = now() + budgetMs
    let idx = 0
    const workers = Array.from({ length: Math.min(concurrency, hosts.length || 1) }, async () => {
      while (idx < hosts.length && now() < deadline) {
        const host = hosts[idx++]
        const ok = await tcpProbe(host, httpPort)
        if (!ok) continue
        const info = await fetchInfo(`http://${host}:${httpPort}`)
        if (!info || info.device.id === self) continue
        remember({
          id: info.device.id,
          name: info.device.name,
          platform: info.device.platform,
          port: httpPort,
          base: `http://${host}:${httpPort}`,
          address: host,
          via: 'scan',
          dsh: info.host || null,
        })
      }
    })
    await Promise.all(workers)
    return [...found.values()]
  }

  return {
    start,
    stop() {
      closed = true
      if (socket) { try { socket.close() } catch { /* 忽略 */ } }
      socket = null
    },
    ask,
    scanLan,
    found: () => [...found.values()],
    remember,
  }
}
