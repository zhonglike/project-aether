#Requires -Version 5.1
# Project Aether 2.0 — install the Windows logon service (Scheduled Task).
#
# Registers a per-user Scheduled Task that runs start.ps1 -Foreground at
# logon: the supervisor starts backend + web server and restarts them if
# they exit. No administrator rights and no extra downloads are needed.
# The startup update check still runs on every start (start.ps1 does it).
#
# Alternative: if you prefer a real Windows service, NSSM
# (https://nssm.cc) can wrap the same command:
#   nssm install ProjectAether powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<install>\deploy\windows\start.ps1" -Foreground
# That route is documented only; this script installs the Scheduled Task.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1 -StartNow
[CmdletBinding()]
param(
    [string]$InstallDir,
    [string]$TaskName = 'ProjectAether',
    [switch]$StartNow
)

. (Join-Path $PSScriptRoot 'aether-common.ps1')

$Root = Get-AetherRoot -InstallDir $InstallDir
$StartScript = Join-Path $PSScriptRoot 'start.ps1'
if (-not (Test-Path -LiteralPath $StartScript)) { throw "start.ps1 not found at $StartScript" }

$currentUser = "$env:USERDOMAIN\$env:USERNAME"
$powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

$action = New-ScheduledTaskAction -Execute $powershellExe -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartScript`" -Foreground -InstallDir `"$Root`"" -WorkingDirectory $Root
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $currentUser
$principal = New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 365)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Project Aether 2.0 engine (backend + web server, supervised; startup update check runs on every start)' -Force | Out-Null

Write-AetherLog "Scheduled Task '$TaskName' registered for $currentUser (runs at logon)."
Write-Host ("  Start now:  Start-ScheduledTask -TaskName " + $TaskName)
Write-Host ("  Status:     powershell -ExecutionPolicy Bypass -File `"" + (Join-Path $PSScriptRoot 'status.ps1') + "`"")
Write-Host ("  Remove:     powershell -ExecutionPolicy Bypass -File `"" + (Join-Path $PSScriptRoot 'uninstall-service.ps1') + "`"")

if ($StartNow) {
    Start-ScheduledTask -TaskName $TaskName
    Write-AetherLog 'task started; give it a few seconds, then run status.ps1'
}
