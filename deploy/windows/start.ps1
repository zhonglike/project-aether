#Requires -Version 5.1
# Project Aether 2.0 — start the Windows deployment.
#
# Runs the mandatory startup update check first (non-blocking), then
# starts the Python backend (which spawns per-scene Core Host processes)
# and the static web server (editor + player + /api proxy) as background
# processes with PID files and logs under <data>\logs.
#
# -Foreground supervises both processes and restarts them on exit; the
# Scheduled Task service mode (install-service.ps1) uses it.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\start.ps1
[CmdletBinding()]
param(
    [string]$InstallDir,
    [switch]$Foreground
)

. (Join-Path $PSScriptRoot 'aether-common.ps1')

$Root = Get-AetherRoot -InstallDir $InstallDir
$EnvMap = Read-AetherEnv -Root $Root
$DataDir = Resolve-AetherDataDir -Root $Root -EnvMap $EnvMap
$BackendHost = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_BACKEND_HOST' -Default '127.0.0.1'
$BackendPort = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_BACKEND_PORT' -Default '8000'
$WebHost = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_WEB_HOST' -Default '127.0.0.1'
$WebPort = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_WEB_PORT' -Default '8080'
$DevMode = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_DEV' -Default '1'

foreach ($dir in @($DataDir, (Join-Path $DataDir 'logs'), (Join-Path $DataDir 'run'))) {
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
}

$VenvPython = Join-Path $Root 'services\backend\.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $VenvPython)) {
    Write-Host 'Backend venv not found. Run install.ps1 first:'
    Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\install.ps1`""
    exit 1
}
$NodeExe = Resolve-ToolPath 'node'
if (-not $NodeExe) {
    Write-Host 'node.exe not found on PATH. Install Node.js 20+ and re-run (see install.ps1).'
    exit 1
}
$EditorIndex = Join-Path $Root 'apps\editor\dist\index.html'
if (-not (Test-Path -LiteralPath $EditorIndex)) {
    Write-Host 'Editor build not found (apps\editor\dist). Run install.ps1 to build it.'
    exit 1
}

# Mandatory startup update check (owner rule): runs before every start,
# tells the human when an update exists, never blocks startup.
Invoke-AetherUpdateCheck -Root $Root -DataDir $DataDir

$env:AETHER_DATA_DIR = $DataDir
$env:AETHER_DEV = $DevMode
$env:AETHER_INSTALL_DIR = $Root
$env:AETHER_BACKEND_HOST = $BackendHost
$env:AETHER_BACKEND_PORT = $BackendPort
$env:AETHER_WEB_HOST = $WebHost
$env:AETHER_WEB_PORT = $WebPort

$script:BackendPidFile = Get-PidFilePath -DataDir $DataDir -Name 'backend'
$script:WebPidFile = Get-PidFilePath -DataDir $DataDir -Name 'web'

function Start-Backend {
    $existingPid = Read-PidFile -Path $script:BackendPidFile
    if (Test-AetherProcessAlive -ProcessId $existingPid -ExpectedNames @('python')) {
        Write-AetherLog "backend already running (PID $existingPid)"
        return $existingPid
    }
    $outLog = Join-Path $DataDir 'logs\backend.out.log'
    $errLog = Join-Path $DataDir 'logs\backend.err.log'
    $proc = Start-Process -FilePath $VenvPython -ArgumentList @('-m', 'uvicorn', 'app.main:app', '--app-dir', 'services\backend', '--host', $BackendHost, '--port', $BackendPort) -WorkingDirectory $Root -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru
    Set-Content -LiteralPath $script:BackendPidFile -Value $proc.Id
    Write-AetherLog "backend started (PID $($proc.Id), http://${BackendHost}:${BackendPort})"
    return $proc.Id
}

function Start-Web {
    $existingPid = Read-PidFile -Path $script:WebPidFile
    if (Test-AetherProcessAlive -ProcessId $existingPid -ExpectedNames @('node')) {
        Write-AetherLog "web server already running (PID $existingPid)"
        return $existingPid
    }
    $serveScript = Join-Path $PSScriptRoot 'serve.mjs'
    $outLog = Join-Path $DataDir 'logs\web.out.log'
    $errLog = Join-Path $DataDir 'logs\web.err.log'
    $proc = Start-Process -FilePath $NodeExe -ArgumentList @("`"$serveScript`"") -WorkingDirectory $Root -RedirectStandardOutput $outLog -RedirectStandardError $errLog -WindowStyle Hidden -PassThru
    Set-Content -LiteralPath $script:WebPidFile -Value $proc.Id
    Write-AetherLog "web server started (PID $($proc.Id), http://${WebHost}:${WebPort})"
    return $proc.Id
}

function Show-LogTail {
    param([string]$Path, [int]$Lines = 20)
    if (Test-Path -LiteralPath $Path) {
        Write-Host "--- tail of $Path ---"
        Get-Content -LiteralPath $Path -Tail $Lines | ForEach-Object { Write-Host $_ }
    }
}

$backendPid = Start-Backend
$backendOk = Wait-HttpOk -Url "http://${BackendHost}:${BackendPort}/api/health" -TimeoutSeconds 45 -Description 'backend'
if (-not $backendOk) {
    Show-LogTail -Path (Join-Path $DataDir 'logs\backend.err.log')
    Show-LogTail -Path (Join-Path $DataDir 'logs\backend.out.log')
    Write-Host 'Backend failed to start. Fix the error above, then re-run start.ps1.'
    exit 1
}

$webPid = Start-Web
$webOk = Wait-HttpOk -Url "http://${WebHost}:${WebPort}/" -TimeoutSeconds 30 -Description 'web server'
if (-not $webOk) {
    Show-LogTail -Path (Join-Path $DataDir 'logs\web.err.log')
    Show-LogTail -Path (Join-Path $DataDir 'logs\web.out.log')
    Write-Host 'Web server failed to start. The backend is still running; fix the error above and re-run start.ps1.'
    exit 1
}

Write-AetherLog 'Aether is running.'
Write-Host "  Editor:  http://${WebHost}:${WebPort}/"
Write-Host "  Player:  http://${WebHost}:${WebPort}/player/"
Write-Host "  Backend: http://${BackendHost}:${BackendPort}/api/health"
Write-Host "  Status:  powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\status.ps1`""
Write-Host "  Stop:    powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\stop.ps1`""
Write-Host "  Logs:    $(Join-Path $DataDir 'logs')"

if ($Foreground) {
    Write-AetherLog 'supervising (Ctrl+C stops supervision; use stop.ps1 to stop the engine)'
    $backendRestarts = 0
    $webRestarts = 0
    $stableSince = Get-Date
    while ($true) {
        Start-Sleep -Seconds 5
        if (((Get-Date) - $stableSince).TotalMinutes -gt 5) {
            $backendRestarts = 0
            $webRestarts = 0
            $stableSince = Get-Date
        }
        $currentBackendPid = Read-PidFile -Path $script:BackendPidFile
        if (-not (Test-AetherProcessAlive -ProcessId $currentBackendPid -ExpectedNames @('python'))) {
            $backendRestarts++
            Write-AetherLog "backend exited; restarting (attempt $backendRestarts)"
            if ($backendRestarts -gt 10) {
                Write-AetherLog 'backend restarted too often; giving up supervision. Check logs.'
                exit 1
            }
            [void](Start-Backend)
            [void](Wait-HttpOk -Url "http://${BackendHost}:${BackendPort}/api/health" -TimeoutSeconds 45 -Description 'backend')
            $stableSince = Get-Date
        }
        $currentWebPid = Read-PidFile -Path $script:WebPidFile
        if (-not (Test-AetherProcessAlive -ProcessId $currentWebPid -ExpectedNames @('node'))) {
            $webRestarts++
            Write-AetherLog "web server exited; restarting (attempt $webRestarts)"
            if ($webRestarts -gt 10) {
                Write-AetherLog 'web server restarted too often; giving up supervision. Check logs.'
                exit 1
            }
            [void](Start-Web)
            [void](Wait-HttpOk -Url "http://${WebHost}:${WebPort}/" -TimeoutSeconds 30 -Description 'web server')
            $stableSince = Get-Date
        }
    }
}
