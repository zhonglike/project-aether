#Requires -Version 5.1
# Project Aether 2.0 — update a Windows deployment in place.
#
# Records the current HEAD as a rollback point, pulls the latest main
# (or a release tag with -Release), reinstalls dependencies, rebuilds
# editor + player, restarts the engine, and verifies health. The data
# dir and .env are never touched. On failure it prints the rollback
# command. For non-git (zip) installs it prints the manual replacement
# steps and rebuilds with -NoPull.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1 -Release v0.1.0-p4
#   powershell -ExecutionPolicy Bypass -File deploy\windows\update.ps1 -DryRun
[CmdletBinding()]
param(
    [string]$InstallDir,
    [string]$Release,
    [switch]$NoPull,
    [switch]$DryRun
)

. (Join-Path $PSScriptRoot 'aether-common.ps1')

$Root = Get-AetherRoot -InstallDir $InstallDir
$EnvMap = Read-AetherEnv -Root $Root
$DataDir = Resolve-AetherDataDir -Root $Root -EnvMap $EnvMap
$BackendHost = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_BACKEND_HOST' -Default '127.0.0.1'
$BackendPort = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_BACKEND_PORT' -Default '8000'

$git = Resolve-ToolPath 'git'
$hasGitCheckout = ($git -and (Test-Path -LiteralPath (Join-Path $Root '.git')))
$prevSha = $null
if ($hasGitCheckout) {
    $shaResult = Invoke-NativeCommand -FilePath $git -ArgumentList @('rev-parse', 'HEAD') -WorkingDirectory $Root -TimeoutSeconds 30 -AllowFailure -Description 'git rev-parse HEAD'
    $prevSha = $shaResult.StdOut.Trim()
}

if ($DryRun) {
    Write-AetherLog 'dry-run: no changes made. Plan:'
    Write-AetherLog "  current HEAD (rollback point): $(if ($prevSha) { $prevSha } else { '(not a git checkout)' })"
    if ($NoPull) { Write-AetherLog '  1. skip pull (-NoPull); rebuild current tree' }
    elseif ($hasGitCheckout -and $Release) { Write-AetherLog "  1. git fetch --tags; git checkout $Release" }
    elseif ($hasGitCheckout) { Write-AetherLog '  1. git fetch; git checkout main; git pull --ff-only' }
    else { Write-AetherLog '  1. STOP: not a git checkout — replace files from a release zip manually, then re-run with -NoPull' }
    Write-AetherLog '  2. stop engine (stop.ps1)'
    Write-AetherLog '  3. pnpm install --frozen-lockfile; rebuild player + editor; pip install backend'
    Write-AetherLog '  4. start engine (start.ps1); verify /api/health'
    Write-AetherLog '  5. on failure: print rollback command (git checkout <prevSha>; update.ps1 -NoPull)'
    exit 0
}

Invoke-AetherUpdateCheck -Root $Root -DataDir $DataDir

if (-not $NoPull -and -not $hasGitCheckout) {
    Write-Host 'This install is not a git checkout, so update.ps1 cannot pull automatically.'
    Write-Host 'Manual zip update:'
    Write-Host '  1. Download the new release zip from https://github.com/zhonglike/project-aether/releases'
    Write-Host "  2. Stop the engine: powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\stop.ps1`""
    Write-Host "  3. Extract the zip over $Root, keeping your .env and data folder."
    Write-Host "  4. Rebuild: powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\update.ps1`" -NoPull"
    exit 1
}

if ($prevSha) {
    $rollbackFile = Join-Path $DataDir 'rollback-points.txt'
    $stamp = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ssK')
    Add-Content -LiteralPath $rollbackFile -Value "$stamp $prevSha"
    Write-AetherLog "rollback point recorded: $prevSha (see $rollbackFile)"
}

function Show-Rollback {
    if ($prevSha) {
        Write-Host "Rollback: git -C `"$Root`" checkout $prevSha"
        Write-Host "          powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\update.ps1`" -NoPull"
    } else {
        Write-Host 'Rollback: restore the previous release zip over the install dir (keep .env and data), then run update.ps1 -NoPull.'
    }
}

& (Join-Path $PSScriptRoot 'stop.ps1') -InstallDir $Root

try {
    if (-not $NoPull) {
        [void](Invoke-NativeCommand -FilePath $git -ArgumentList @('fetch', '--tags', 'origin') -WorkingDirectory $Root -TimeoutSeconds 300 -Description 'git fetch')
        if ($Release) {
            [void](Invoke-NativeCommand -FilePath $git -ArgumentList @('checkout', $Release) -WorkingDirectory $Root -TimeoutSeconds 120 -Description "git checkout $Release")
        } else {
            [void](Invoke-NativeCommand -FilePath $git -ArgumentList @('checkout', 'main') -WorkingDirectory $Root -TimeoutSeconds 120 -Description 'git checkout main')
            [void](Invoke-NativeCommand -FilePath $git -ArgumentList @('pull', '--ff-only') -WorkingDirectory $Root -TimeoutSeconds 300 -Description 'git pull --ff-only')
        }
    }

    $pnpm = Resolve-ToolPath 'pnpm'
    if (-not $pnpm) { throw 'pnpm not found. Run install.ps1 first.' }
    Write-AetherLog 'pnpm install --frozen-lockfile ...'
    [void](Invoke-NativeCommand -FilePath $pnpm -ArgumentList @('install', '--frozen-lockfile') -WorkingDirectory $Root -TimeoutSeconds 1200 -Description 'pnpm install')
    Write-AetherLog 'rebuilding player + editor ...'
    [void](Invoke-NativeCommand -FilePath $pnpm -ArgumentList @('--filter', '@aether/player', 'build') -WorkingDirectory $Root -TimeoutSeconds 900 -Description 'build player')
    [void](Invoke-NativeCommand -FilePath $pnpm -ArgumentList @('--filter', '@aether/editor', 'exec', 'vite', 'build', '--base=./') -WorkingDirectory $Root -TimeoutSeconds 900 -Description 'build editor')

    $venvPython = Join-Path $Root 'services\backend\.venv\Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $venvPython)) { throw 'Backend venv missing. Run install.ps1 first.' }
    Write-AetherLog 'updating backend dependencies ...'
    [void](Invoke-NativeCommand -FilePath $venvPython -ArgumentList @('-m', 'pip', 'install', '-e', 'services\backend') -WorkingDirectory $Root -TimeoutSeconds 900 -Description 'pip install backend')
} catch {
    Write-Host "Update failed during fetch/build: $($_.Exception.Message)"
    Show-Rollback
    Write-Host 'Attempting to restart the previous version ...'
    [void](Invoke-AetherScript -ScriptName 'start.ps1' -ArgumentList @('-InstallDir', $Root) -TimeoutSeconds 180)
    exit 1
}

[void](Invoke-AetherScript -ScriptName 'start.ps1' -ArgumentList @('-InstallDir', $Root) -TimeoutSeconds 180)
if (-not (Test-HttpOk -Url "http://${BackendHost}:${BackendPort}/api/health" -TimeoutSeconds 10)) {
    Write-Host 'Backend health check FAILED after update. See logs under the data dir.'
    Show-Rollback
    exit 1
}

$newSha = $prevSha
if ($hasGitCheckout) {
    $shaResult = Invoke-NativeCommand -FilePath $git -ArgumentList @('rev-parse', 'HEAD') -WorkingDirectory $Root -TimeoutSeconds 30 -AllowFailure -Description 'git rev-parse HEAD'
    $newSha = $shaResult.StdOut.Trim()
}
Write-AetherLog "updated $prevSha -> $newSha. Data dir untouched; rollback point kept in data\rollback-points.txt."
