# 更新记录

## 1.0.0 — 2026-12-25

**第一版：安卓 DSHA ↔ Windows DSH 会话互通。**

- 两边同一份包：Windows 用 `dsh plugin add` 装进 profile，安卓用 DSHA「导入插件包」，
  多出来的安卓原生面板（`androidPanel`）只在 DSHA 上出现，桌面版自动跳过。
- 对接宿主的 `sessionController`：`list`（标题取 `projections.values.title`）、
  `events`（翻记录）、`prompt` + `wait`（把话发进去并等这一轮结束）。
  cordis 4 的服务必须先 `inject` 才准取，所以会话服务和工具服务都是注入后再挂。
- 会话记录统一成 `{role, text, time, turn}`；宿主注入的 `system-reminder` 不进记录列表；
  没有标题的会话用第一条用户消息兜个标题，省得界面上只有 UUID。
- 配对：6 位配对码（避开 0/O/1/I）、连错 5 次锁 60 秒、成功后下发长令牌；
  双向记录对端，之后不用再填地址。
- 互通接口：本机会话 `/v1/conversations…`、对端代理 `/bridge/peer/{id}/…`、
  镜像 `/bridge/sync` + `/bridge/mirror`、搬到本机 `/handoff`。
- 局域网发现：UDP 47801 广播问询 + 同网段 TCP 扫 47800（只在手动点扫描时全量扫）；
  地址优选私网段，跳过 169.254 链路本地。
- 安卓面板：本机信息与配对码、已配对设备、添加设备（填地址/配对码/扫描）、同步；
  每台对端一个 subpage，会话列表 ⇄ 单条会话（看最近记录、接着聊、搬到本机）。
  超过 30 秒的动作（发送、同步、搬运）都丢后台跑，避免面板动作超时。
- 模型工具：`bridge_peers / bridge_conversations / bridge_read / bridge_send / bridge_handoff / bridge_sync`。
- 可靠性：热重载时按「数据目录 + 端口」认出上一份实例先关掉，不会顶端口；
  端口被占只告警不炸宿主；对端下线明确报错并保留镜像。
- 自测 46 项：地址规整、鉴权、配对（含错码）、列会话、读记录、系统注入过滤、
  跨端续聊（验证话确实进了对端会话、本机没有伪造）、镜像落盘、断线退化、搬运、面板树、工具。
- 真机联调：在 dsh 0.3.0-rc.4 web profile 里实际挂上 `sessionController`，
  读到真实会话标题与记录、6 个工具注册成功、bundle 能被 profile 正常解析。
