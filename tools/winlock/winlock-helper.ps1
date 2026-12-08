# Aether Windows LockFileEx LOCK-ONLY helper (TD-010, GPT review #22).
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File winlock-helper.ps1 -LockFile <path> -EpochFile <path>
#
# This helper ONLY holds the OS lock. It never executes WAL mutations
# and never writes authoritative state (unlike the Linux
# holder==writer helper). The TS Core Host submits write intent,
# validates the epoch, and appends itself only while this helper is
# alive, the lock-held attestation matches, and fencing checks pass
# before AND after the append. Helper death/disconnect immediately
# disqualifies the Host (no unlocked fallback).
#
# Protocol (stdin/stdout lines):
#   -> READY <pid> <startTimeTicks>     identity = pid+starttime
#   ACQUIRE <deadlineSec> <epoch>       -> OK <epoch> | ERR TIMEOUT
#   REBIND <epoch>                      -> OK <epoch> | ERR NOT_HELD
#   STATUS                              -> OK HELD <epoch> <pid> <startTimeTicks>
#                                          | OK FREE -1 <pid> <startTimeTicks>
#   RELEASE                             -> OK
#   QUIT                                -> OK, exit 0
#   anything else                       -> ERR UNKNOWN
# The lock is an exclusive byte-range lock (FileStream.Lock =
# LockFileEx semantics) on the lock file. ACQUIRE binds the caller's
# authority epoch into the attestation STATUS reports. Stdin EOF
# (host death) exits the helper; the kernel releases the lock — no
# residual authority.
#
# Status: IMPLEMENTED, NOT VERIFIED on real Windows (TD-010). Owner
# PC verification: run-winlock-tests.ps1 in this directory.
param(
  [Parameter(Mandatory = $true)][string]$LockFile,
  [string]$EpochFile = ''
)

$ErrorActionPreference = 'Stop'

$startTicks = (Get-Process -Id $PID).StartTime.ToUniversalTime().Ticks
$script:held = $false
$script:boundEpoch = -1
$script:lockStream = $null

function Send-Line([string]$msg) {
  [Console]::Out.WriteLine($msg)
  [Console]::Out.Flush()
}

function Ensure-LockStream {
  if ($null -eq $script:lockStream) {
    $script:lockStream = New-Object System.IO.FileStream(
      $LockFile, [System.IO.FileMode]::OpenOrCreate,
      [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::ReadWrite)
  }
}

function Release-Lock {
  if ($script:held -and $null -ne $script:lockStream) {
    try { $script:lockStream.Unlock(0, 1) } catch { }
  }
  $script:held = $false
  $script:boundEpoch = -1
}

Send-Line ('READY ' + $PID + ' ' + $startTicks)

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if ($line -eq '') { continue }
  $parts = $line -split ' '
  $cmd = $parts[0]

  if ($cmd -eq 'ACQUIRE') {
    if ($script:held) { Send-Line ('OK ' + $script:boundEpoch); continue }
    $deadlineSec = 4.5
    if ($parts.Length -gt 1) { $deadlineSec = [double]$parts[1] }
    $epoch = -1
    if ($parts.Length -gt 2) { $epoch = [int]$parts[2] }
    Ensure-LockStream
    $deadline = [DateTime]::UtcNow.AddSeconds($deadlineSec)
    $ok = $false
    while ([DateTime]::UtcNow -lt $deadline) {
      try {
        $script:lockStream.Lock(0, 1)
        $ok = $true
        break
      } catch [System.IO.IOException] {
        Start-Sleep -Milliseconds 2
      }
    }
    if ($ok) {
      $script:held = $true
      $script:boundEpoch = $epoch
      Send-Line ('OK ' + $epoch)
    } else {
      Send-Line 'ERR TIMEOUT'
    }
  }
  elseif ($cmd -eq 'REBIND') {
    # Takeover order acquires the WAL section before epoch++; the
    # holder rebinds its attestation to the advanced epoch. Only the
    # current holder may rebind (the Host additionally fences on
    # STATUS identity + epoch-file equality + monotonic advance).
    if (-not $script:held) { Send-Line 'ERR NOT_HELD'; continue }
    $epoch = -1
    if ($parts.Length -gt 1) { $epoch = [int]$parts[1] }
    $script:boundEpoch = $epoch
    Send-Line ('OK ' + $epoch)
  }
  elseif ($cmd -eq 'STATUS') {
    if ($script:held) {
      Send-Line ('OK HELD ' + $script:boundEpoch + ' ' + $PID + ' ' + $startTicks)
    } else {
      Send-Line ('OK FREE -1 ' + $PID + ' ' + $startTicks)
    }
  }
  elseif ($cmd -eq 'RELEASE') {
    Release-Lock
    Send-Line 'OK'
  }
  elseif ($cmd -eq 'QUIT') {
    Send-Line 'OK'
    Release-Lock
    if ($null -ne $script:lockStream) { $script:lockStream.Dispose() }
    exit 0
  }
  else {
    Send-Line 'ERR UNKNOWN'
  }
}

Release-Lock
if ($null -ne $script:lockStream) { $script:lockStream.Dispose() }
exit 0
