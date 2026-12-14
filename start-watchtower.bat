@echo off
setlocal
chcp 65001 >nul

cd /d "%~dp0"

set "POWERSHELL_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%POWERSHELL_EXE%" set "POWERSHELL_EXE=powershell"

"%POWERSHELL_EXE%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-watchtower.ps1"

echo.
echo Watchtower 已停止或启动失败。按任意键关闭这个窗口。
pause >nul
