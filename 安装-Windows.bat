@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================================
echo   对话互通插件 · Windows 安装
echo ============================================================
echo.
echo 这个文件夹的路径（桌面版 App 里要填的就是它）：
echo   %~dp0
echo.

where dsh >nul 2>nul
if errorlevel 1 goto NODSH

echo [1/3] 先试命令行版 dsh（web profile）...
dsh plugin --profile web add "%~dp0." > "%TEMP%\conv-bridge-install.log" 2>&1
if errorlevel 1 goto FAILED

echo [2/3] 装好了，检查配置：
dsh --profile web --dump-config | findstr /C:"conv-bridge"
echo.
echo [3/3] 完成。重启 dsh 后打开 http://127.0.0.1:47800 能看到状态页。
pause
exit /b 0

:FAILED
echo 命令行安装没成功，最后几行是：
echo ------------------------------------------------------------
powershell -NoProfile -Command "Get-Content -Path \"$env:TEMP\conv-bridge-install.log\" -Tail 12"
echo ------------------------------------------------------------
echo.
echo 如果你用的是 DSH 桌面版 App，这样装（命令行改不动桌面版的 profile）：
echo   1. 打开 App  → 设置 → 插件 → 添加插件 → 安装第三方插件
echo   2. 在「包名或地址」里粘贴这一行的路径：
echo        %~dp0
echo   3. 按提示重启 DSH
echo.
echo 想用 GitHub 地址装的话，本机必须先装 Git（https://git-scm.com/download/win），
echo 否则 pnpm 解析 Git 依赖会报 git: command not found。
echo   地址：https://github.com/xiaoyudedouge/dsh-conv-bridge
echo.
pause
exit /b 1

:NODSH
echo 没找到 dsh 命令，说明这台机器没装命令行版 dsh。
echo.
echo 用桌面版 App 的话，这样装：
echo   1. 打开 App → 设置 → 插件 → 添加插件 → 安装第三方插件
echo   2. 在「包名或地址」里粘贴这一行的路径：
echo        %~dp0
echo   3. 按提示重启 DSH
echo.
echo 想在命令行里用 dsh，先装：npm i -g @deepseek-ai/dsh
echo.
pause
exit /b 1
