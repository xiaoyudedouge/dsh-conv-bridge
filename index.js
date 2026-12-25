// dsh-conv-bridge —— 安卓 DSHA 与 Windows DSH 的「对话互通」插件。
//
// 同一份代码在两边跑：
//   Windows：dsh 用 cordis 加载这个包（cordis.patch.yml 里的 conv-bridge 行）；
//   安卓：DSHA 的插件页导入插件包，同样由内置 dsh 加载，并多出一张原生面板。
//
// 它只做三件事：
//   1. 把自己这边的会话（标题、最近消息）用固定端口暴露出来；
//   2. 配对之后能看到另一台设备的会话，并把话发到那条会话里继续；
//   3. 对方不支持外部发消息时，把对话搬到本机新建会话继续。
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { createAdapter } from './lib/adapter.js'
import { createBridge } from './lib/server.js'
import { registerPanels } from './lib/panel.js'
import { registerTools } from './lib/tools.js'
import { dataDir, log, readJson, VERSION, warn } from './lib/util.js'

export const name = 'conv-bridge'

function readConfigFile(config) {
  try {
    const dir = dataDir(config?.dir || process.env.DSH_CONV_BRIDGE_DIR)
    const file = path.join(dir, 'config.json')
    const fromFile = readJson(file, null)
    if (fromFile && typeof fromFile === 'object') return fromFile
  } catch { /* 忽略 */ }
  return {}
}

export function apply(ctx, config) {
  const merged = { ...readConfigFile(config), ...(config && typeof config === 'object' ? config : {}) }
  const adapter = createAdapter({ ctx })
  const app = createBridge({ ctx, config: merged, adapter })

  // dsh 热重载插件时会再 apply 一次，上一份还在占着端口；
  // 用全局表按「数据目录 + 端口」认出同一份，先把旧的关掉（关的时候会让出端口）。
  const registry = globalThis.__convBridgeApps || (globalThis.__convBridgeApps = new Map())
  const key = `${app.cfg.dir}:${app.cfg.port}`
  const prev = registry.get(key)
  if (prev && prev !== app) {
    try { prev.close() } catch { /* 忽略 */ }
  }
  registry.set(key, app)

  // cordis 4 的服务要先 inject 才准取（直接读会抛 "without inject"）。
  // sessionController 是 dsh 桌面版和 DSHA 都有的会话业务服务，优先挂它；
  // 只有在它一直没出现时，才退到老名字上试（谁先来用谁）。
  const wire = (services, { preferNative = false } = {}) => {
    const cur = adapter.diag()
    for (const [name, obj] of Object.entries(services)) {
      if (!obj) continue
      const isNative = typeof obj.events === 'function' && typeof obj.list === 'function'
      if (cur.service && !(preferNative && isNative && cur.mode !== 'dsh-session')) continue
      if (adapter.attachService(obj, name)) return true
    }
    return false
  }
  try {
    if (ctx && typeof ctx.inject === 'function') {
      ctx.inject(['sessionController'], (c) => {
        try { wire({ sessionController: c.sessionController }, { preferNative: true }) } catch (e) { warn('挂会话服务失败：' + (e && e.message)) }
      })
      // 老版本 / 别家实现：给它 2.5 秒，主服务没来再退
      setTimeout(() => {
        if (adapter.diag().service) return
        for (const alt of ['sessions', 'sessionManager', 'sessionStore', 'conversations']) {
          try {
            ctx.inject([alt], (c) => { try { wire({ [alt]: c[alt] }) } catch { /* 忽略 */ } })
          } catch { /* 忽略 */ }
        }
      }, 2500)
    }
  } catch (e) {
    warn('声明 inject 失败：' + (e && e.message))
  }

  app.start()
    .then(() => {
      const d = app.describe()
      log(`v${VERSION} 在 ${d.base || `:${d.httpPort}`} 上跑着（${d.device.name} · ${d.device.platform}）`)
    })
    .catch((e) => warn('HTTP 服务没起来（端口被占了？）：' + (e && e.message)))

  // 工具也要 inject：ctx.tools 同样是 cordis 服务。
  // 工具注册表可能在插件这一行加载时还没准备好（会抛 "registry is unavailable"），
  // 所以隔一会儿再试几次，成了就停。
  try {
    if (ctx && typeof ctx.inject === 'function') {
      ctx.inject(['tools'], (c) => {
        let tries = 0
        const attempt = () => {
          tries += 1
          try {
            const n = registerTools({ ctx: c, app })
            if (n > 0) return
          } catch (e) {
            if (tries >= 4) warn('工具注册没成（不影响接口）：' + (e && e.message))
          }
          if (tries < 4) setTimeout(attempt, 2500 * tries)
        }
        setTimeout(attempt, 800)
      })
    }
  } catch (e) {
    warn('工具 inject 失败：' + (e && e.message))
  }

  setTimeout(() => {
    try { registerPanels({ ctx, app }) } catch (e) { warn('面板注册失败：' + (e && e.message)) }
  }, 0)

  const dispose = () => {
    try { if (registry.get(key) === app) registry.delete(key) } catch { /* 忽略 */ }
    app.close().catch(() => {})
  }
  try {
    if (ctx && typeof ctx.effect === 'function') ctx.effect(() => dispose)
    else if (ctx && typeof ctx.on === 'function') ctx.on('dispose', dispose)
  } catch (e) {
    warn('挂卸载钩子失败：' + (e && e.message))
  }

  // 方便别的插件 / 调试脚本摸到它
  try { globalThis.__convBridge = app } catch { /* 忽略 */ }
  return app
}

// 脱离 DSH 单独跑：node index.js（没有任何会话，只能当纯中转/调试用）
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const app = apply(null, {})
  app.start().then(() => {
    const d = app.describe()
    console.log(`[conv-bridge] 独立模式 ${d.base} 配对码 ${d.device.code}`)
  }).catch((e) => console.error('[conv-bridge] 起不来：' + e.message))
  const bye = () => { app.close().finally(() => process.exit(0)) }
  process.on('SIGINT', bye)
  process.on('SIGTERM', bye)
}
