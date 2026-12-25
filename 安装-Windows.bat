@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ==== 对话互通插件 · 装进 Windows 上的 dsh ====
echo.
echo 注意：装之前先把 dsh / 桌面端完全退出。
echo.

where dsh >nul 2>nul
if errorlevel 1 (
  echo 没找到 dsh 命令。先在 PowerShell / CMD 里装：
  echo    npm i -g @deepseek-ai/dsh
  pause
  exit /b 1
)

echo 正在装进 web profile ...
dsh plugin --profile web add .
if errorlevel 1 (
  echo.
  echo web profile 没成功。如果你平时用的是 desktop profile，先退出桌面端再运行：
  echo    dsh plugin --profile desktop add .
  pause
  exit /b 1
)

echo.
echo 装好了。确认一下：
dsh --profile web --dump-config | findstr /C:"conv-bridge"
echo.
echo 然后重启 dsh，浏览器打开 http://127.0.0.1:47800 就能看到状态页。
pause
