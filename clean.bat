@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [clean] 未找到 Node.js，请先安装 Node.js 18+ 并加入 PATH。
  pause
  exit /b 1
)

node scripts\clean.js
if errorlevel 1 (
  echo.
  echo [clean] 清理失败，请查看上面的错误信息。
  pause
  exit /b 1
)

echo.
echo [clean] 清理完成。
pause
endlocal
