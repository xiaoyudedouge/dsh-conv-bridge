# dsh-conv-bridge · 对话互通

安卓 DSHA 和 Windows DSH 之间，把会话打通：**互相看得见，接着聊得下去，搬得过来。**

同一份插件装在两边，各自在 `47800` 端口开一个局域网接口。配一次对，之后：

| 能力 | 说明 |
|---|---|
| 互看 | 手机上能看到电脑上的全部会话（标题 + 最近记录），反过来也一样 |
| 续聊 | 在手机上给电脑那条会话说一句话，话**发到电脑上执行**，工具、文件、审批都还在电脑那边 |
| 搬运 | 对面不支持外部发消息时，把整段对话搬到本机新建一条会话继续，不丢上下文 |

它是 DSH 组合包（bundle），纯 JavaScript、零依赖，安卓和 Windows 用的是同一个包。

```
安卓 DSHA ──┐                      ┌── Windows DSH
            ├── 47800 / 局域网 ────┤
  面板 / 模型工具 ←── 配对令牌 ──→  /v1/conversations
```

## 装

### 一行地址装（推荐，不用 git、不用解压）

App / DSHA 的「添加插件」输入框里粘这一行就行——它是个 tarball 地址，pnpm 直接下载解包，
不会走 `git ls-remote`，所以没装 Git、GitHub 网页也打不开都不影响：

```
https://github.com/xiaoyudedouge/dsh-conv-bridge/archive/refs/tags/v1.0.2.tar.gz
```

> 注意别填 `https://github.com/xiaoyudedouge/dsh-conv-bridge` 这种「仓库主页」地址：
> 它不是 git 仓库地址也不是 tarball，npm 会直接报
> `a URL must point at a git repository or a tarball`。

### 下载压缩包

[最新 Release](https://github.com/xiaoyudedouge/dsh-conv-bridge/releases/latest) 里的
`dsh-conv-bridge-<版本>.zip` 就是安装包，解压即用；或者用仓库源码
[main.zip](https://github.com/xiaoyudedouge/dsh-conv-bridge/archive/refs/heads/main.zip)，
也可以走下面的本地目录安装。

### Windows（桌面版 dsh，也就是 DSH 那个 App）

桌面版的 `desktop` profile 由 App 自己管着，命令行改不动它（会报
`profile "desktop" is managed exclusively by the Electron application`），**只能在 App 里装**：

1. 把安装包解压到一个固定位置，比如 `D:\dsh-conv-bridge`（解压后这个目录里应该直接有 `package.json`、`index.js`、`lib`）。
2. App 里打开 **设置 → 插件 → 添加插件 → 安装第三方插件**。
3. 在「包名或地址」里填**本地目录路径**：`D:\dsh-conv-bridge`。
4. 装完按提示重启 DSH。

> 这一格也可以直接粘上面那个 **tarball 地址**（不用先解压）；只有粘 `github:owner/repo`
> 或 `git+https://…` 这类写法才会走 git，那时本机必须有 Git 且能连上 GitHub。

### Windows（命令行版 dsh，web profile）

```bash
dsh plugin --profile web add D:\dsh-conv-bridge

# 或者直接吃 tarball，不用解压：
dsh plugin --profile web add https://github.com/xiaoyudedouge/dsh-conv-bridge/archive/refs/tags/v1.0.2.tar.gz

dsh --profile web --dump-config | grep conv-bridge
# - id: conv-bridge
#   name: dsh-conv-bridge
```

装好后重启 dsh，插件就在 `http://本机IP:47800` 上跑起来。浏览器打开这个地址能看到状态页。

### 安卓（DSHA）

DSHA 的插件页右上角 **添加插件** 里，粘那个 tarball 地址即可（和桌面版同一行）；也可以先
解压 `dsh-conv-bridge-1.0.2.zip` 再填本机目录路径。装完启用插件 → 重启引擎。

装好后在 **插件详情 → 面板** 里会多一个「对话互通」页（也可以在会话抽屉的插件面板里找到）。

### 不装宿主，单独跑

```bash
node index.js
# [conv-bridge] 独立模式 http://192.168.x.x:47800 配对码 ABC123
```

这种模式没有会话（没有宿主可对接），只能当中转和调试用。

## 用

1. 两台设备连**同一个 Wi-Fi**。
2. 在一台上打开「对话互通」面板，记下**配对码**（6 位，状态页/面板上都写着）。
3. 在另一台的面板里填「对方地址 + 对方配对码」→ 点**配对**。两边会各自记下对方，之后就不用再填。
4. 点已配对设备 → 会话列表 → 点一条 → 输入框里接着聊。

也可以在对话里直接跟模型说：

> 看看手机上「整理下载目录」那条会话说到哪了，接着把剩下的做完。

模型会调 `bridge_*` 工具完成（见下）。

## 接口

除 `/bridge/info`、`/bridge/pair` 外都要带令牌：`X-Bridge-Token: <令牌>`。
本机令牌在 `$DSH_HOME/conv-bridge/device.json`；对端令牌在配对时自动存进 `peers.json`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/bridge/info` | 设备号/名字/平台/会话数/地址（公开，不含令牌） |
| GET | `/bridge/state` | 本机状态 + 对端 + 镜像 + 对接诊断 |
| POST | `/bridge/pair` | 对方来配对（要配对码） |
| POST | `/bridge/pair/remote` | 主动去配对 `{base, code}` |
| GET | `/bridge/peers` | 已配对设备 |
| DELETE | `/bridge/peers/{id}` | 解除配对 |
| POST | `/bridge/discover` | 局域网发现，`{scan:true}` 时全量扫端口 |
| POST | `/bridge/code/rotate` | 换配对码 |
| GET | `/v1/conversations` | 本机会话列表 |
| GET | `/v1/conversations/{id}` | 单条会话 |
| GET | `/v1/conversations/{id}/messages?limit=40` | 最近记录（已滤掉 system-reminder） |
| POST | `/v1/conversations/{id}/messages` | `{text, timeoutMs}` 往这条会话说一句并等回答 |
| GET | `/bridge/peer/{id}/conversations` | 代理：看对端会话列表 |
| GET | `/bridge/peer/{id}/conversations/{cid}/messages` | 代理：看对端记录 |
| POST | `/bridge/peer/{id}/conversations/{cid}/messages` | 代理：在对端会话里说一句 |
| POST | `/bridge/peer/{id}/conversations/{cid}/handoff` | 把对端会话搬到本机新建一条 |
| POST | `/bridge/sync` | 拉对端会话到本机镜像 `{peerId?, limit?}` |
| GET | `/bridge/mirror` | 本机镜像 |
| GET | `/bridge/diag` | 对接诊断（认没认出会话服务、用的哪个方法） |

会话记录的格式统一成：

```json
{ "role": "user | assistant", "text": "...", "time": 1798209320741, "turn": 3 }
```

## 给模型的工具

装进宿主后注册 6 个工具（宿主没开工具注册表时会跳过，不影响 HTTP 接口）：

`bridge_peers`、`bridge_conversations`、`bridge_read`、`bridge_send`、`bridge_handoff`、`bridge_sync`。
语义和上表一致：不带 `peer` 就是本机，带 `peer` 就是对端。

## 安全

- 局域网明文 HTTP，**只该在你自己信得过的网里开**。要跨公网用 Tailscale / WireGuard 这类组网，别把 47800 直接映射到公网。
- 进门的凭证是 6 位配对码，连错 5 次锁 60 秒；配对成功才下发长令牌，令牌只存在两台设备的本地文件里。
- 别人能做的只有：看会话、往会话里发话、拉镜像。删不了会话、改不了配置、碰不到文件。
- Windows 第一次跑会弹防火墙询问，放行「专用网络」即可（UDP 47801 是自动发现，TCP 47800 是接口）。

## 数据放在哪

`$DSH_HOME/conv-bridge/`（安卓是 DSHA 的 `files/dsh-home/conv-bridge/`）：

| 文件 | 内容 |
|---|---|
| `device.json` | 本机 id、名字、配对码、本地令牌 |
| `peers.json` | 已配对设备与它们发给我们的令牌 |
| `mirror.json` | 对端会话的只读镜像（每台最多 40 条会话 × 最近 40 条消息） |
| `config.json` | 可选，覆盖默认端口等（见 `config.example.json`） |

镜像永远不当真源：真正的对话只存在它原来那台机器上。

## 兼容与边界

- 需要 dsh **0.2.2 及以上**（桌面版 0.3.x 也行）：两边都有 `sessionController` 会话服务，`list / events / prompt / wait` 一致。
- 老版本或别家实现没这个服务时，按名字探测能保住只读能力；发消息能力没有就明确报错，不会假装成功。
- 一条会话同一时刻只该在一处写：两边同时往同一条会话发话，会按宿主自己的队列顺序排队，不保证交替。
- 镜像是「按需拉取」，不是实时推送；面板里点开对端会话时看的是实时记录（对面在线的话）。
- 安卓端要保证 DSHA 在后台不被系统杀，否则对端连不上（连不上时会退到镜像，并如实说明）。

## 排错

```bash
curl http://127.0.0.1:47800/bridge/diag
```

- `service: ""` → 没认出宿主会话服务，看 `candidates` 里有什么，把这个列表发出来。
- `EADDRINUSE` → 端口被占（另一个 dsh 实例还开着？），改 `config.json` 里的 `port`。
- 对端连不上 → 两边 `ping` 一下，确认同一网段、防火墙放行、对方插件在跑；安卓上先确认 DSHA 没被系统冻结。

### 插件装不上（App 里报「安装命令失败」/「无法识别这个包名或地址」）

点「查看安装详情」看 pnpm 的输出；完整日志在同一目录下的
`%USERPROFILE%\.dsh\profiles\<profile>\.plugin-manager\logs\operation-*\pnpm.log`。

| 日志/提示里看到 | 原因 | 怎么办 |
|---|---|---|
| `a URL must point at a git repository or a tarball` | 填的是仓库主页地址，既不是 git 地址也不是 tarball | 改填 `.tar.gz` 结尾的 tarball 地址，或填本地目录 |
| `'git' is not recognized as an internal or external command` | 用 git 类地址装，而 App 进程里找不到 git | 改用 tarball 地址或本地目录；非要走 git 见下方 |
| `ETIMEDOUT` / `ECONNRESET` / `could not read Username` | 连不上 GitHub | 挂代理后重试，或改用本地目录安装 |
| `not a directory` / `ENOENT package.json` | 路径填到了 zip 文件或上一层目录 | 填**解压后**、里面直接有 `package.json` 的那个目录 |
| `not-bundle` | 选的不是插件包根目录 | 确认 `package.json` 里有 `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }` |

非要走 git 类地址时的两种情况：

- **本机根本没装 Git** → 装 [Git for Windows](https://git-scm.com/download/win) 后重试，或直接用 tarball / 本地目录。
- **已经装了 Git，命令行里 `git --version` 正常，App 里却还报认不出 git** →
  是 App 进程的 PATH 没带 `C:\Program Files\Git\cmd`。把这一行加进**系统**环境变量 Path，
  然后**完全退出 DSH 再重开**（只关窗口不够，要退出托盘里的进程），再重试。

## 许可

MIT。
