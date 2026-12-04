#Requires -Version 5.1
# Project Aether 2.0 — stop the Windows deployment.
#
# Stops the web server and backend process trees recorded in the PID
# files. Core Host processes are children of the backend's scene
# authority design and normally exit with it; -ForceHosts additionally
# terminates any Core Host node processes belonging to this install dir
# (use after a backend crash left a host holding a scene lock).
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\stop.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\windows\stop.ps1 -ForceHosts
[CmdletBinding()]
param(
    [string]$InstallDir,
    [switch]$ForceHosts
)

. (Join-Path $PSScriptRoot 'aether-common.ps1')

$Root = Get-AetherRoot -InstallDir $InstallDir
$EnvMap = Read-AetherEnv -Root $Root
$DataDir = Resolve-AetherDataDir -Root $Root -EnvMap $EnvMap
$BackendPort = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_BACKEND_PORT' -Default '8000'
$WebPort = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_WEB_PORT' -Default '8080'

function Stop-ByPidFile {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [string[]]$ExpectedNames = @()
    )
    $pidFile = Get-PidFilePath -DataDir $DataDir -Name $Name
    $processId = Read-PidFile -Path $pidFile
    if (-not $processId) {
        Write-AetherLog "${Name}: no PID file (not running?)"
        return
    }
    if (Test-AetherProcessAlive -ProcessId $processId -ExpectedNames $ExpectedNames) {
        Write-AetherLog "${Name}: stopping PID $processId (process tree)"
        Stop-ProcessTree -ProcessId $processId
        $deadline = (Get-Date).AddSeconds(10)
        while ((Get-Date) -lt $deadline -and (Get-Process -Id $processId -ErrorAction SilentlyContinue)) {
            Start-Sleep -Milliseconds 300
        }
        if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
            Write-AetherLog "${Name}: WARNING PID $processId still alive after tree kill"
        } else {
            Write-AetherLog "${Name}: stopped"
        }
    } else {
        Write-AetherLog "${Name}: PID $processId not running (stale PID file removed)"
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

Stop-ByPidFile -Name 'web' -ExpectedNames @('node')
Stop-ByPidFile -Name 'backend' -ExpectedNames @('python')

if ($ForceHosts) {
    Write-AetherLog 'force-stopping Core Host processes for this install dir ...'
    $hosts = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
        $_.CommandLine -and $_.CommandLine.Contains('core-host') -and $_.CommandLine.Contains($Root)
    }
    if (-not $hosts) {
        Write-AetherLog 'no Core Host processes found'
    }
    foreach ($hostProc in $hosts) {
        Write-AetherLog "stopping Core Host PID $($hostProc.ProcessId)"
        Stop-ProcessTree -ProcessId ([int]$hostProc.ProcessId)
    }
}

foreach ($port in @($BackendPort, $WebPort)) {
    $listener = Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue
    if ($listener) {
        Write-AetherLog "WARNING: port $port still has a listener (PID $($listener[0].OwningProcess))"
    } else {
        Write-AetherLog "port $port free"
    }
}

Write-AetherLog 'stop complete.'
