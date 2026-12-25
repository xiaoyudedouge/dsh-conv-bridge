// 给模型用的几个工具：装了插件之后，模型自己就能摸到另一台设备的对话。
//
// 例：在电脑上跟 DSH 说「看看手机上刚才那条对话说到哪了，接着做」，
// 模型会调 bridge_conversations / bridge_read / bridge_send，活还是在那台机器上干。
//
// 工具注册是可选能力：宿主没有 ctx.tools 或签名不一样时整段跳过，不影响 HTTP 接口。
import { clip, log } from './util.js'

function textResult(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

const PEER_ARG = {
  type: 'string',
  description: 'Paired device id or name. Omit to use this device.',
}

export function registerTools({ ctx, app }) {
  const tools = ctx && ctx.tools
  if (!tools || typeof tools.register !== 'function') return 0

  const defs = [
    {
      name: 'bridge_peers',
      description: 'List devices paired with this DSH over the LAN (Windows ↔ Android), their platform, address and online state. Read-only.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      timeoutMs: 15000,
      run: async () => ({
        thisDevice: app.describe().device,
        peers: app.peers.list.map(app.publicPeer),
        mirror: Object.values(app.mirror.peers).map((p) => ({ id: p.id, name: p.name, conversations: (p.conversations || []).length, updatedAt: p.updatedAt })),
      }),
    },
    {
      name: 'bridge_conversations',
      description: 'List conversations. Without peer: this device\'s own DSH sessions. With peer: the conversations that exist on the paired device. Read-only.',
      parameters: {
        type: 'object',
        properties: { peer: PEER_ARG },
        additionalProperties: false,
      },
      timeoutMs: 30000,
      run: async ({ peer }) => {
        if (!peer) return { device: app.describe().device, conversations: await app.adapter.list() }
        const p = app.pickPeer(peer)
        const r = await app.peerCall(p, '/v1/conversations')
        return { peer: app.publicPeer(p), conversations: r.conversations || [] }
      },
    },
    {
      name: 'bridge_read',
      description: 'Read the recent messages of one conversation, either on this device (no peer) or on a paired device (with peer). Read-only.',
      parameters: {
        type: 'object',
        properties: {
          conversationId: { type: 'string', description: 'Session / conversation id.' },
          peer: PEER_ARG,
          limit: { type: 'number', description: 'How many recent messages, 1-100. Default 30.' },
        },
        required: ['conversationId'],
        additionalProperties: false,
      },
      timeoutMs: 30000,
      run: async ({ conversationId, peer, limit }) => {
        const n = Math.min(100, Math.max(1, Number(limit) || 30))
        if (!peer) {
          return {
            conversationId: String(conversationId),
            conversation: await app.adapter.one(conversationId),
            messages: await app.adapter.messages(conversationId, { limit: n }),
          }
        }
        const p = app.pickPeer(peer)
        const r = await app.peerCall(p, `/v1/conversations/${encodeURIComponent(conversationId)}/messages?limit=${n}`, { timeoutMs: 20000 })
        return { peer: app.publicPeer(p), ...r }
      },
    },
    {
      name: 'bridge_send',
      description: 'Send a message into an existing conversation and wait for the turn to finish. Runs on the device that owns the conversation (a peer\'s DSH executes it with its own tools and files). Returns the assistant reply.',
      parameters: {
        type: 'object',
        properties: {
          conversationId: { type: 'string', description: 'Session / conversation id that already exists.' },
          text: { type: 'string', description: 'What to say to that conversation.' },
          peer: PEER_ARG,
          timeoutSeconds: { type: 'number', description: 'How long to wait for the reply, 5-300. Default 120.' },
        },
        required: ['conversationId', 'text'],
        additionalProperties: false,
      },
      timeoutMs: 330000,
      run: async ({ conversationId, text, peer, timeoutSeconds }) => {
        const ms = Math.min(300000, Math.max(5000, (Number(timeoutSeconds) || 120) * 1000))
        if (!peer) {
          const r = await app.adapter.send(conversationId, String(text || ''), { timeoutMs: ms })
          return { conversationId: String(conversationId), ...r }
        }
        const p = app.pickPeer(peer)
        const r = await app.peerCall(p, `/v1/conversations/${encodeURIComponent(conversationId)}/messages`, {
          method: 'POST',
          body: { text: String(text || ''), timeoutMs: ms },
          timeoutMs: ms + 20000,
        })
        return { peer: app.publicPeer(p), ...r }
      },
    },
    {
      name: 'bridge_handoff',
      description: 'Copy a conversation from a paired device into a NEW local conversation here (transcript included) so work continues on this machine. Returns the new conversation id.',
      parameters: {
        type: 'object',
        properties: {
          conversationId: { type: 'string', description: 'Conversation id on the peer.' },
          peer: { type: 'string', description: 'Paired device id or name.' },
          limit: { type: 'number', description: 'How many messages to carry over, default 60.' },
        },
        required: ['conversationId', 'peer'],
        additionalProperties: false,
      },
      timeoutMs: 60000,
      run: async ({ conversationId, peer, limit }) => {
        const p = app.pickPeer(peer)
        const n = Math.min(200, Math.max(5, Number(limit) || 60))
        const r = await app.peerCall(p, `/v1/conversations/${encodeURIComponent(conversationId)}/messages?limit=${n}`, { timeoutMs: 20000 })
        const conv = await app.peerCall(p, `/v1/conversations/${encodeURIComponent(conversationId)}`).catch(() => null)
        const messages = Array.isArray(r?.messages) ? r.messages : []
        const transcript = messages.map((m) => `${m.role === 'user' ? '我' : '助手'}：${clip(m.text, 1200)}`).join('\n\n')
        const made = await app.adapter.handoff({
          title: conv?.conversation?.title || '',
          transcript,
          note: `这段对话原本在「${p.name}」上。`,
        })
        return { peer: app.publicPeer(p), source: String(conversationId), ...made }
      },
    },
    {
      name: 'bridge_sync',
      description: 'Pull the paired device\'s conversation list and recent messages into a read-only local mirror (for browsing offline). Does not modify the peer.',
      parameters: {
        type: 'object',
        properties: {
          peer: { type: 'string', description: 'Paired device id or name. Omit to sync all.' },
          limit: { type: 'number', description: 'Conversations per device, default 12.' },
        },
        additionalProperties: false,
      },
      timeoutMs: 90000,
      run: async ({ peer, limit }) => {
        const targets = peer ? [app.pickPeer(peer)] : app.peers.list
        if (!targets.length) throw new Error('还没有配对的设备')
        const out = []
        for (const p of targets) {
          try {
            const r = await app.syncPeer(p, { limit: Math.min(40, Math.max(1, Number(limit) || 12)) })
            out.push({ peer: p.name, ok: true, conversations: r.conversations })
          } catch (e) {
            out.push({ peer: p.name, ok: false, error: e.message })
          }
        }
        return { results: out }
      },
    },
  ]

  let count = 0
  for (const d of defs) {
    if (typeof tools.get === 'function' && tools.get(d.name) !== undefined) continue
    const definition = {
      name: d.name,
      description: d.description,
      parameters: d.parameters,
      timeoutMs: d.timeoutMs,
      isConcurrencySafe: () => true,
      output: { schema: {}, render: (_args, value) => textResult(value) },
      async execute(args) {
        try {
          return await d.run(args || {})
        } catch (e) {
          throw new Error(`[${e.code || 'bridge-error'}] ${e.message}${e.hint ? `\n${e.hint}` : ''}`)
        }
      },
    }
    try {
      tools.register(definition)
      count += 1
    } catch (e) {
      log(`注册工具 ${d.name} 失败：${e && e.message}`)
    }
  }
  if (count) log(`已注册 ${count} 个 bridge_* 工具`)
  return count
}
