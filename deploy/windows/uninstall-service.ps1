#Requires -Version 5.1
# Project Aether 2.0 — remove the Windows logon service (Scheduled Task).
#
# Stops the Scheduled Task, unregisters it, and stops the engine
# processes via stop.ps1. Project data and .env are left untouched.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall-service.ps1
[CmdletBinding()]
param(
    [string]$InstallDir,
    [string]$TaskName = 'ProjectAether'
)

. (Join-Path $PSScriptRoot 'aether-common.ps1')

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
    if ($task.State -eq 'Running') {
        Write-AetherLog "stopping Scheduled Task '$TaskName' ..."
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-AetherLog "Scheduled Task '$TaskName' removed."
} else {
    Write-AetherLog "Scheduled Task '$TaskName' not found (already removed?)."
}

& (Join-Path $PSScriptRoot 'stop.ps1') -InstallDir $InstallDir
Write-AetherLog 'service uninstall complete. Data dir and .env were not touched.'
