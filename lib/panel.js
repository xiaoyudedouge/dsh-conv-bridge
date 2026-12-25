// 安卓这边给插件一张脸：DSHA 的原生面板（不是 WebView）。
// 只有宿主提供 androidPanel 服务时才会注册；Windows 的 dsh 没有这个服务，这段自动不生效，
// 两边跑的是同一份代码。
//
// 页面结构：
//   status        本机信息 / 配对码 / 已配对设备 / 添加设备 / 同步
//   peer_<id>     某台设备的会话列表 ⇄ 单条会话（看记录、接着聊、搬到本机）
import { clip, log } from './util.js'

const MAX_PEER_PAGES = 8

function t(zh, en) { return { zh, en } }

function fmtTime(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const pad = (n) => String(n).padStart(2, '0')
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return sameDay ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${d.getMonth() + 1}-${pad(d.getDate())}`
}

function roleName(role) {
  if (role === 'user') return '我'
  if (role === 'assistant') return '助手'
  return role || '记录'
}

export function registerPanels({ ctx, app }) {
  if (!ctx || typeof ctx.inject !== 'function') return false
  try {
    ctx.inject(['androidPanel'], (c) => {
      const panel = c.androidPanel
      if (!panel || typeof panel.page !== 'function') return
      const state = {
        base: '',
        code: '',
        found: [],
        note: '',
        busy: '',
        syncNote: '',
      }
      const peerPages = new Map() // peerId -> {handle, state}

      const render = async ({ locale = 'zh-CN' } = {}) => {
        const zh = String(locale).startsWith('zh')
        const d = app.describe()
        const peers = app.peers.list.map(app.publicPeer)
        const children = [
          { type: 'Text', text: zh ? '对话互通' : 'Conversation bridge', style: 'title' },
          { type: 'Text', text: zh
            ? `本机 ${d.host.conversations} 条会话 · 已配对 ${peers.length} 台`
            : `${d.host.conversations} local sessions · ${peers.length} paired`, style: 'caption' },
          {
            type: 'Card',
            title: zh ? '本机' : 'This device',
            children: [
              { type: 'Text', text: `${d.device.name} · ${d.device.platform} · v${d.version}` },
              { type: 'Text', text: zh ? `配对码：${d.device.code}（另一台设备填这个）` : `Pairing code: ${d.device.code}`, style: 'caption' },
              { type: 'Text', text: `${d.base || (zh ? '没找到局域网地址' : 'no LAN address')}`, style: 'caption' },
              { type: 'Text', text: d.host.in_dsh
                ? (zh ? `会话服务：${d.host.service || '探测中'}（${d.host.mode}）` : `Session service: ${d.host.service || 'probing'} (${d.host.mode})`)
                : (zh ? '没接上 DSH 会话服务，只能看镜像' : 'No host session service'), style: 'caption' },
              { type: 'Row', children: [
                { type: 'Button', id: 'rotate', text: zh ? '换配对码' : 'New code', variant: 'secondary', onClick: 'rotate' },
                { type: 'Button', id: 'sync', text: zh ? '同步全部' : 'Sync all', variant: 'secondary', onClick: 'sync' },
              ] },
              ...(state.syncNote ? [{ type: 'Text', text: state.syncNote, style: 'caption' }] : []),
            ],
          },
          {
            type: 'Card',
            title: zh ? '已配对设备' : 'Paired devices',
            children: peers.length ? peers.map((p) => ({
              type: 'ListItem',
              title: `${p.name}${p.online ? (zh ? ' · 在线' : ' · online') : ''}`,
              subtitle: `${p.platform || '?'} · ${p.base}${p.mirrored ? (zh ? ' · 有镜像' : ' · mirrored') : ''}`,
              page: peerPages.get(p.id) ? peerPages.get(p.id).pageId : undefined,
            })) : [{ type: 'Text', text: zh ? '还没配对。下面填对方地址和配对码。' : 'Nothing paired yet.', style: 'caption' }],
          },
          {
            type: 'Card',
            title: zh ? '添加设备' : 'Add a device',
            children: [
              { type: 'Input', id: 'base', title: zh ? '对方地址' : 'Address', value: state.base, placeholder: '192.168.1.10:47800', onChange: 'base' },
              { type: 'Input', id: 'code', title: zh ? '对方配对码' : 'Pairing code', value: state.code, placeholder: 'ABC123', onChange: 'code' },
              { type: 'Row', children: [
                { type: 'Button', id: 'pair', text: zh ? '配对' : 'Pair', variant: 'primary', onClick: 'pair' },
                { type: 'Button', id: 'scan', text: zh ? '扫描局域网' : 'Scan LAN', variant: 'secondary', onClick: 'scan' },
              ] },
              ...(state.found.length ? state.found.map((f) => ({
                type: 'ListItem',
                title: `${f.name}${f.paired ? (zh ? '（已配对）' : ' (paired)') : ''}`,
                subtitle: `${f.platform || '?'} · ${f.base}`,
                onClick: `fill|${f.base}`,
              })) : []),
              ...(state.note ? [{ type: 'Text', text: state.note, style: 'caption' }] : []),
            ],
          },
        ]
        return { type: 'Column', children }
      }

      const handle = panel.page({
        id: 'status',
        title: t('对话互通', 'Conversation bridge'),
        icon: 'link',
        entry: 'plugin-detail',
        render,
        action: async ({ event, value }) => {
          try {
            if (event === 'rotate') {
              app.rotateCode()
              state.note = '配对码换了，另一台设备要重新填。'
              return
            }
            if (event === 'base') { state.base = String(value ?? ''); return }
            if (event === 'code') { state.code = String(value ?? '').toUpperCase(); return }
            if (event === 'scan') {
              if (!app.discovery) return { error: '发现服务没起来（UDP 端口被占用？）' }
              state.busy = 'scan'
              const found = await app.discovery.scanLan({ budgetMs: 8000 })
              const pairedIds = new Set(app.peers.list.map((x) => x.id))
              state.found = found.map((f) => ({ id: f.id, name: f.name, platform: f.platform, base: f.base, paired: pairedIds.has(f.id) }))
              state.note = state.found.length ? `找到 ${state.found.length} 台，点一下带出地址。` : '没扫到。检查是不是同一个 Wi-Fi、对方插件是否在跑。'
              state.busy = ''
              return
            }
            if (event.startsWith('fill|')) { state.base = event.slice(5); state.note = '地址带出来了，填上对方配对码再点配对。'; return }
            if (event === 'pair') {
              if (!state.base.trim()) return { error: '先填对方地址' }
              if (!state.code.trim()) return { error: '先填对方配对码' }
              state.busy = 'pair'
              try {
                const r = await app.pairRemote({ base: state.base, code: state.code })
                state.note = `已连上 ${r.peer.name}`
                state.code = ''
                ensurePeerPages()
              } catch (e) {
                state.note = '配对失败：' + e.message
              }
              state.busy = ''
              return
            }
            if (event === 'sync') {
              const peers = [...app.peers.list]
              if (!peers.length) { state.syncNote = '还没有已配对设备'; return }
              state.busy = 'sync'
              state.syncNote = '同步中…'
              // 动作上限 30 秒，同步放后台跑，完成后自己刷一帧
              void (async () => {
                const results = []
                for (const p of peers) {
                  try {
                    const r = await app.syncPeer(p)
                    results.push(`${p.name}: ${r.conversations}`)
                  } catch (e) {
                    results.push(`${p.name}: 失败 ${e.message}`)
                  }
                }
                state.syncNote = results.join(' · ')
                state.busy = ''
                try { handle.refresh() } catch { /* 忽略 */ }
              })()
              return
            }
          } catch (e) {
            state.busy = ''
            return { error: clip(e.message, 200) }
          }
        },
      })

      // ---------------------------------------------------- 每台设备一页
      function ensurePeerPages() {
        const alive = new Set(app.peers.list.map((p) => p.id))
        for (const [id, entry] of peerPages) {
          if (!alive.has(id)) {
            try { entry.handle.dispose() } catch { /* 忽略 */ }
            peerPages.delete(id)
          }
        }
        for (const peer of app.peers.list) {
          if (peerPages.has(peer.id)) continue
          if (peerPages.size >= MAX_PEER_PAGES) break
          const st = { view: 'list', convId: '', convs: [], messages: [], draft: '', note: '', loading: false }
          const pageId = `peer_${String(peer.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 24)}`
          const pageState = { ...st }
          const ph = panel.page({
            id: pageId,
            title: peer.name || peer.base || 'device',
            icon: 'users',
            entry: 'none',
            render: ({ locale = 'zh-CN' } = {}) => {
              const zh = String(locale).startsWith('zh')
              const head = [
                { type: 'Text', text: peer.name || peer.base, style: 'title' },
                { type: 'Text', text: `${peer.platform || '?'} · ${peer.base}`, style: 'caption' },
              ]
              if (pageState.view === 'thread') {
                const conv = pageState.convs.find((c) => c.id === pageState.convId)
                const msgs = pageState.messages.slice(-12)
                return {
                  type: 'Column',
                  children: [
                    ...head,
                    { type: 'Text', text: conv ? (conv.title || conv.id) : pageState.convId, style: 'body' },
                    { type: 'Row', children: [
                      { type: 'Button', id: 'back', text: zh ? '返回列表' : 'Back', variant: 'secondary', onClick: 'back' },
                      { type: 'Button', id: 'reload', text: zh ? '刷新记录' : 'Reload', variant: 'secondary', onClick: 'reload' },
                    ] },
                    {
                      type: 'Card',
                      title: zh ? '最近记录' : 'Recent',
                      children: msgs.length ? msgs.map((m) => ({
                        type: 'Text',
                        text: `${roleName(m.role)}：${clip(m.text, 300)}`,
                        style: 'body',
                      })) : [{ type: 'Text', text: pageState.note || (zh ? '读取中…' : 'Loading…'), style: 'caption' }],
                    },
                    {
                      type: 'Card',
                      title: zh ? '在这条会话里接着说' : 'Continue this session',
                      children: [
                        { type: 'Text', text: zh ? '话会发到对方那台机器上执行，回答也在那边产生，本机只显示结果。' : 'Sent to the other device; the reply is produced there.', style: 'caption' },
                        { type: 'Input', id: 'draft', value: pageState.draft, placeholder: zh ? '要说的话' : 'Message', multiline: true, onChange: 'draft' },
                        { type: 'Row', children: [
                          { type: 'Button', id: 'send', text: zh ? '发送并等回答' : 'Send', variant: 'primary', onClick: 'send' },
                          { type: 'Button', id: 'handoff', text: zh ? '搬到本机接着聊' : 'Move here', variant: 'secondary', onClick: 'handoff' },
                        ] },
                        ...(pageState.note ? [{ type: 'Text', text: pageState.note, style: 'caption' }] : []),
                      ],
                    },
                  ],
                }
              }
              return {
                type: 'Column',
                children: [
                  ...head,
                  { type: 'Row', children: [
                    { type: 'Button', id: 'reload', text: zh ? '刷新会话' : 'Reload', variant: 'secondary', onClick: 'reload' },
                    { type: 'Button', id: 'sync', text: zh ? '同步到本机镜像' : 'Mirror', variant: 'secondary', onClick: 'sync' },
                  ] },
                  {
                    type: 'Card',
                    title: zh ? `会话（${pageState.convs.length}）` : `Sessions (${pageState.convs.length})`,
                    children: pageState.convs.length ? pageState.convs.map((c) => ({
                      type: 'ListItem',
                      title: c.title || c.id,
                      subtitle: `${fmtTime(c.time)}${c.running ? (zh ? ' · 正在跑' : ' · running') : ''}`,
                      onClick: `open|${c.id}`,
                    })) : [{ type: 'Text', text: pageState.note || (zh ? '读取中…' : 'Loading…'), style: 'caption' }],
                  },
                ],
              }
            },
            action: async ({ event, value }) => {
              try {
                if (event === 'draft') { pageState.draft = String(value ?? ''); return }
                if (event === 'back') { pageState.view = 'list'; pageState.note = ''; return }
                if (event.startsWith('open|')) {
                  pageState.convId = event.slice(5)
                  pageState.view = 'thread'
                  pageState.messages = []
                  pageState.note = ''
                  await loadMessages(pageState.convId)
                  return
                }
                if (event === 'reload') {
                  if (pageState.view === 'thread') await loadMessages(pageState.convId)
                  else await loadConvs()
                  return
                }
                if (event === 'sync') {
                  pageState.note = '同步中…'
                  // 超过面板 30 秒动作上限的活都丢到后台，做完刷一帧
                  void (async () => {
                    try {
                      const r = await app.syncPeer(peer)
                      pageState.note = `已同步 ${r.conversations} 条会话`
                    } catch (e) { pageState.note = '同步失败：' + e.message }
                    try { ph.refresh() } catch { /* 忽略 */ }
                  })()
                  return
                }
                if (event === 'send') {
                  const text = pageState.draft.trim()
                  if (!text) return { error: '先写点要说的' }
                  pageState.draft = ''
                  pageState.note = '已发到对方，等回答…'
                  const convId = pageState.convId
                  void (async () => {
                    try {
                      const r = await app.peerCall(peer, `/v1/conversations/${encodeURIComponent(convId)}/messages`, {
                        method: 'POST',
                        body: { text, timeoutMs: 120000 },
                        timeoutMs: 135000,
                      })
                      pageState.note = r && r.reply
                        ? '回答已到，见上面的记录'
                        : (r && r.pendingInput && r.pendingInput.length
                          ? '对方在等审批或回答，去那台机器上点一下'
                          : '消息已送达，对方还没给出回答')
                    } catch (e) {
                      pageState.note = '没发出去：' + e.message
                    }
                    try { await loadMessages(convId) } catch { /* 忽略 */ }
                    try { ph.refresh() } catch { /* 忽略 */ }
                  })()
                  return
                }
                if (event === 'handoff') {
                  pageState.note = '正在搬到本机…'
                  const convId = pageState.convId
                  void (async () => {
                    try {
                      const msgs = pageState.messages.length ? pageState.messages : await fetchMessages(convId)
                      const transcript = msgs.map((m) => `${roleName(m.role)}：${clip(m.text, 1200)}`).join('\n\n')
                      const conv = pageState.convs.find((c) => c.id === convId)
                      const made = await app.adapter.handoff({
                        title: conv ? conv.title : '',
                        transcript,
                        note: `这段对话原本在「${peer.name}」上。`,
                      })
                      pageState.note = `已在本机新建会话（${String(made.sessionId).slice(0, 8)}…），去会话列表里找它继续。`
                    } catch (e) {
                      pageState.note = '搬不过来：' + e.message
                    }
                    try { ph.refresh() } catch { /* 忽略 */ }
                  })()
                  return
                }
              } catch (e) {
                return { error: clip(e.message, 200) }
              }
            },
          })
          peerPages.set(peer.id, { pageId, handle: ph, state: pageState, page: pageId })
          // 首屏异步拉列表
          loadConvs().catch(() => {})
        }
      }

      async function loadConvs() {
        const peers = app.peers.list
        for (const peer of peers) {
          const entry = peerPages.get(peer.id)
          if (!entry || entry.state.loading) continue
          entry.state.loading = true
          try {
            const r = await app.peerCall(peer, '/v1/conversations', { timeoutMs: 8000 })
            entry.state.convs = Array.isArray(r?.conversations) ? r.conversations : []
            entry.state.note = entry.state.convs.length ? '' : '这台设备上没有会话'
          } catch (e) {
            const mirror = app.mirror.peers[peer.id]
            if (mirror && Array.isArray(mirror.conversations) && mirror.conversations.length) {
              entry.state.convs = mirror.conversations.map((c) => ({ id: c.id, title: c.title, time: c.time, running: false }))
              entry.state.note = '对方现在连不上，下面是上次同步的镜像'
            } else {
              entry.state.note = '连不上对方：' + e.message
            }
          } finally {
            entry.state.loading = false
          }
          try { entry.handle.refresh() } catch { /* 忽略 */ }
        }
      }

      async function fetchMessages(cid) {
        for (const peer of app.peers.list) {
          const entry = peerPages.get(peer.id)
          if (!entry || entry.state.convId !== cid) continue
          const r = await app.peerCall(peer, `/v1/conversations/${encodeURIComponent(cid)}/messages?limit=60`, { timeoutMs: 10000 })
          return Array.isArray(r?.messages) ? r.messages : []
        }
        return []
      }

      async function loadMessages(cid) {
        for (const peer of app.peers.list) {
          const entry = peerPages.get(peer.id)
          if (!entry || entry.state.convId !== cid) continue
          try {
            const r = await app.peerCall(peer, `/v1/conversations/${encodeURIComponent(cid)}/messages?limit=40`, { timeoutMs: 10000 })
            entry.state.messages = Array.isArray(r?.messages) ? r.messages : []
            entry.state.note = entry.state.messages.length ? '' : '这条会话还没有消息'
          } catch (e) {
            const mirror = app.mirror.peers[peer.id]
            const hit = mirror && (mirror.conversations || []).find((c) => c.id === cid)
            if (hit && hit.messages && hit.messages.length) {
              entry.state.messages = hit.messages
              entry.state.note = '对方连不上，显示的是镜像'
            } else {
              entry.state.note = '读不到记录：' + e.message
            }
          }
          try { entry.handle.refresh() } catch { /* 忽略 */ }
          return
        }
      }

      ensurePeerPages()
      // 配对 / 解除 / 同步之后补页并刷一帧
      try {
        app.onPeersChanged(() => {
          try { ensurePeerPages(); handle.refresh(); loadConvs().catch(() => {}) } catch { /* 忽略 */ }
        })
      } catch { /* 忽略 */ }
      // 对端在线状态会自己变，低频补一帧就够
      const timer = setInterval(() => {
        try { ensurePeerPages(); handle.refresh() } catch { /* 忽略 */ }
      }, 20000)
      if (timer.unref) timer.unref()
      log('安卓面板页已注册：对话互通')
    })
    return true
  } catch (e) {
    log('注册面板失败（不影响接口）：' + (e && e.message))
    return false
  }
}
