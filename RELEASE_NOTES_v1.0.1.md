# v1.0.1 发布说明

> 用法：GitHub 仓库页 → **Releases** → **Draft a new release** →
> Tag 填 `v1.0.1`、标题填 `v1.0.1 · 对话互通（安卓 DSHA ↔ Windows DSH）`、
> 正文复制下面「发布正文」整段 → 附件拖入 `对话互通插件-1.0.1.zip` → **Publish release**。

Tag：`v1.0.1`
附件：`对话互通插件-1.0.1.zip`（49,242 字节，md5 `6ef951044304bf33d9b0eb6b115c376e`）
目标提交：`main` 最新

---

## 发布正文

**安卓 DSHA ↔ Windows DSH 对话互通，1.0.1。**

一份包两端通用：装在两台设备的宿主里，各开 47800，用 6 位配对码配对一次，之后互看会话、跨设备接着聊、把整段对话搬到另一台继续。

### 这一版装得上了

1.0.0 的说明让你们用命令行 `--profile desktop` 装，是错的——桌面版的 `desktop` profile 由 Electron 独占，命令行会被拒绝。1.0.1 起：

- **桌面版 DSH**：设置 → 插件 → 添加插件 → 安装第三方插件 → 填**本地目录路径**（解压后的那个文件夹）。
- **用 GitHub 地址装**：pnpm 解析 Git 依赖要调 `git ls-remote`。已经装了 Git 但 App 仍报
  `'git' is not recognized as an internal or external command`，是 App 进程的 PATH 里没有 `C:\Program Files\Git\cmd`，
  把它加进系统 Path 后**完全退出** DSH 再开；国内直连 GitHub 常 `ETIMEDOUT`，这种时候直接走本地目录最稳。
- **命令行版 dsh**：`dsh plugin --profile web add <解压目录>`。

代码与 1.0.0 一致，只改了文档和 `安装-Windows.bat`，46 项自测全绿。

### 装好之后

1. 两台设备连同一个 Wi-Fi。
2. 电脑端「对话互通」面板记下 6 位配对码。
3. 手机端面板填 `电脑IP:47800` + 配对码 → 配对。
4. 点对端 → 会话列表 → 点一条 → 输入框接着聊；或让模型调 `bridge_send / bridge_handoff`。

### 校验

- 49,242 字节
- md5 `6ef951044304bf33d9b0eb6b115c376e`
- sha256 `18118f3a8fc1e9de536d7abbd3615072d68780bf90839ec9d3f5500fd0f15934`

MIT，零依赖，纯 JavaScript。接口、安全问题、数据目录见 README。
