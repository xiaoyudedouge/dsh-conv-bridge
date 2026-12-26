# 更新记录

## 1.0.2 — 2026-12-26

**修发布链路，代码与 1.0.0 一致（46 项自测全绿）。**

- 仓库加了 `.github/workflows/release.yml`：`package.json` 版本一变（或改 README/CHANGELOG/发布说明），
  CI 自动按该版本打包、打 tag、建 Release 并上传附件，不用手点。
- CI 附件名改成 ASCII 的 `dsh-conv-bridge-<版本>.zip`：带中文的名字在上传 Release 附件时会被吞成
  `-1.0.1.zip`，所以发布产物统一用英文名，压缩包里内容不变。
- 发布正文单独放 `RELEASE_NOTES_v<版本>.md`，由 CI 直接读成 Release 正文。
- 找到最省事的装法并写进 README：直接粘 tarball 地址
  `https://github.com/xiaoyudedouge/dsh-conv-bridge/archive/refs/tags/v1.0.2.tar.gz`，
  pnpm 当远程包下载，不调 git，已实测装进 web profile 成功；
  仓库主页地址（`https://github.com/owner/repo`）则会直接被拒，报
  `a URL must point at a git repository or a tarball`——安卓 DSHA 上一模一样的提示就是填了这个。

## 1.0.1 — 2026-12-26

**只改文档和安装脚本，代码与 1.0.0 一致（自测仍 46 项全绿）。**

- 修正 Windows 装法：桌面版 dsh 的 `desktop` profile 由 Electron 托管，命令行
  `dsh plugin --profile desktop` 会被拒绝（`profile "desktop" is managed exclusively by the Electron application`）。
  桌面版只能在 App 里装：设置 → 插件 → 添加插件 → 安装第三方插件 → 填**本地目录路径**。
- 写明「用 GitHub 地址安装需要本机有 git」：dsh 走 pnpm，pnpm 解析 Git 依赖时会调
  `git ls-remote`，没有 git 就报 `git: command not found`，界面显示「安装命令失败」。
- 新增排错表：`git: command not found` / 网络超时 / 路径填错 / `not-bundle`
  分别怎么办，并给出 pnpm 日志位置
  `%USERPROFILE%\.dsh\profiles\<profile>\.plugin-manager\logs\operation-*\pnpm.log`。
- `安装-Windows.bat` 重写：先判断是不是桌面版（执行不了就提示去 App 里装），
  只有命令行版（web profile）才真的执行 `dsh plugin add`。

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
