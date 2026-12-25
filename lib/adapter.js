// 和「宿主里的对话」对接的那一层 —— 插件的全部价值都在这里。
//
// Windows 的 dsh 和安卓的 DSHA 内置的都是同一套 dsh，会话业务服务都叫
// ctx.sessionController，方法也一致：
//   list(request, signal)   → { items: SessionSummary[] }
//   events(request, signal) → { records: [{type:'event', event:{type,seq,time,data}}], cursor }
//   prompt(request, signal) → { accepted: true }   （把一句话放进会话）
//   wait(request, signal)   → { reason:'idle'|'input-required'|'timeout', state, output:{records} }
//   state / create / cancel
// 其中 list 行的标题在 projections.values.title 里。
//
// 老版本或别家实现没有这个服务时，退回按名字探测（session / conversations / threads…），
// 只读能力尽量保住；发消息能力没有就如实说没有，不假装成功。
import { clip, log, randomId, warn } from './util.js'

export class BridgeError extends Error {
  constructor(code, message, extra = {}) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    Object.assign(this, extra)
  }
}

const SERVICE_NAMES = [
  'sessionController', 'sessions', 'session', 'conversations', 'conversation',
  'sessionManager', 'sessionStore', 'sessionService', 'threads',
]

const KEY_RE = /session|conversation|thread|chat|history|dialog/i

function get(obj, key) {
  if (!obj) return undefined
  try { return obj[key] } catch { return undefined }
}

function textOfContent(content) {
  if (!content) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((c) => {
        if (!c) return ''
        if (typeof c === 'string') return c
        if (c.type === 'text') return String(c.text || '')
        if (c.type === 'image') return '[图片]'
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  if (typeof content === 'object' && typeof content.text === 'string') return content.text
  return ''
}

function normSummary(x) {
  if (!x || typeof x !== 'object') return null
  const id = x.sessionId || x.session_id || x.id || x.conversationId || x.threadId || x.key
  if (!id) return null
  const title = get(get(x, 'projections'), 'values')?.title
    ?? x.title ?? x.name ?? x.summary ?? x.topic ?? ''
  const time = x.updatedAt || x.updated_at || x.lastActive || x.createdAt || x.created_at || 0
  return {
    id: String(id),
    title: String(title || '').slice(0, 80),
    time: typeof time === 'number' ? time : 0,
    running: !!x.running,
    cwd: x.cwd ? String(x.cwd) : '',
    blank: !!x.blank,
  }
}

// 宿主会往会话里塞 system-reminder（工作目录、权限之类的注入），那是给模型看的，
// 不该出现在镜像、面板和另一台设备的记录里。
const NOISE_RE = /^\s*<system-reminder>/i

function msgOfEvent(ev) {
  if (!ev || typeof ev !== 'object') return null
  const type = String(ev.type || '')
  const data = ev.data && typeof ev.data === 'object' ? ev.data : {}
  const time = typeof ev.time === 'number' ? ev.time : 0
  if (type === 'user/message') {
    const text = textOfContent(data.message?.content ?? data.content ?? data.text)
    if (!text || NOISE_RE.test(text)) return null
    return { role: 'user', text, time, turn: data.turn, rpcId: data.source?.rpcId || '' }
  }
  if (type === 'assistant/message') {
    const text = textOfContent(data.message?.content ?? data.content ?? data.text)
    if (!text) return null
    return { role: 'assistant', text, time, turn: data.turn, rpcId: '' }
  }
  return null
}

/** 探测一次宿主服务，结果缓存起来；宿主热重载换了服务会自动重找。 */
export function createAdapter({ ctx = null, getCtx = null } = {}) {
  let cached = null
  let lastProbeAt = 0
  let diag = { in_host: false, service: '', mode: '', candidates: [], error: '' }
  let injected = null

  /**
   * cordis 4 里 ctx.sessionController 这种服务属性必须先 inject 才准取，
   * 直接读会抛「cannot get property … without inject」。
   * 所以由外面（index.js）用 ctx.inject(['sessionController'], …) 把服务交进来。
   */
  function attachService(obj, name = 'sessionController') {
    if (!obj) return false
    injected = { name, obj }
    const hasList = ['list', 'getAll', 'all', 'getSessions', 'getConversations', 'query'].some((m) => typeof get(obj, m) === 'function')
    const hasRead = ['events', 'page', 'history', 'messages', 'getMessages', 'read'].some((m) => typeof get(obj, m) === 'function')
    if (!hasList && !hasRead) return false
    cached = { name, obj, native: typeof get(obj, 'events') === 'function' && typeof get(obj, 'list') === 'function' }
    lastProbeAt = Date.now()
    diag = {
      in_host: true,
      service: name,
      mode: cached.native ? 'dsh-session' : 'generic',
      candidates: [name],
      error: '',
    }
    log(`已接上宿主会话服务 ${name}（${diag.mode}）`)
    return true
  }

  const context = () => {
    if (ctx) return ctx
    try { return getCtx ? getCtx() : null } catch { return null }
  }

  function locate(force = false) {
    if (injected) {
      cached = { ...(cached || {}), name: injected.name, obj: injected.obj }
      cached.native = typeof get(injected.obj, 'events') === 'function' && typeof get(injected.obj, 'list') === 'function'
      if (!diag.service) {
        diag = { ...diag, in_host: true, service: injected.name, mode: cached.native ? 'dsh-session' : 'generic' }
      }
      return cached
    }
    const c = context()
    if (!c) { diag = { ...diag, in_host: false, service: '', mode: '' }; return null }
    if (!force && cached && Date.now() - lastProbeAt < 15000) {
      const stillThere = get(c, cached.name)
      if (stillThere && stillThere === cached.obj) return cached
    }
    const tried = []
    for (const name of SERVICE_NAMES) {
      let obj = get(c, name)
      if (!obj) obj = get(get(c, 'root'), name)
      if (!obj) continue
      tried.push(name)
      const hasList = ['list', 'getAll', 'all', 'getSessions', 'getConversations', 'query'].some((m) => typeof get(obj, m) === 'function')
      const hasRead = ['events', 'page', 'history', 'messages', 'getMessages', 'read'].some((m) => typeof get(obj, m) === 'function')
      if (!hasList && !hasRead) continue
      cached = { name, obj, native: typeof get(obj, 'events') === 'function' && typeof get(obj, 'list') === 'function' }
      lastProbeAt = Date.now()
      diag = {
        ...diag,
        in_host: true,
        service: name,
        mode: cached.native ? 'dsh-session' : 'generic',
        candidates: tried,
        error: '',
      }
      log(`已接上宿主会话服务 ${name}（${diag.mode}）`)
      return cached
    }
    // 没直接命中：把上下文里跟会话有关的服务名记下来，方便排查
    const cands = []
    try {
      for (const k of Object.getOwnPropertyNames(c)) if (KEY_RE.test(k)) cands.push(k)
    } catch { /* 忽略 */ }
    diag = { in_host: true, service: '', mode: '', candidates: cands, error: '没认出会话服务' }
    return null
  }

  function requireService() {
    const s = locate()
    if (!s) throw new BridgeError('no-host-service', '插件没有接上宿主的会话服务', { candidates: diag.candidates })
    return s
  }

  const sig = (ms) => AbortSignal.timeout(ms)

  async function tryCall(fn, ...args) {
    try { return await fn(...args) } catch (e) {
      if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) throw new BridgeError('timeout', '宿主响应超时')
      throw e
    }
  }

  // 没有标题的会话（还没跑出标题 projection）用第一条用户消息兜一下，省得界面上只有 UUID
  const titleCache = new Map()
  async function fillTitles(rows) {
    const budget = Date.now() + 1500
    for (const c of rows) {
      if (c.title) continue
      const hit = titleCache.get(c.id)
      if (hit && Date.now() - hit.at < 120000) { c.title = hit.title; continue }
      if (Date.now() > budget) continue
      try {
        const msgs = await messages(c.id, { limit: 8 })
        const first = msgs.find((m) => m.role === 'user')
        const title = first ? first.text.replace(/\s+/g, ' ').trim().slice(0, 30) : ''
        titleCache.set(c.id, { at: Date.now(), title })
        if (title) c.title = title
      } catch { /* 拿不到就算了 */ }
    }
  }

  async function list() {
    const s = requireService()
    const obj = s.obj
    const attempts = []
    if (typeof get(obj, 'list') === 'function') {
      attempts.push(() => obj.list({}, sig(10000)))
      attempts.push(() => obj.list({ cursor: undefined }, sig(10000)))
    }
    for (const m of ['getAll', 'all', 'getSessions', 'getConversations', 'query']) {
      if (typeof get(obj, m) === 'function') attempts.push(() => obj[m]({}))
    }
    let lastErr = null
    for (const run of attempts) {
      try {
        const r = await tryCall(run)
        const arr = Array.isArray(r)
          ? r
          : (r && (r.items || r.data || r.list || r.sessions || r.conversations || r.values))
        if (Array.isArray(arr)) {
          const rows = arr.map(normSummary).filter(Boolean)
            // 空白会话（没标题没内容）不进互通列表，免得对面看到一堆 UUID
            .filter((c) => !(c.blank && !c.title))
            .sort((a, b) => (b.time || 0) - (a.time || 0))
          await fillTitles(rows)
          return rows
        }
      } catch (e) { lastErr = e }
    }
    if (lastErr) throw lastErr
    throw new BridgeError('list-unsupported', '这个宿主的会话服务没有可用的列表方法')
  }

  async function one(id) {
    const all = await list()
    return all.find((c) => c.id === String(id)) || null
  }

  async function messages(id, { limit = 40 } = {}) {
    const s = requireService()
    const obj = s.obj
    const max = Math.min(200, Math.max(1, Number(limit) || 40))
    const sid = String(id)
    let records = null

    if (typeof get(obj, 'events') === 'function') {
      const r = await tryCall(() => obj.events({ address: { kind: 'session', sessionId: sid }, maxMessages: max }, sig(15000)))
      records = r && r.records
    } else if (typeof get(obj, 'page') === 'function') {
      const r = await tryCall(() => obj.page({ address: { kind: 'session', sessionId: sid }, maxMessages: max }, sig(15000)))
      records = r && r.records
    } else {
      for (const m of ['messages', 'getMessages', 'history', 'read']) {
        if (typeof get(obj, m) !== 'function') continue
        const r = await tryCall(() => obj[m](sid, { limit: max }))
        const arr = Array.isArray(r) ? r : (r && (r.records || r.items || r.messages))
        if (Array.isArray(arr)) { records = arr; break }
      }
    }
    if (!Array.isArray(records)) return []
    const out = []
    for (const rec of records) {
      const ev = rec && rec.type === 'event' ? rec.event : rec
      const msg = msgOfEvent(ev)
      if (msg) out.push(msg)
    }
    return out
  }

  async function state(id) {
    const s = locate()
    if (!s) return null
    if (typeof get(s.obj, 'state') !== 'function') return null
    try {
      return await s.obj.state({ sessionId: String(id) }, sig(8000))
    } catch {
      return null
    }
  }

  /** 把一句话送进会话，并等这一轮结束。 */
  async function send(id, text, { timeoutMs = 120000, mode = 'queue' } = {}) {
    const s = requireService()
    const obj = s.obj
    const sid = String(id)
    const content = String(text == null ? '' : text)
    if (!content.trim()) throw new BridgeError('empty', '要发的内容是空的')

    let promptFn = null
    let call
    if (typeof get(obj, 'prompt') === 'function') {
      promptFn = 'prompt'
      const requestId = 'cb-' + randomId(6)
      call = () => obj.prompt({ requestId, sessionId: sid, mode, content: [{ type: 'text', text: content }] }, sig(20000))
      call.requestId = requestId
    } else if (typeof get(obj, 'send') === 'function') {
      promptFn = 'send'
      call = () => obj.send({ sessionId: sid, text: content })
    } else if (typeof get(obj, 'sendMessage') === 'function') {
      promptFn = 'sendMessage'
      call = () => obj.sendMessage(sid, content)
    } else {
      throw new BridgeError('no-prompt', '这个宿主的会话服务不支持从外部发消息', {
        hint: '可以在面板里用「在本机接着聊」把这段对话搬到本机，再继续。',
      })
    }

    const before = await state(sid)
    const startCursor = before && typeof before.cursor === 'number' ? before.cursor : null
    const t0 = Date.now()
    await tryCall(call)
    diag = { ...diag, prompt: promptFn }

    const deadline = t0 + Math.min(600000, Math.max(5000, timeoutMs))
    const collected = []
    let cursor = startCursor
    let lastState = before || null
    let reason = 'timeout'

    while (Date.now() < deadline) {
      if (typeof get(obj, 'wait') !== 'function') {
        // 没有 wait 的宿主：只确认「话已送进去」，不硬等回答
        const after = await messages(sid, { limit: 20 })
        return {
          ok: true, delivered: true, reply: '', messages: after.slice(-3),
          waited: false, note: '这个宿主没有 wait 方法，只能确认消息已送出',
        }
      }
      const budget = Math.min(25000, Math.max(1000, deadline - Date.now()))
      let w = null
      try {
        w = await obj.wait({ sessionId: sid, timeoutMs: budget, afterSeq: cursor ?? undefined, maxMessages: 30 }, sig(budget + 5000))
      } catch (e) {
        if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) break
        throw e
      }
      if (!w) break
      lastState = w.state || lastState
      for (const rec of w.output?.records || []) {
        const ev = rec && rec.type === 'event' ? rec.event : rec
        const msg = msgOfEvent(ev)
        if (msg && msg.role === 'assistant') collected.push(msg)
      }
      reason = w.reason || reason
      if (w.reason === 'input-required') break
      if (w.reason === 'idle') break
      if (typeof lastState?.cursor === 'number') cursor = lastState.cursor
      if (!w.output?.records?.length && Date.now() + 500 >= deadline) break
    }

    // 认出「我发的这条」属于哪一轮，用 turn 把回答卡准（多轮并跑时必需）
    let myTurn
    if (call.requestId) {
      try {
        const recent = await messages(sid, { limit: 40 })
        const mine = [...recent].reverse().find((m) => m.role === 'user' && m.rpcId === call.requestId)
        if (mine && typeof mine.turn === 'number') myTurn = mine.turn
      } catch { /* 拿不到就算了 */ }
    }
    const picked = myTurn === undefined ? collected : collected.filter((m) => m.turn === undefined || m.turn === myTurn)
    const reply = picked.map((m) => m.text).join('\n\n').trim()
    const pending = Array.isArray(lastState?.pendingInput) ? lastState.pendingInput : []

    return {
      ok: true,
      delivered: true,
      waited: true,
      reply,
      turn: myTurn ?? null,
      reason: pending.length ? 'input-required' : (reason === 'timeout' ? (reply ? 'idle' : 'timeout') : reason),
      pendingInput: pending,
      running: !!lastState?.running,
      elapsedMs: Date.now() - t0,
    }
  }

  /** 在本机新开一条会话，把远端那段对话的摘要带进去，实现「换个设备接着聊」。 */
  async function handoff({ title = '', transcript = '', note = '' } = {}) {
    const s = requireService()
    const obj = s.obj
    if (typeof get(obj, 'create') !== 'function') {
      throw new BridgeError('no-create', '这个宿主不支持新建会话')
    }
    const created = await tryCall(() => obj.create({}))
    const sid = created && (created.sessionId || created.id)
    if (!sid) throw new BridgeError('no-create', '新建会话没有返回会话号')
    const head = [
      note || '这段对话原本在另一台设备上，现在搬到本机继续。',
      title ? `原会话标题：${title}` : '',
      '下面是截至搬过来的对话记录，请在理解上下文后继续，不要重复已经做过的事。',
    ].filter(Boolean).join('\n')
    const body = `${head}\n\n---\n${clip(transcript, 6000)}\n---\n\n我接着往下说：`
    try {
      await obj.prompt({ requestId: 'cb-' + randomId(6), sessionId: String(sid), mode: 'queue', content: [{ type: 'text', text: body }] }, sig(20000))
    } catch (e) {
      warn('搬运会话时写入上下文失败：' + (e && e.message))
    }
    return { sessionId: String(sid), title: title || '从另一台设备搬来的对话' }
  }

  async function cancel(id) {
    const s = locate()
    if (!s || typeof get(s.obj, 'cancel') !== 'function') return false
    try {
      await s.obj.cancel({ sessionId: String(id) }, sig(5000))
      return true
    } catch {
      return false
    }
  }

  return {
    attachService,
    locate,
    list,
    one,
    messages,
    send,
    state,
    handoff,
    cancel,
    diag: () => diag,
    get serviceName() { return diag.service },
  }
}
