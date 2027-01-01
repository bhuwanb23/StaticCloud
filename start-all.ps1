<#
.SYNOPSIS
  StaticCloud one-command dev startup: checks prerequisites, installs
  dependencies if missing, rebuilds the shared package if stale, starts
  the API (:3000) and Web (:5173) servers detached, waits for health,
  verifies login, and prints the access details.

.DESCRIPTION
  Idempotent: servers that are already healthy are reused as-is.
  Use -Restart to kill whatever holds the dev ports and start clean.
  Use -Stop to stop both servers. Servers are launched detached (via
  WMI), so they keep running after this script / terminal exits.
  Logs land in ./.logs (self-registered in .gitignore).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\start-all.ps1
  powershell -ExecutionPolicy Bypass -File .\start-all.ps1 -Restart
  powershell -ExecutionPolicy Bypass -File .\start-all.ps1 -Stop
#>
param(
  [switch]$Restart,
  [switch]$Stop,
  [switch]$NoBrowser,
  [int]$TimeoutSec = 120
)

$ErrorActionPreference = 'Continue'

$Root      = $PSScriptRoot
$ApiDir    = Join-Path $Root 'apps\api'
$WebDir    = Join-Path $Root 'apps\web'
$SharedDir = Join-Path $Root 'packages\shared'
$LogDir    = Join-Path $Root '.logs'
$ApiPort   = 3000
$WebPort   = 5173
$ApiHealth = "http://localhost:$ApiPort/api/v1/health/ready"
$WebUrl    = "http://localhost:$WebPort/admin"
$ApiLog    = Join-Path $LogDir 'api.log'
$WebLog    = Join-Path $LogDir 'web.log'
$DevUser   = if ($env:STATICCLOUD_DEV_USERNAME) { $env:STATICCLOUD_DEV_USERNAME } else { 'rootadmin' }
$DevPass   = if ($env:STATICCLOUD_DEV_PASSWORD) { $env:STATICCLOUD_DEV_PASSWORD } else { 'RootPass!12345' }

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg)   { Write-Host "    [ok] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "    [!]  $msg" -ForegroundColor Yellow }
function Write-Fail($msg) { Write-Host "    [x]  $msg" -ForegroundColor Red }

function Test-Endpoint([string]$Url) {
  try {
    $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 4
    return $r.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Wait-Endpoint([string]$Url, [string]$Label, [int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    if (Test-Endpoint $Url) { Write-Ok "$Label responding at $Url"; return $true }
    Start-Sleep -Seconds 2
  }
  Write-Fail "$Label did not become ready within ${TimeoutSec}s (see log)"
  return $false
}

function Get-PortPids([int]$Port) {
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if (-not $conns) { return @() }
  return @($conns | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -gt 0 })
}

function Stop-Port([int]$Port, [string]$Label) {
  foreach ($pidToKill in (Get-PortPids $Port)) {
    Write-Warn "Stopping $Label listener pid $pidToKill on port $Port"
    taskkill /PID $pidToKill /T /F | Out-Null
  }
}

function Start-Detached([string]$WorkingDir, [string]$LogFile) {
  $cmd = "cmd /c npm run dev > `"$LogFile`" 2>&1"
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine      = $cmd
    CurrentDirectory = $WorkingDir
  }
  if ($r.ReturnValue -ne 0) { throw "Failed to launch in $WorkingDir (WMI rc=$($r.ReturnValue))" }
  return $r.ProcessId
}

function Stop-StaleApiWatchers {
  # A tsx-watch parent can outlive its dead server child and stall later
  # launches; sweep project API watchers that hold no healthy listener.
  $stale = Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'node.exe' -and
    $_.CommandLine -match 'tsx' -and
    $_.CommandLine -match [regex]::Escape($Root)
  }
  foreach ($proc in $stale) {
    Write-Warn "Stopping stale API watcher pid $($proc.ProcessId)"
    taskkill /PID $proc.ProcessId /T /F | Out-Null
  }
}

function Ensure-Server([string]$Label, [int]$Port, [string]$Url, [string]$Dir, [string]$LogFile) {
  if (Test-Endpoint $Url) {
    Write-Ok "$Label already running and healthy on port $Port"
    return $true
  }
  # Two attempts: cold boots and zombie-process stalls are common enough
  # on dev machines that one clean retry is worth it.
  for ($attempt = 1; $attempt -le 2; $attempt++) {
    $pids = Get-PortPids $Port
    if ($pids.Count -gt 0) {
      Write-Warn "Port $Port is held by pid(s) $($pids -join ', ') but not responding healthy - stopping stale process"
      Stop-Port $Port $Label
      Start-Sleep -Seconds 2
    }
    if ($Label -eq 'API') { Stop-StaleApiWatchers }
    Write-Step "Starting $Label (attempt $attempt, detached, log: $LogFile)"
    Start-Detached $Dir $LogFile | Out-Null
    if (Wait-Endpoint $Url $Label $TimeoutSec) { return $true }
    if ($attempt -eq 1) { Write-Warn "$Label did not come up - cleaning up and retrying once" }
  }
  return $false
}

# ---------------------------------------------------------------- banner
Write-Host "================================================================" -ForegroundColor Magenta
Write-Host " StaticCloud dev startup" -ForegroundColor Magenta
Write-Host "================================================================" -ForegroundColor Magenta

# ---------------------------------------------------------------- logs dir
New-Item -ItemType Directory -Path $LogDir -Force | Out-Null
$gitignore = Join-Path $Root '.gitignore'
if ((Test-Path $gitignore) -and -not (Select-String -Path $gitignore -Pattern '^\.logs/' -Quiet)) {
  Add-Content -Path $gitignore -Value "`n.logs/"
  Write-Ok "Added .logs/ to .gitignore"
}

# ---------------------------------------------------------------- stop mode
if ($Stop) {
  Write-Step "Stopping StaticCloud dev servers"
  Stop-Port $ApiPort 'API'
  Stop-Port $WebPort 'Web'
  Write-Ok "Stopped. Ports $ApiPort and $WebPort are free."
  exit 0
}

# ---------------------------------------------------------------- prerequisites
Write-Step "Checking prerequisites"
$node = Get-Command node -ErrorAction SilentlyContinue
$npm  = Get-Command npm -ErrorAction SilentlyContinue
if (-not $node -or -not $npm) {
  Write-Fail "Node.js / npm not found on PATH. Install Node 20+ from https://nodejs.org then re-run."
  exit 1
}
Write-Ok "node $(node --version) / npm $(npm --version)"

# ---------------------------------------------------------------- dependencies
Write-Step "Checking dependencies"
if (Test-Path (Join-Path $Root 'node_modules')) {
  Write-Ok "node_modules present (skipping install; delete it and re-run to reinstall)"
} else {
  Write-Warn "node_modules missing - running npm install at repo root (this can take a few minutes)"
  Push-Location $Root
  npm install
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { Write-Fail "npm install failed (exit $code)"; exit 1 }
  Write-Ok "dependencies installed"
}

# ---------------------------------------------------------------- shared build
Write-Step "Checking shared package build"
$distIndex = Join-Path $SharedDir 'dist\index.js'
$needsBuild = $false
if (-not (Test-Path $distIndex)) {
  $needsBuild = $true
} else {
  $distTime = (Get-Item $distIndex).LastWriteTime
  $newestSrc = Get-ChildItem (Join-Path $SharedDir 'src') -Recurse -File |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($newestSrc -and $newestSrc.LastWriteTime -gt $distTime) { $needsBuild = $true }
}
if ($needsBuild) {
  Write-Warn "shared package is stale - rebuilding"
  Push-Location $SharedDir
  npm run build
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { Write-Fail "shared build failed (exit $code)"; exit 1 }
  Write-Ok "shared package rebuilt"
} else {
  Write-Ok "shared package build is fresh"
}

# ---------------------------------------------------------------- restart mode
if ($Restart) {
  Write-Step "Restart mode: stopping anything on ports $ApiPort / $WebPort"
  Stop-Port $ApiPort 'API'
  Stop-Port $WebPort 'Web'
  Stop-StaleApiWatchers
  Start-Sleep -Seconds 2
}

# ---------------------------------------------------------------- servers
Write-Step "Ensuring servers are up"
$apiOk = Ensure-Server 'API' $ApiPort $ApiHealth $ApiDir $ApiLog
$webOk = Ensure-Server 'Web' $WebPort $WebUrl $WebDir $WebLog

# ---------------------------------------------------------------- login check
Write-Step "Verifying login ($DevUser)"
$loginOk = $false
try {
  $body = @{ username = $DevUser; password = $DevPass } | ConvertTo-Json -Compress
  $res = Invoke-WebRequest -Uri "http://localhost:$ApiPort/api/v1/auth/login" `
    -Method Post -Body $body -ContentType 'application/json' `
    -Headers @{ Origin = "http://localhost:$ApiPort" } -UseBasicParsing -TimeoutSec 10
  if ($res.StatusCode -eq 200) {
    $loginOk = $true
    Write-Ok "login works ($DevUser)"
  }
} catch {
  Write-Warn "login check failed: $($_.Exception.Message)"
  Write-Warn "Servers are up, but $DevUser could not sign in. The dev DB may not have this user yet - check $ApiLog"
}

# ---------------------------------------------------------------- summary
Write-Host "`n================================================================" -ForegroundColor Magenta
if ($apiOk -and $webOk) {
  Write-Host " READY" -ForegroundColor Green
} else {
  Write-Host " STARTUP INCOMPLETE - see failures above" -ForegroundColor Red
}
Write-Host "================================================================" -ForegroundColor Magenta
Write-Host "  App:      $WebUrl"
Write-Host "  Login:    $DevUser / $DevPass"
Write-Host "  API:      http://localhost:$ApiPort/api/v1/health/ready"
Write-Host "  Logs:     $ApiLog"
Write-Host "            $WebLog"
Write-Host "  Restart:  powershell -ExecutionPolicy Bypass -File .\start-all.ps1 -Restart"
Write-Host "  Stop:     powershell -ExecutionPolicy Bypass -File .\start-all.ps1 -Stop"
Write-Host ""

if ($apiOk -and $webOk -and -not $NoBrowser) {
  try { Start-Process $WebUrl } catch { Write-Warn "Could not open browser automatically: $($_.Exception.Message)" }
}

if ($apiOk -and $webOk) { exit 0 } else { exit 1 }
