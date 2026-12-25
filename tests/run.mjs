// 自测：起两台「假宿主」，真跑一遍互通全流程。
//
// 覆盖：配对、列会话、读记录、跨端续聊（话发到对面执行）、镜像同步、
// 搬到本机新建会话、鉴权与错码、面板渲染、工具定义。
// 不依赖 dsh 本体，也不需要网络；node tests/run.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAdapter } from '../lib/adapter.js'
import { createBridge } from '../lib/server.js'
import { registerPanels } from '../lib/panel.js'
import { registerTools } from '../lib/tools.js'
import { normalizeBase, sleep } from '../lib/util.js'

let passed = 0
function ok(name, cond, extra = '') {
  if (!cond) {
    console.error(`✗ ${name} ${extra}`)
    process.exitCode = 1
    throw new Error(name)
  }
  passed += 1
  console.log(`✓ ${name}`)
}

// ---------------------------------------------------------------- 假宿主
function makeHost(label) {
  let n = 0
  const sessions = new Map()
  const registry = new Map()

  const stateOf = (s) => ({ cursor: s.cursor, active: true, running: s.running, queue: [], pendingInput: [] })

  const push = (s, role, text, { turn, rpcId } = {}) => {
    s.cursor += 1
    const type = role === 'user' ? 'user/message' : 'assistant/message'
    const data = { turn, message: { role, content: [{ type: 'text', text }] } }
    if (rpcId) data.source = { rpcId }
    s.records.push({ type: 'event', event: { type, seq: s.cursor, time: Date.now(), data } })
  }

  const make = (title) => {
    n += 1
    const s = { id: `${label}-${n}`, title, time: Date.now() - n * 1000, cursor: 0, turn: 0, running: false, records: [] }
    sessions.set(s.id, s)
    return s
  }

  const a = make('整理下载目录')
  push(a, 'user', '把下载目录里最大的 5 个文件列出来', { turn: 1 })
  push(a, 'assistant', '最大的 5 个是：a.zip、b.mp4、c.iso、d.pdf、e.apk', { turn: 1 })
  push(a, 'user', '<system-reminder>\n工作目录 /tmp，权限 workspace-write\n</system-reminder>', { turn: 2 })
  const b = make('看这张截图')
  push(b, 'user', '这条怎么回', { turn: 1 })

  const controller = {
    async list() {
      return {
        items: [...sessions.values()].map((s) => ({
          sessionId: s.id,
          updatedAt: s.time + s.cursor,
          running: s.running,
          blank: false,
          projections: { kind: 'cached', asOfSeq: s.cursor, values: { title: s.title } },
        })),
      }
    },
    async events({ address, maxMessages }) {
      const s = sessions.get(address.sessionId)
      if (!s) throw Object.assign(new Error('session/not-found'), { code: 'session/not-found' })
      return { records: s.records.slice(-(maxMessages || 40)), hasMore: false, cursor: s.cursor }
    },
    async state({ sessionId }) { return stateOf(sessions.get(sessionId)) },
    async prompt(req) {
      const s = sessions.get(req.sessionId)
      if (!s) throw new Error('session/not-found')
      s.turn += 1
      const turn = s.turn
      const text = (req.content || []).map((c) => c.text || '').join('')
      push(s, 'user', text, { turn, rpcId: req.requestId })
      s.running = true
      setTimeout(() => {
        push(s, 'assistant', `【${label}】收到：${text}`, { turn })
        s.running = false
      }, 60)
      return { accepted: true }
    },
    async wait({ sessionId, timeoutMs = 1000, afterSeq = 0 }) {
      const s = sessions.get(sessionId)
      const deadline = Date.now() + Math.min(timeoutMs, 3000)
      while (Date.now() < deadline) {
        if (!s.running) {
          const records = s.records.filter((r) => r.event.seq > afterSeq)
          return { reason: 'idle', state: stateOf(s), output: { records, truncated: false } }
        }
        await sleep(15)
      }
      return { reason: 'timeout', state: stateOf(s), output: { records: [], truncated: false } }
    },
    async create() {
      const s = make('搬过来的对话')
      return { sessionId: s.id }
    },
    async cancel() { return {} },
  }

  const panelPages = new Map()
  const panelService = {
    page(def) {
      const handle = {
        id: def.id,
        def,
        refresh() {},
        dispose() { panelPages.delete(def.id) },
      }
      panelPages.set(def.id, handle)
      return handle
    },
  }

  const ctx = {
    sessionController: controller,
    tools: {
      register(def) { registry.set(def.name, def); return () => registry.delete(def.name) },
      get(name) { return registry.get(name) },
    },
    inject(names, cb) { if (names.includes('androidPanel')) cb({ androidPanel: panelService }) },
    effect() {},
    on() {},
  }

  return { ctx, sessions, registry, panelPages, controller }
}

// ---------------------------------------------------------------- HTTP 小工具
async function call(base, p, { method = 'GET', body, token } = {}) {
  const headers = {}
  if (token) headers['X-Bridge-Token'] = token
  let res
  try {
    res = await fetch(base + p, {
      method,
      headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    })
  } catch (e) {
    return { status: 0, json: null, error: e.message }
  }
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* 可能是 HTML */ }
  return { status: res.status, json, text }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conv-bridge-test-'))
const dirA = path.join(tmp, 'a')
const dirB = path.join(tmp, 'b')

// ---------------------------------------------------------------- 单元：地址规整
ok('地址规整：补协议与端口', normalizeBase('192.168.1.10', 47800) === 'http://192.168.1.10:47800')
ok('地址规整：去掉 /v1', normalizeBase('http://10.0.0.2:47800/v1', 47800) === 'http://10.0.0.2:47800')
ok('地址规整：空输入', normalizeBase('', 47800) === '')

// ---------------------------------------------------------------- 起两台
const hostA = makeHost('电脑')
const hostB = makeHost('手机')

const appA = createBridge({
  ctx: hostA.ctx, config: { port: 47800, udpPort: 47801, dir: dirA, name: '测试电脑', autoDiscover: false },
  adapter: createAdapter({ ctx: hostA.ctx }),
})
const appB = createBridge({
  ctx: hostB.ctx, config: { port: 47810, udpPort: 47811, dir: dirB, name: '测试手机', autoDiscover: false },
  adapter: createAdapter({ ctx: hostB.ctx }),
})

await appA.start()
await appB.start()
const baseA = 'http://127.0.0.1:47800'
const baseB = 'http://127.0.0.1:47810'
const tokenA = appA.device.token
const tokenB = appB.device.token

registerPanels({ ctx: hostA.ctx, app: appA })
registerPanels({ ctx: hostB.ctx, app: appB })
const toolsA = registerTools({ ctx: hostA.ctx, app: appA })

// ---------------------------------------------------------------- 基本接口
const info = await call(baseA, '/bridge/info')
ok('/bridge/info 不需要令牌', info.status === 200 && info.json.ok === true)
ok('info 带设备号与配对数', !!info.json.device.id && info.json.peers === 0)
ok('info 不泄露令牌', !JSON.stringify(info.json).includes(tokenA))

const noAuth = await call(baseA, '/bridge/peers')
ok('无令牌 → 401', noAuth.status === 401 && noAuth.json.error.code === 'no-token')
const badAuth = await call(baseA, '/bridge/peers', { token: 'nope' })
ok('错令牌 → 403', badAuth.status === 403)

const stateA = await call(baseA, '/bridge/state', { token: tokenA })
ok('本机状态：接上了宿主会话服务', stateA.json.adapter.in_host === true && stateA.json.adapter.service === 'sessionController')
ok('本机会话数 2', stateA.json.host.conversations === 2, JSON.stringify(stateA.json.host))

const convA = await call(baseA, '/v1/conversations', { token: tokenA })
ok('列本机会话带标题', convA.json.conversations.length === 2 && convA.json.conversations.every((c) => c.title))
const cidA = convA.json.conversations[0].id
const msgA = await call(baseA, `/v1/conversations/${encodeURIComponent(cidA)}/messages?limit=10`, { token: tokenA })
ok('读本机记录：user/assistant 都归一化', msgA.json.messages.length === 2 && msgA.json.messages[0].role === 'user')
ok('系统注入的 system-reminder 被滤掉', !JSON.stringify(msgA.json.messages).includes('system-reminder'))

// ---------------------------------------------------------------- 配对
const wrongCode = await call(baseA, '/bridge/pair/remote', {
  method: 'POST', token: tokenA, body: { base: '127.0.0.1:47810', code: 'ZZZZZZ' },
})
ok('错配对码被拒', wrongCode.status === 502 || wrongCode.status === 403, `status=${wrongCode.status}`)

const paired = await call(baseA, '/bridge/pair/remote', {
  method: 'POST', token: tokenA, body: { base: '127.0.0.1:47810', code: appB.device.code },
})
ok('配对成功', paired.status === 200 && paired.json.ok === true && !!paired.json.peer.id, JSON.stringify(paired.json))
ok('对方也记下了我们（双向配对）', appB.peers.list.length === 1 && appB.peers.list[0].id === appA.device.id)

const peersA = await call(baseA, '/bridge/peers', { token: tokenA })
ok('对端在线', peersA.json.peers.length === 1 && peersA.json.peers[0].online === true)

const remoteConvs = await call(baseA, `/bridge/peer/${encodeURIComponent(appB.device.id)}/conversations`, { token: tokenA })
ok('看得到手机上的会话', remoteConvs.status === 200 && remoteConvs.json.conversations.length === 2)
const remoteCid = remoteConvs.json.conversations.find((c) => /截图/.test(c.title)).id

const remoteMsgs = await call(baseA, `/bridge/peer/${encodeURIComponent(appB.device.id)}/conversations/${encodeURIComponent(remoteCid)}/messages?limit=10`, { token: tokenA })
ok('看得到手机上那条会话的记录', remoteMsgs.json.messages.length >= 1 && remoteMsgs.json.messages[0].text.includes('怎么回'))

// ---------------------------------------------------------------- 跨端续聊
const sent = await call(baseA, `/bridge/peer/${encodeURIComponent(appB.device.id)}/conversations/${encodeURIComponent(remoteCid)}/messages`, {
  method: 'POST', token: tokenA, body: { text: '就说我在忙，晚点回', timeoutMs: 8000 },
})
ok('跨端续聊拿到回答', sent.status === 200 && sent.json.ok === true && /收到：就说我在忙/.test(sent.json.reply || ''), JSON.stringify(sent.json).slice(0, 300))
ok('话进了对方的会话里（不是本地假写）', hostB.sessions.get(remoteCid).records.some((r) => r.event.type === 'user/message' && String(r.event.data.message.content[0].text).includes('晚点回')))
ok('本机没有伪造这条记录', !hostA.sessions.get(remoteCid))

// ---------------------------------------------------------------- 镜像
const sync = await call(baseA, '/bridge/sync', { method: 'POST', token: tokenA, body: { peerId: appB.device.id, limit: 5 } })
ok('镜像同步成功', sync.status === 200 && sync.json.results[0].ok === true && sync.json.results[0].conversations === 2)
const mirror = await call(baseA, '/bridge/mirror', { token: tokenA })
const mirrored = mirror.json.peers[appB.device.id]
ok('镜像里带最近消息', mirrored && mirrored.conversations.length === 2 && mirrored.conversations.some((c) => c.messages.length > 0))
ok('镜像落盘了', fs.existsSync(path.join(dirA, 'mirror.json')))

// ---------------------------------------------------------------- 搬到本机
const handoff = await call(baseA, `/bridge/peer/${encodeURIComponent(appB.device.id)}/conversations/${encodeURIComponent(remoteCid)}/handoff`, {
  method: 'POST', token: tokenA,
})
ok('搬到本机：新建了一条会话', handoff.status === 200 && handoff.json.ok === true && !!handoff.json.sessionId)
const newSid = handoff.json.sessionId
const newMsgs = await call(baseA, `/v1/conversations/${encodeURIComponent(newSid)}/messages?limit=10`, { token: tokenA })
ok('新会话把上下文带过来了', newMsgs.json.messages.some((m) => m.role === 'user' && m.text.includes('原会话标题')))

// ---------------------------------------------------------------- 断线退化
appB.server.close()
await sleep(120)
const offline = await call(baseA, `/bridge/peer/${encodeURIComponent(appB.device.id)}/conversations`, { token: tokenA })
ok('对方下线 → 明确报错而不是假装成功', offline.status === 502 && offline.json.ok === false, `status=${offline.status}`)
const mirrorAfter = await call(baseA, '/bridge/mirror', { token: tokenA })
ok('下线后镜像还在', !!mirrorAfter.json.peers[appB.device.id])

// ---------------------------------------------------------------- 面板
const pagesA = hostA.panelPages
ok('面板注册了主页面', pagesA.has('status'))
const mainTree = await pagesA.get('status').def.render({ locale: 'zh-CN' })
ok('主页面是 Column', mainTree.type === 'Column' && Array.isArray(mainTree.children))
const flat = JSON.stringify(mainTree)
ok('主页面带配对码', flat.includes(appA.device.code))
ok('主页面带对端设备', flat.includes('测试手机'))
ok('主页面带已配对状态', flat.includes('已配对'))
const peerPageId = [...pagesA.keys()].find((k) => k.startsWith('peer_'))
ok('为对端注册了会话页', !!peerPageId, String([...pagesA.keys()]))
const peerTree = await pagesA.get(peerPageId).def.render({ locale: 'zh-CN' })
ok('对端页是 Column 且有会话卡片', peerTree.type === 'Column' && JSON.stringify(peerTree).includes('会话'))
const refused = await pagesA.get('status').def.action({ event: 'pair' })
ok('面板空地址配对给出中文提示', refused && refused.error && refused.error.includes('地址'))

// 单条会话页：在线时用实时接口，离线时退到镜像
const peerHandle = pagesA.get(peerPageId)
await peerHandle.def.action({ event: 'open|' + remoteCid })
const threadTree = await peerHandle.def.render({ locale: 'zh-CN' })
const threadFlat = JSON.stringify(threadTree)
ok('单条会话页拿得到记录（离线走镜像）', threadFlat.includes('怎么回'))
ok('单条会话页有输入框和发送按钮', threadFlat.includes('发送并等回答') && threadFlat.includes('搬到本机接着聊'))
ok('离线时如实说明是镜像', threadFlat.includes('镜像') || threadFlat.includes('连不上'))

// 面板树按协议校验：类型白名单、节点数、深度、单条文本长度
const ALLOWED = new Set(['Column', 'Row', 'Card', 'Text', 'Markdown', 'Image', 'ListItem', 'Switch', 'Input', 'Choice', 'Button', 'Progress'])
function checkTree(tree, name) {
  let nodes = 0
  let depth = 0
  const walk = (n, d) => {
    assert.ok(n && typeof n === 'object' && ALLOWED.has(n.type), `${name}: 非法节点 ${n && n.type}`)
    nodes += 1
    depth = Math.max(depth, d)
    assert.ok(d <= 16, `${name}: 层级超过 16`)
    if (typeof n.text === 'string') assert.ok(n.text.length <= 8192, `${name}: 文本超长`)
    for (const c of n.children || []) walk(c, d + 1)
  }
  walk(tree, 0)
  assert.ok(nodes <= 512, `${name}: 节点 ${nodes} 超过 512`)
  return { nodes, depth }
}
const m1 = checkTree(mainTree, '主页面')
const m2 = checkTree(peerTree, '对端页')
const m3 = checkTree(threadTree, '会话页')
ok('面板树符合协议（节点/深度/类型）', m1.nodes > 5 && m2.nodes > 3 && m3.nodes > 3, JSON.stringify([m1, m2, m3]))

// ---------------------------------------------------------------- 工具
ok('注册了 6 个 bridge_* 工具', toolsA === 6, String(toolsA))
const peersTool = await hostA.registry.get('bridge_peers').execute({})
ok('bridge_peers 返回对端', Array.isArray(peersTool.peers) && peersTool.peers.length === 1)
const convTool = await hostA.registry.get('bridge_conversations').execute({})
ok('bridge_conversations 无参 → 本机会话', convTool.conversations.length >= 2, String(convTool.conversations.length))
const readTool = await hostA.registry.get('bridge_read').execute({ conversationId: cidA, limit: 5 })
ok('bridge_read 读得到记录', readTool.messages.length === 2)
const sendTool = await hostA.registry.get('bridge_send').execute({ conversationId: cidA, text: '整理好了吗', timeoutSeconds: 8 })
ok('bridge_send 在本机会话里跑通', /收到：整理好了吗/.test(sendTool.reply || ''))

// ---------------------------------------------------------------- 收回
await appA.close()
await appB.close().catch(() => {})
fs.rmSync(tmp, { recursive: true, force: true })

console.log(`\n全部通过：${passed} 项`)
if (process.exitCode) process.exit(process.exitCode)
