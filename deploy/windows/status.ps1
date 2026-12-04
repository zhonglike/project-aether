#Requires -Version 5.1
# Project Aether 2.0 — Windows deployment status.
#
# Reports PID files, process liveness, listening ports, health checks,
# the last startup update-check result, the Scheduled Task service state
# (when installed), and recent log tails.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\status.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\windows\status.ps1 -NoLogs
[CmdletBinding()]
param(
    [string]$InstallDir,
    [int]$Tail = 10,
    [switch]$NoLogs,
    [string]$TaskName = 'ProjectAether'
)

. (Join-Path $PSScriptRoot 'aether-common.ps1')

$Root = Get-AetherRoot -InstallDir $InstallDir
$EnvMap = Read-AetherEnv -Root $Root
$DataDir = Resolve-AetherDataDir -Root $Root -EnvMap $EnvMap
$BackendHost = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_BACKEND_HOST' -Default '127.0.0.1'
$BackendPort = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_BACKEND_PORT' -Default '8000'
$WebHost = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_WEB_HOST' -Default '127.0.0.1'
$WebPort = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_WEB_PORT' -Default '8080'

Write-Host "Project Aether — Windows deployment status"
Write-Host "  Install dir: $Root"
Write-Host "  Data dir:    $DataDir"

function Show-ServiceStatus {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [string[]]$ExpectedNames = @(),
        [Parameter(Mandatory = $true)][string]$HealthUrl,
        [Parameter(Mandatory = $true)][int]$Port
    )
    $pidFile = Get-PidFilePath -DataDir $DataDir -Name $Name
    $processId = Read-PidFile -Path $pidFile
    $alive = Test-AetherProcessAlive -ProcessId $processId -ExpectedNames $ExpectedNames
    $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
    $healthy = Test-HttpOk -Url $HealthUrl -TimeoutSeconds 3
    $state = 'stopped'
    if ($alive -and $healthy) { $state = 'running (healthy)' }
    elseif ($alive) { $state = 'running (health check failing)' }
    elseif ($listener) { $state = 'port occupied by another process' }
    Write-Host "  ${Name}: $state"
    if ($processId) { Write-Host "    PID file: $processId" }
    if ($listener) { Write-Host "    Listening: port $Port (PID $($listener[0].OwningProcess))" } else { Write-Host "    Listening: port $Port not listening" }
    Write-Host "    Health: $HealthUrl -> $(if ($healthy) { 'OK' } else { 'no response' })"
}

Show-ServiceStatus -Name 'backend' -ExpectedNames @('python') -HealthUrl "http://${BackendHost}:${BackendPort}/api/health" -Port ([int]$BackendPort)
Show-ServiceStatus -Name 'web' -ExpectedNames @('node') -HealthUrl "http://${WebHost}:${WebPort}/" -Port ([int]$WebPort)

$statusFile = Join-Path $DataDir 'update-status.json'
Write-Host '  Last update check:'
if (Test-Path -LiteralPath $statusFile) {
    try {
        $status = Get-Content -LiteralPath $statusFile -Raw | ConvertFrom-Json
        Write-Host "    checkedAt: $($status.checkedAt)"
        Write-Host "    current: $($status.current)  latest: $($status.latest)"
        if ($status.updateAvailable) {
            Write-Host "    UPDATE AVAILABLE: $($status.url)"
            Write-Host '    Run update.ps1 when you choose; updating is optional.'
        } else {
            Write-Host '    up to date (or check skipped; see note)'
        }
        if ($status.note) { Write-Host "    note: $($status.note)" }
    } catch {
        Write-Host '    update-status.json unreadable'
    }
} else {
    Write-Host '    none recorded yet (start.ps1 runs the check on every start)'
}

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
    $info = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
    Write-Host "  Scheduled Task '$TaskName': $($task.State)"
    if ($info) {
        Write-Host "    Last run: $($info.LastRunTime) (result $($info.LastTaskResult)); next: $($info.NextRunTime)"
    }
} else {
    Write-Host "  Scheduled Task '$TaskName': not installed (optional; see install-service.ps1)"
}

if (-not $NoLogs) {
    foreach ($logName in @('backend.err.log', 'backend.out.log', 'web.err.log', 'web.out.log')) {
        $logPath = Join-Path $DataDir "logs\$logName"
        if (Test-Path -LiteralPath $logPath) {
            Write-Host "--- $logName (last $Tail lines) ---"
            Get-Content -LiteralPath $logPath -Tail $Tail | ForEach-Object { Write-Host $_ }
        }
    }
}
