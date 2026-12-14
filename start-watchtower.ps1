param(
  [switch]$Dev
)

$ErrorActionPreference = "Stop"

Set-Location -LiteralPath $PSScriptRoot

function Require-Command {
  param([string]$Name)
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "未找到 $Name。请先安装 Node.js，并确认 $Name 可以在终端里直接运行。"
  }
}

function Import-LocalEnv {
  $envFile = Join-Path $PSScriptRoot ".env.local"
  if (-not (Test-Path -LiteralPath $envFile)) {
    return
  }

  Get-Content -LiteralPath $envFile | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) {
      return
    }

    $parts = $line -split "=", 2
    if ($parts.Count -ne 2) {
      return
    }

    $key = $parts[0].Trim()
    $value = $parts[1].Trim()
    if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
      $value = $value.Substring(1, $value.Length - 2)
    }

    if ($key -match "^[A-Za-z_][A-Za-z0-9_]*$") {
      Set-Item -Path "Env:$key" -Value $value
    }
  }

  Write-Host "已读取本地配置：.env.local"
}

Require-Command "node"
Require-Command "npm"
Import-LocalEnv

$port = if ($env:WATCHTOWER_WEB_PORT) { $env:WATCHTOWER_WEB_PORT } else { "8788" }
$hostName = if ($env:WATCHTOWER_WEB_HOST) { $env:WATCHTOWER_WEB_HOST } else { "127.0.0.1" }
$url = "http://${hostName}:${port}"

# 检查端口是否已被运行中的实例占用
$existing = Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue
if ($existing) {
  Write-Host ""
  Write-Host "💡 提示：检测到端口 $port 已有服务在运行中，直接为您打开浏览器控制台..." -ForegroundColor Green
  Write-Host "控制台地址：$url"
  Write-Host ""
  Start-Process $url
  exit 0
}

if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot "node_modules"))) {
  Write-Host "首次启动：正在安装依赖..."
  & npm.cmd install
}

Write-Host ""
Write-Host "Watchtower MCP 视听与监控工作台即将启动"
Write-Host "项目目录：$PSScriptRoot"
Write-Host "控制台地址：$url"
Write-Host "停止服务：在这个窗口按 Ctrl+C"
Write-Host ""

if ($env:WATCHTOWER_SKIP_BROWSER_OPEN -ne "1") {
  Start-Process powershell -WindowStyle Hidden -ArgumentList @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-Command",
    "Start-Sleep -Seconds 3; Start-Process '$url'"
  )
}

if ($Dev) {
  Write-Host "模式：自动热重载开发模式 (Dev Hot Reload)"
  & npm.cmd run dev
} else {
  & npm.cmd run service
}
