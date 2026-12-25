// 设备身份与「已配对设备」名单。
//
// 三样东西分开存：
//   设备身份（device.json）：本机 id / 名字 / 平台，配对码和令牌都在这里。
//   对端名单（peers.json）：对方 id、名字、地址、对方发给我们用的令牌。
//   镜像（mirror.json）：对方会话的只读副本，见 store.js。
import path from 'node:path'
import {
  dataDir, ensureDir, hostName, hostPlatform, pairingCode, randomId, readJson, token, writeJson, now,
} from './util.js'

/** 本机身份。第一次启动时生成，之后一直复用（配对过的设备不会因为重启失效）。 */
export function loadIdentity(dir) {
  const file = path.join(ensureDir(dir), 'device.json')
  const cur = readJson(file, null)
  const dev = cur && typeof cur === 'object' ? cur : {}
  let dirty = false
  if (!dev.id) { dev.id = 'cb-' + randomId(4); dirty = true }
  if (!dev.name) { dev.name = hostName(); dirty = true }
  if (!dev.platform) { dev.platform = hostPlatform(); dirty = true }
  if (!dev.token) { dev.token = token(); dirty = true }
  if (!dev.code) { dev.code = pairingCode(); dirty = true }
  if (!dev.createdAt) { dev.createdAt = now(); dirty = true }
  if (dirty) writeJson(file, dev)
  return { device: dev, file }
}

export function saveIdentity(file, device) {
  writeJson(file, device)
}

export function rotateCode(file, device) {
  device.code = pairingCode()
  writeJson(file, device)
  return device.code
}

/** 对端名单。令牌是对方签发给我们的，用来调对方接口。 */
export function loadPeers(dir) {
  const file = path.join(ensureDir(dir), 'peers.json')
  const data = readJson(file, null)
  const list = data && Array.isArray(data.peers) ? data.peers : []
  return { file, list: list.filter((p) => p && p.id) }
}

export function savePeers(file, list) {
  writeJson(file, { peers: list })
}

/** 按 id 或地址找一个对端；地址比较时忽略 http:// 和末尾斜杠。 */
export function findPeer(list, key) {
  const k = String(key || '').trim()
  if (!k) return null
  const bare = k.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  return list.find((p) => p.id === k)
    || list.find((p) => String(p.base || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '') === bare)
    || list.find((p) => String(p.name || '') === k)
    || null
}

export function upsertPeer(list, peer) {
  const i = list.findIndex((p) => p.id === peer.id)
  if (i >= 0) list[i] = { ...list[i], ...peer }
  else list.push(peer)
  return list
}

export { dataDir }
