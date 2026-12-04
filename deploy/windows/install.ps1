#Requires -Version 5.1
# Project Aether 2.0 — Windows installer (idempotent, script-based).
#
# Installs: pnpm (corepack), Node/Python dependencies, editor+player
# builds, data dir, .env. It does NOT silently install system software:
# missing Node/Python/Git produce download links and a clear stop, unless
# -InstallDeps is given (explicit opt-in to winget installs).
#
# This is a script-based deployment package, not an NSIS/MSI installer.
#
# Usage (from the repository root):
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1 -DryRun
#   powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1 -InstallDeps
#
# If script execution is blocked, either use -ExecutionPolicy Bypass as
# above (per-invocation, recommended) or run once:
#   Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
[CmdletBinding()]
param(
    [string]$InstallDir,
    [switch]$InstallDeps,
    [switch]$DryRun,
    [switch]$NoStart
)

. (Join-Path $PSScriptRoot 'aether-common.ps1')

$Root = Get-AetherRoot -InstallDir $InstallDir
$NodeDownload = 'https://nodejs.org/en/download (LTS, 20 or newer)'
$PythonDownload = 'https://www.python.org/downloads/windows/ (3.11 or newer; tick "Add python.exe to PATH" or install the py launcher)'
$GitDownload = 'https://git-scm.com/download/win'

function Get-NodeMajor {
    $node = Resolve-ToolPath 'node'
    if (-not $node) { return $null }
    try {
        $result = Invoke-NativeCommand -FilePath $node -ArgumentList @('--version') -TimeoutSeconds 15 -AllowFailure -Description 'node --version'
        if ($result.StdOut -match 'v(\d+)\.') { return [int]$Matches[1] }
    } catch { }
    return $null
}

function Get-PythonExe {
    # Prefer the py launcher; the Microsoft Store "python" stub fails the
    # version probe below and is therefore treated as missing.
    $candidates = @()
    $py = Resolve-ToolPath 'py'
    if ($py) { $candidates += , @($py, @('-3')) }
    $python = Resolve-ToolPath 'python'
    if ($python) { $candidates += , @($python, @()) }
    foreach ($candidate in $candidates) {
        $exe = $candidate[0]
        $prefix = $candidate[1]
        try {
            $probeArgs = $prefix + @('-c', 'import sys; print(sys.executable); print("%d.%d" % sys.version_info[:2])')
            $result = Invoke-NativeCommand -FilePath $exe -ArgumentList $probeArgs -TimeoutSeconds 20 -AllowFailure -Description 'python version probe'
            $lines = $result.StdOut.Trim() -split "`r?`n"
            if ($lines.Count -ge 2 -and $lines[1] -match '^(\d+)\.(\d+)$') {
                $major = [int]$Matches[1]
                $minor = [int]$Matches[2]
                if ($major -gt 3 -or ($major -eq 3 -and $minor -ge 11)) {
                    return [pscustomobject]@{ Exe = $lines[0].Trim(); Version = $lines[1] }
                }
            }
        } catch { }
    }
    return $null
}

function Update-SessionPath {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = "$machine;$user"
}

function Install-WithWinget {
    param([Parameter(Mandatory = $true)][string]$Id, [Parameter(Mandatory = $true)][string]$Label)
    $winget = Resolve-ToolPath 'winget'
    if (-not $winget) {
        throw "winget not found; cannot auto-install $Label. Install it manually and re-run."
    }
    Write-AetherLog "winget install $Label ($Id) ..."
    [void](Invoke-NativeCommand -FilePath $winget -ArgumentList @('install', '--id', $Id, '-e', '--accept-source-agreements', '--accept-package-agreements') -TimeoutSeconds 900 -Description "winget install $Id")
    Update-SessionPath
}

Write-AetherLog "install dir: $Root"
if ($Root.Length -gt 100) {
    Write-AetherLog "WARNING: install path is long ($($Root.Length) chars). node_modules has deep paths; a short path such as C:\aether avoids Windows long-path issues."
}

$nodeMajor = Get-NodeMajor
if ($nodeMajor) { Write-AetherLog "node: v$nodeMajor" } else { Write-AetherLog 'node: MISSING or unusable' }
$pythonInfo = Get-PythonExe
if ($pythonInfo) { Write-AetherLog "python: $($pythonInfo.Version) ($($pythonInfo.Exe))" } else { Write-AetherLog 'python: MISSING or older than 3.11' }
$git = Resolve-ToolPath 'git'
if ($git) { Write-AetherLog "git: $git" } else { Write-AetherLog 'git: MISSING (only needed for git-based updates)' }

if ($DryRun) {
    Write-AetherLog 'dry-run: no changes made. Steps that would run:'
    if (-not $nodeMajor -or $nodeMajor -lt 20) {
        if ($InstallDeps) { Write-AetherLog '  1. winget install Node.js LTS' } else { Write-AetherLog "  1. STOP: install Node 20+ from $NodeDownload (or re-run with -InstallDeps)" }
    } else { Write-AetherLog '  1. Node OK' }
    if (-not $pythonInfo) {
        if ($InstallDeps) { Write-AetherLog '  2. winget install Python 3.12' } else { Write-AetherLog "  2. STOP: install Python 3.11+ from $PythonDownload (or re-run with -InstallDeps)" }
    } else { Write-AetherLog '  2. Python OK' }
    Write-AetherLog '  3. corepack enable; pnpm 12.25.1 (fallback: npm install -g pnpm)'
    Write-AetherLog '  4. pnpm install --frozen-lockfile'
    Write-AetherLog '  5. build player + editor (vite --base=./)'
    Write-AetherLog '  6. create services\backend\.venv; pip install backend deps'
    Write-AetherLog '  7. create data dir; write .env from .env.example if absent (existing .env preserved)'
    Write-AetherLog '  8. run startup update check once'
    if ($NoStart) { Write-AetherLog '  9. print start instructions (no auto-start)' } else { Write-AetherLog '  9. start backend + web server via start.ps1' }
    exit 0
}

# --- prerequisites -----------------------------------------------------------
if (-not $nodeMajor -or $nodeMajor -lt 20) {
    if ($InstallDeps) {
        Install-WithWinget -Id 'OpenJS.NodeJS.LTS' -Label 'Node.js LTS'
        $nodeMajor = Get-NodeMajor
    }
    if (-not $nodeMajor -or $nodeMajor -lt 20) {
        Write-Host "Node.js 20 or newer is required. Download: $NodeDownload"
        Write-Host 'After installing, open a NEW PowerShell window and re-run this script (or re-run with -InstallDeps to use winget).'
        exit 1
    }
}
if (-not $pythonInfo) {
    if ($InstallDeps) {
        Install-WithWinget -Id 'Python.Python.3.12' -Label 'Python 3.12'
        $pythonInfo = Get-PythonExe
    }
    if (-not $pythonInfo) {
        Write-Host "Python 3.11 or newer is required. Download: $PythonDownload"
        Write-Host 'After installing, open a NEW PowerShell window and re-run this script (or re-run with -InstallDeps to use winget).'
        exit 1
    }
}
if (-not $git) {
    if ($InstallDeps) {
        Install-WithWinget -Id 'Git.Git' -Label 'Git'
        $git = Resolve-ToolPath 'git'
    }
    if (-not $git) {
        Write-AetherLog "git not found (download: $GitDownload). Continuing: git is only required for update.ps1 git-based updates."
    }
}

# --- pnpm --------------------------------------------------------------------
$pnpm = Resolve-ToolPath 'pnpm'
if (-not $pnpm) {
    $corepack = Resolve-ToolPath 'corepack'
    if ($corepack) {
        Write-AetherLog 'enabling pnpm via corepack ...'
        [void](Invoke-NativeCommand -FilePath $corepack -ArgumentList @('enable') -TimeoutSeconds 120 -Description 'corepack enable')
        [void](Invoke-NativeCommand -FilePath $corepack -ArgumentList @('prepare', 'pnpm@12.25.1', '--activate') -TimeoutSeconds 180 -AllowFailure -Description 'corepack prepare pnpm')
        Update-SessionPath
        $pnpm = Resolve-ToolPath 'pnpm'
    }
}
if (-not $pnpm) {
    $npm = Resolve-ToolPath 'npm'
    if (-not $npm) { throw 'Neither corepack nor npm is available to provide pnpm. Reinstall Node.js LTS and re-run.' }
    Write-AetherLog 'installing pnpm via npm ...'
    [void](Invoke-NativeCommand -FilePath $npm -ArgumentList @('install', '-g', 'pnpm@12.25.1') -TimeoutSeconds 300 -Description 'npm install -g pnpm')
    Update-SessionPath
    $pnpm = Resolve-ToolPath 'pnpm'
}
if (-not $pnpm) { throw 'pnpm still not found after setup attempts. Open a new PowerShell window and re-run.' }
$pnpmVersion = Invoke-NativeCommand -FilePath $pnpm -ArgumentList @('--version') -TimeoutSeconds 30 -Description 'pnpm --version'
Write-AetherLog "pnpm: $($pnpmVersion.StdOut.Trim())"

# --- dependencies + builds ---------------------------------------------------
Write-AetherLog 'pnpm install --frozen-lockfile (first run can take several minutes) ...'
[void](Invoke-NativeCommand -FilePath $pnpm -ArgumentList @('install', '--frozen-lockfile') -WorkingDirectory $Root -TimeoutSeconds 1200 -Description 'pnpm install')

Write-AetherLog 'building player ...'
[void](Invoke-NativeCommand -FilePath $pnpm -ArgumentList @('--filter', '@aether/player', 'build') -WorkingDirectory $Root -TimeoutSeconds 900 -Description 'build player')

Write-AetherLog 'building editor ...'
[void](Invoke-NativeCommand -FilePath $pnpm -ArgumentList @('--filter', '@aether/editor', 'exec', 'vite', 'build', '--base=./') -WorkingDirectory $Root -TimeoutSeconds 900 -Description 'build editor')

# --- Python backend venv -----------------------------------------------------
$venvDir = Join-Path $Root 'services\backend\.venv'
$venvPython = Join-Path $venvDir 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venvPython)) {
    Write-AetherLog 'creating Python venv ...'
    [void](Invoke-NativeCommand -FilePath $pythonInfo.Exe -ArgumentList @('-m', 'venv', $venvDir) -WorkingDirectory $Root -TimeoutSeconds 300 -Description 'create venv')
}
Write-AetherLog 'installing backend dependencies ...'
[void](Invoke-NativeCommand -FilePath $venvPython -ArgumentList @('-m', 'pip', 'install', '--upgrade', 'pip') -WorkingDirectory $Root -TimeoutSeconds 600 -Description 'pip upgrade')
[void](Invoke-NativeCommand -FilePath $venvPython -ArgumentList @('-m', 'pip', 'install', '-e', 'services\backend') -WorkingDirectory $Root -TimeoutSeconds 900 -Description 'pip install backend')

# --- data dir + .env ----------------------------------------------------------
$envMap = Read-AetherEnv -Root $Root
$dataDir = Resolve-AetherDataDir -Root $Root -EnvMap $envMap
foreach ($dir in @($dataDir, (Join-Path $dataDir 'logs'), (Join-Path $dataDir 'run'))) {
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
}
$envFile = Join-Path $Root '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '.env.example') -Destination $envFile
    Write-AetherLog "created .env from .env.example (review it before any public exposure)"
} else {
    Write-AetherLog 'existing .env preserved'
}

Invoke-AetherUpdateCheck -Root $Root -DataDir $dataDir

Write-AetherLog 'install complete.'
if ($NoStart) {
    Write-Host ''
    Write-Host 'Start the engine with:'
    Write-Host "  powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\start.ps1`""
    Write-Host 'Then open http://127.0.0.1:8080/ (editor) or http://127.0.0.1:8080/player/ (player).'
    Write-Host 'Optional logon service: install-service.ps1. Full guide: docs\DEPLOY_WINDOWS.md'
} else {
    $startResult = Invoke-AetherScript -ScriptName 'start.ps1' -ArgumentList @('-InstallDir', $Root) -TimeoutSeconds 180
    if ($startResult.ExitCode -ne 0) {
        Write-Host 'Install finished, but auto-start reported a problem (see output above).'
        Write-Host "Fix it, then run: powershell -ExecutionPolicy Bypass -File `"$PSScriptRoot\start.ps1`""
        exit 1
    }
}
