# v1.0.2 · 对话互通（安卓 DSHA ↔ Windows DSH）

**安卓 DSHA ↔ Windows DSH 对话互通，1.0.2。**

一份包两端通用：装在两台设备的宿主里，各开 47800，用 6 位配对码配对一次，之后互看会话、跨设备接着聊、把整段对话搬到另一台继续。

### 装

- **桌面版 DSH**：解压附件 → 设置 → 插件 → 添加插件 → 安装第三方插件 → 填**解压出来的目录**（里面有 `package.json`、`index.js`、`lib`）。
- **安卓 DSHA**：设置 → 插件 → 导入插件包 → 选这个 zip → 启用 → 重启引擎。装好后「插件详情 → 面板」里多一个「对话互通」。
- **命令行版 dsh**：`dsh plugin --profile web add <解压目录>`。

### 为什么不要用 GitHub 地址直装

pnpm 解析 Git 依赖要调 `git ls-remote`。已经装了 Git 但 App 仍报
`'git' is not recognized as an internal or external command`，是 App 进程的 PATH 里没有 `C:\Program Files\Git\cmd`：
加进系统 Path 后**完全退出** DSH 再开。国内直连 GitHub 还常 `ETIMEDOUT`，所以解压装本地目录最稳。

### 这一版改了什么

代码与 1.0.0 完全一致，46 项自测全绿。改的是发布链路：CI 自动打包 + 建 Release + 传附件，附件名统一 ASCII（带中文的名字会被 GitHub 附件接口吞成 `-1.0.1.zip`）。装法修正见 1.0.1 的说明。

### 校验

附件 `dsh-conv-bridge-1.0.2.zip` 由 CI 在打 tag 时现场打包，内含 19 个文件：`package.json`、`cordis.patch.yml`、`index.js`、`lib/`（7 个模块）、`tests/run.mjs`、README、CHANGELOG、LICENSE、`config.example.json`、`安装-Windows.bat`。

MIT，零依赖，纯 JavaScript。接口、安全、数据目录见 README。
