// 对方会话的只读镜像。
//
// 只存「够用」的量：每个对端最多 40 条会话，每条最近 40 条消息，单条消息 2000 字。
// 目的是断网时还能翻看，以及在手机面板里一眼看到电脑上聊到哪了；
// 真正的对话仍然只存在它自己的那台机器上，镜像永远不当真源。
import path from 'node:path'
import { clip, ensureDir, now, readJson, writeJson } from './util.js'

const MAX_CONVS = 40
const MAX_MSGS = 40
const MAX_TEXT = 2000

export function loadMirror(dir) {
  const file = path.join(ensureDir(dir), 'mirror.json')
  const data = readJson(file, null)
  const peers = data && data.peers && typeof data.peers === 'object' ? data.peers : {}
  return { file, peers }
}

export function saveMirror(file, peers) {
  writeJson(file, { peers, updatedAt: now() })
}

export function putPeerMirror(mirrorPeers, peer, conversations) {
  const trimmed = (conversations || []).slice(0, MAX_CONVS).map((c) => ({
    id: String(c.id),
    title: clip(c.title || '', 120),
    time: c.time || 0,
    running: !!c.running,
    messages: (c.messages || []).slice(-MAX_MSGS).map((m) => ({
      role: m.role,
      text: clip(m.text, MAX_TEXT),
      time: m.time || 0,
    })),
  }))
  mirrorPeers[peer.id] = {
    id: peer.id,
    name: peer.name || peer.base || peer.id,
    base: peer.base || '',
    platform: peer.platform || '',
    updatedAt: now(),
    conversations: trimmed,
  }
  return mirrorPeers
}

export function dropPeerMirror(mirrorPeers, peerId) {
  delete mirrorPeers[peerId]
  return mirrorPeers
}

export function summarizeMirror(mirrorPeers) {
  return Object.values(mirrorPeers).map((p) => ({
    id: p.id,
    name: p.name,
    platform: p.platform,
    updatedAt: p.updatedAt,
    conversations: (p.conversations || []).length,
  }))
}
