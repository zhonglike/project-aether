# Project Aether 2.0 — shared helpers for the Windows deployment scripts.
# Dot-sourced by install.ps1 / start.ps1 / stop.ps1 / status.ps1 /
# update.ps1 / install-service.ps1. Windows PowerShell 5.1 compatible:
# no PS7-only operators, all paths via Join-Path / $PSScriptRoot.

$ErrorActionPreference = 'Stop'

function Write-AetherLog {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host "[aether] $Message"
}

function Get-AetherRoot {
    param([string]$InstallDir)
    if ($InstallDir) { return (Resolve-Path -LiteralPath $InstallDir).Path }
    # deploy\windows\<script>.ps1 -> repository root is two levels up.
    $deployDir = Split-Path -Parent $PSScriptRoot
    return (Split-Path -Parent $deployDir)
}

function Read-AetherEnv {
    param([Parameter(Mandatory = $true)][string]$Root)
    $envMap = @{}
    $envFile = Join-Path $Root '.env'
    if (Test-Path -LiteralPath $envFile) {
        foreach ($line in (Get-Content -LiteralPath $envFile)) {
            $trimmed = $line.Trim()
            if ($trimmed -eq '' -or $trimmed.StartsWith('#')) { continue }
            $idx = $trimmed.IndexOf('=')
            if ($idx -lt 1) { continue }
            $key = $trimmed.Substring(0, $idx).Trim()
            $value = $trimmed.Substring($idx + 1).Trim()
            if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            $envMap[$key] = $value
        }
    }
    return $envMap
}

function Get-AetherSetting {
    param(
        [Parameter(Mandatory = $true)][hashtable]$EnvMap,
        [Parameter(Mandatory = $true)][string]$Key,
        [string]$Default = ''
    )
    if ($EnvMap.ContainsKey($Key) -and $EnvMap[$Key] -ne '') { return $EnvMap[$Key] }
    return $Default
}

function Resolve-AetherDataDir {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [Parameter(Mandatory = $true)][hashtable]$EnvMap
    )
    $raw = Get-AetherSetting -EnvMap $EnvMap -Key 'AETHER_DATA_DIR' -Default 'data'
    if ([System.IO.Path]::IsPathRooted($raw)) { return $raw }
    return (Join-Path $Root $raw)
}

function Resolve-ToolPath {
    param([Parameter(Mandatory = $true)][string]$Name)
    $commands = Get-Command $Name -All -ErrorAction SilentlyContinue
    if (-not $commands) { return $null }
    foreach ($cmd in $commands) {
        if ($cmd.Source -match '\.(exe|cmd|bat)$') { return $cmd.Source }
    }
    return $commands[0].Source
}

function ConvertTo-QuotedArgument {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Argument)
    if ($Argument -eq '') { return '""' }
    if ($Argument -match '[\s"]') {
        $escaped = $Argument -replace '"', '\"'
        return '"' + $escaped + '"'
    }
    return $Argument
}

function Stop-ProcessTree {
    param([Parameter(Mandatory = $true)][int]$ProcessId)
    $taskkill = Resolve-ToolPath 'taskkill.exe'
    if ($taskkill) {
        try { & $taskkill /PID $ProcessId /T /F 2>$null | Out-Null } catch { }
    } else {
        try { Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue } catch { }
    }
}

# Runs a native command with a hard timeout. .cmd/.bat shims (pnpm, npx,
# tsx) are wrapped through cmd.exe because CreateProcess cannot start them
# directly. Returns ExitCode/StdOut/StdErr; throws on timeout, and on
# non-zero exit unless -AllowFailure is given.
function Invoke-NativeCommand {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$ArgumentList = @(),
        [string]$WorkingDirectory,
        [int]$TimeoutSeconds = 300,
        [switch]$AllowFailure,
        [string]$Description
    )
    if (-not $Description) { $Description = "$FilePath $($ArgumentList -join ' ')" }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $argString = (($ArgumentList | ForEach-Object { ConvertTo-QuotedArgument $_ }) -join ' ')
    if ($FilePath -match '\.(cmd|bat)$') {
        $psi.FileName = $env:ComSpec
        $psi.Arguments = '/c "' + $FilePath + '" ' + $argString
    } else {
        $psi.FileName = $FilePath
        $psi.Arguments = $argString
    }
    if ($WorkingDirectory) { $psi.WorkingDirectory = $WorkingDirectory }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $psi
    [void]$process.Start()
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $finished = $process.WaitForExit($TimeoutSeconds * 1000)
    if (-not $finished) {
        Stop-ProcessTree -ProcessId $process.Id
        try { $process.WaitForExit(5000) | Out-Null } catch { }
        throw "Timed out after ${TimeoutSeconds}s: $Description"
    }
    $process.WaitForExit()
    $stdout = $stdoutTask.Result
    $stderr = $stderrTask.Result
    $exitCode = $process.ExitCode
    if ($exitCode -ne 0 -and -not $AllowFailure) {
        $tail = ($stdout + "`n" + $stderr)
        if ($tail.Length -gt 4000) { $tail = $tail.Substring($tail.Length - 4000) }
        throw "Command failed (exit $exitCode): $Description`n$tail"
    }
    return [pscustomobject]@{ ExitCode = $exitCode; StdOut = $stdout; StdErr = $stderr }
}

function Test-HttpOk {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$TimeoutSeconds = 3
    )
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSeconds -ErrorAction Stop
        return ($response.StatusCode -ge 200 -and $response.StatusCode -lt 300)
    } catch {
        return $false
    }
}

function Wait-HttpOk {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$TimeoutSeconds = 30,
        [string]$Description = 'service'
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (Test-HttpOk -Url $Url -TimeoutSeconds 3) { return $true }
        Start-Sleep -Milliseconds 500
    }
    Write-AetherLog "WARNING: $Description did not become ready within ${TimeoutSeconds}s ($Url)"
    return $false
}

function Get-PidFilePath {
    param(
        [Parameter(Mandatory = $true)][string]$DataDir,
        [Parameter(Mandatory = $true)][string]$Name
    )
    return (Join-Path (Join-Path $DataDir 'run') "$Name.pid")
}

function Read-PidFile {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    try {
        $raw = (Get-Content -LiteralPath $Path -Raw).Trim()
        $pidValue = 0
        if ([int]::TryParse($raw, [ref]$pidValue)) { return $pidValue }
    } catch { }
    return $null
}

function Test-AetherProcessAlive {
    param(
        [int]$ProcessId,
        [string[]]$ExpectedNames = @()
    )
    if (-not $ProcessId) { return $false }
    $proc = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $proc) { return $false }
    if ($ExpectedNames.Count -gt 0 -and ($ExpectedNames -notcontains $proc.ProcessName)) { return $false }
    return $true
}

function Invoke-AetherScript {
    param(
        [Parameter(Mandatory = $true)][string]$ScriptName,
        [string[]]$ArgumentList = @(),
        [int]$TimeoutSeconds = 180
    )
    # Runs a sibling deploy script in a child PowerShell process so an
    # `exit` inside it cannot terminate the caller (install/update rely
    # on their own health checks and rollback messages afterwards).
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $scriptPath = Join-Path $PSScriptRoot $ScriptName
    $args = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath) + $ArgumentList
    $result = Invoke-NativeCommand -FilePath $psExe -ArgumentList $args -TimeoutSeconds $TimeoutSeconds -AllowFailure -Description $ScriptName
    if ($result.StdOut) { Write-Host $result.StdOut.TrimEnd() }
    if ($result.StdErr) { Write-Host $result.StdErr.TrimEnd() }
    return $result
}

function Invoke-AetherUpdateCheck {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [Parameter(Mandatory = $true)][string]$DataDir,
        [int]$TimeoutSeconds = 30
    )
    # Owner rule: the update check runs on EVERY startup and the human is
    # told when an update exists. It must never block startup: any failure
    # is reported and startup continues.
    $tsx = Join-Path $Root 'node_modules\.bin\tsx.cmd'
    $cli = Join-Path $Root 'tools\cli\src\cli.ts'
    if (-not (Test-Path -LiteralPath $tsx) -or -not (Test-Path -LiteralPath $cli)) {
        Write-AetherLog 'update check skipped: dependencies not installed yet (run install.ps1).'
        return
    }
    Write-AetherLog 'startup update check (GitHub):'
    try {
        $result = Invoke-NativeCommand -FilePath $tsx -ArgumentList @($cli, 'update-check', '--project', $Root, '--data-dir', $DataDir) -WorkingDirectory $Root -TimeoutSeconds $TimeoutSeconds -AllowFailure -Description 'aether update-check'
        if ($result.StdOut) { Write-Host $result.StdOut.TrimEnd() }
        if ($result.StdErr) { Write-Host $result.StdErr.TrimEnd() }
        $logDir = Join-Path $DataDir 'logs'
        if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Path $logDir -Force | Out-Null }
        $stamp = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ssK')
        Add-Content -LiteralPath (Join-Path $logDir 'update-check.log') -Value "[$stamp] $($result.StdOut.Trim())"
    } catch {
        Write-AetherLog "update check skipped (offline or failed): $($_.Exception.Message)"
    }
}
