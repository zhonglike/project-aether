# TD-010 owner-PC verification for the win32 LockFileEx LOCK-ONLY
# helper (winlock-helper.ps1, GPT review #22 design). Run on the
# owner's Windows PC:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\run-winlock-tests.ps1
#
# Writes winlock-results.json next to this script; send that file
# back. Until every test passes on a real Windows machine, TD-010
# stays NOT VERIFIED and Windows concurrent export allocation fails
# closed.
#
# Acceptance matrix:
#   W1 single acquire; dual contention exactly one winner.
#   W2 helper normal exit frees the lock; force-kill + safe takeover.
#   W3 Host crash leaves no residual authority; IPC disconnect frees
#      the lock with no dual writers.
#   W4 helper crash -> immediate Host disqualification (zero bytes,
#      no unlocked fallback); epoch change -> old Host cannot write.
#   W5 WAL concurrent commit linearization (serialized appends, hash
#      chain intact); PID-reuse identity (pid+starttime, never pid
#      alone).
#   W6 Job Object lifecycle: closing the job (KILL_ON_JOB_CLOSE)
#      terminates the helper and frees the lock (orphan prevention).
#
# The runner's host-side fence functions mirror the TS Core Host
# (wal-lock.ts fenceWin32): STATUS attestation (HELD + bound epoch +
# pid/starttime identity) and authority-epoch equality are checked
# before AND after every append.
param([string]$HelperPath = (Join-Path $PSScriptRoot 'winlock-helper.ps1'))

$ErrorActionPreference = 'Stop'
$work = Join-Path $PSScriptRoot 'winlock-work'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Path $work | Out-Null
$lockFile = Join-Path $work 'wal.lock'
$epochFile = Join-Path $work 'authority.epoch'
$segFile = Join-Path $work 'wal-000001.log'

$results = [ordered]@{
  platform = 'win32'
  os = [System.Environment]::OSVersion.VersionString
  powershell = $PSVersionTable.PSVersion.ToString()
  helper = $HelperPath
  at = [DateTime]::UtcNow.ToString('o')
  tests = [ordered]@{}
}

# --- helper process plumbing ----------------------------------------------
function Start-Helper {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'powershell.exe'
  $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $HelperPath + '" -LockFile "' + $lockFile + '" -EpochFile "' + $epochFile + '"'
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $h = @{ Proc = $p; In = $p.StandardInput; Out = $p.StandardOutput; Pid = 0; Ticks = ''; BoundEpoch = $null }
  $ready = Read-HelperLine $h
  $m = [regex]::Match($ready, '^READY (\d+) (\d+)$')
  if (-not $m.Success) { throw "helper handshake failed: $ready" }
  $h.Pid = [int]$m.Groups[1].Value
  $h.Ticks = $m.Groups[2].Value
  return $h
}

function Read-HelperLine($h) {
  $task = $h.Out.ReadLineAsync()
  if (-not $task.Wait(30000)) { throw 'helper response timeout' }
  $line = $task.Result
  if ($null -eq $line) { throw 'helper stdout EOF (helper died / IPC disconnect)' }
  return $line.Trim()
}

function Invoke-HelperOp($h, [string]$line) {
  $h.In.WriteLine($line)
  $h.In.Flush()
  return (Read-HelperLine $h)
}

function Stop-Helper($h, [switch]$Kill) {
  try {
    if ($Kill) { $h.Proc.Kill() }
    else {
      try { [void](Invoke-HelperOp $h 'QUIT') } catch { }
      if (-not $h.Proc.WaitForExit(3000)) { $h.Proc.Kill() }
    }
  } catch { }
  try { $h.Proc.Dispose() } catch { }
}

function Test-ProcessGone([int]$procId) {
  try { [void](Get-Process -Id $procId -ErrorAction Stop); return $false } catch { return $true }
}

# --- host-side fencing (mirrors wal-lock.ts fenceWin32) -------------------
function Read-EpochFile {
  for ($tryN = 0; $tryN -lt 40; $tryN++) {
    try {
      $t = [System.IO.File]::ReadAllText($epochFile).Trim()
      $m = [regex]::Match($t, '^-?\d+')
      if ($m.Success) { return [int]$m.Value }
    } catch { }
    Start-Sleep -Milliseconds 50
  }
  throw 'epoch file unreadable'
}

# Returns $true when the attestation is valid; throws (disqualify) else.
function Invoke-Fence($h, [int]$expectedEpoch) {
  $line = Invoke-HelperOp $h 'STATUS'
  $m = [regex]::Match($line, '^OK (HELD|FREE) (-?\d+) (\d+) (\d+)$')
  if (-not $m.Success) { throw "attestation malformed: $line" }
  if ([int]$m.Groups[3].Value -ne $h.Pid -or $m.Groups[4].Value -ne $h.Ticks) {
    throw 'helper identity mismatch (possible PID reuse)'
  }
  if ($m.Groups[1].Value -ne 'HELD' -or [int]$m.Groups[2].Value -ne $h.BoundEpoch) {
    throw "lock not held for bound epoch: $line"
  }
  $cur = Read-EpochFile
  if ($cur -ne $h.BoundEpoch -or $cur -ne $expectedEpoch) {
    throw 'authority epoch changed; stale Host disqualified'
  }
  return $true
}

function Invoke-HostAcquire($h, [double]$deadlineSec) {
  $epoch = Read-EpochFile
  $line = Invoke-HelperOp $h ('ACQUIRE ' + $deadlineSec + ' ' + $epoch)
  if ($line -ne ('OK ' + $epoch)) { throw "acquire failed: $line" }
  $h.BoundEpoch = $epoch
}

# Fenced append: fence -> append+flush -> fence. Throws = disqualified.
function Invoke-HostAppend($h, [string]$payloadText) {
  [void](Invoke-Fence $h $h.BoundEpoch)
  $fs = New-Object System.IO.FileStream($segFile, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($payloadText)
    $fs.Write($bytes, 0, $bytes.Length)
    $fs.Flush($true)
  } finally { $fs.Dispose() }
  [void](Invoke-Fence $h $h.BoundEpoch)
}

function Get-SegSize {
  if (Test-Path $segFile) { return (Get-Item $segFile).Length }
  return 0
}

function Get-Sha256Hex([string]$text) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $hash = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($text))
    return ([System.BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
  } finally { $sha.Dispose() }
}

# --- W1 single acquire + dual contention ----------------------------------
try {
  [System.IO.File]::WriteAllText($epochFile, '1')
  $a = Start-Helper
  Invoke-HostAcquire $a 4.5
  $single = $true
  $b = Start-Helper
  $rb = Invoke-HelperOp $b 'ACQUIRE 0.5 1'
  $dual = ($rb -eq 'ERR TIMEOUT')
  [void](Invoke-HelperOp $a 'RELEASE')
  $a.BoundEpoch = $null
  Invoke-HostAcquire $b 4.5
  $afterRelease = $true
  [void](Invoke-HelperOp $b 'RELEASE')
  $results.tests.W1_single_and_dual_contention = @{
    pass = ($single -and $dual -and $afterRelease)
    singleAcquire = $single; loserReply = $rb; acquireAfterRelease = $afterRelease
  }
  Stop-Helper $a
  Stop-Helper $b
} catch {
  $results.tests.W1_single_and_dual_contention = @{ pass = $false; error = $_.Exception.Message }
}

# --- W2 helper normal exit + force-kill takeover ---------------------------
try {
  $a = Start-Helper
  Invoke-HostAcquire $a 4.5
  Stop-Helper $a   # QUIT: normal exit while holding
  Start-Sleep -Milliseconds 300
  $b = Start-Helper
  Invoke-HostAcquire $b 4.5
  $normalExitFrees = $true
  $killedPid = $b.Pid
  Stop-Helper $b -Kill
  Start-Sleep -Milliseconds 500
  $killedGone = Test-ProcessGone $killedPid
  $c = Start-Helper
  Invoke-HostAcquire $c 4.5
  Invoke-HostAppend $c 'takeover-frame;'
  $takeoverAppend = ((Get-SegSize) -gt 0)
  [void](Invoke-HelperOp $c 'RELEASE')
  $results.tests.W2_exit_and_force_kill_takeover = @{
    pass = ($normalExitFrees -and $killedGone -and $takeoverAppend)
    normalExitFrees = $normalExitFrees; killedHelperGone = $killedGone; takeoverAppend = $takeoverAppend
  }
  Stop-Helper $c
} catch {
  $results.tests.W2_exit_and_force_kill_takeover = @{ pass = $false; error = $_.Exception.Message }
}

# --- W3 Host crash (no residual authority) + IPC disconnect ----------------
try {
  $readyFile = Join-Path $work 'host-ready.json'
  $hostScript = {
    param($HelperPath, $LockFile, $EpochFile, $ReadyFile)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'powershell.exe'
    $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $HelperPath + '" -LockFile "' + $LockFile + '" -EpochFile "' + $EpochFile + '"'
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.CreateNoWindow = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    $ready = $p.StandardOutput.ReadLine()
    $p.StandardInput.WriteLine('ACQUIRE 4.5 1')
    $p.StandardInput.Flush()
    $acq = $p.StandardOutput.ReadLine()
    @{ hostPid = $PID; helperPid = $p.Id; ready = $ready; acquire = $acq } | ConvertTo-Json | Set-Content -Path $ReadyFile -Encoding utf8
    Start-Sleep -Seconds 120
  }
  $job = Start-Job -ScriptBlock $hostScript -ArgumentList $HelperPath, $lockFile, $epochFile, $readyFile
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while (-not (Test-Path $readyFile) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
  $ready = Get-Content $readyFile -Raw | ConvertFrom-Json
  # Crash the Host process (no cleanup): its helper stdin pipe closes.
  Stop-Process -Id ([int]$ready.hostPid) -Force
  Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 800
  $helperGoneAfterHostCrash = Test-ProcessGone ([int]$ready.helperPid)
  $s = Start-Helper
  Invoke-HostAcquire $s 20
  $successorAcquires = $true
  # IPC disconnect: drop the helper stdin without QUIT.
  $discPid = $s.Pid
  $s.In.Dispose()
  Start-Sleep -Milliseconds 800
  $helperGoneAfterDisconnect = Test-ProcessGone $discPid
  $t = Start-Helper
  Invoke-HostAcquire $t 4.5
  [void](Invoke-HelperOp $t 'RELEASE')
  $results.tests.W3_host_crash_and_ipc_disconnect = @{
    pass = ($helperGoneAfterHostCrash -and $successorAcquires -and $helperGoneAfterDisconnect)
    hostAcquire = $ready.acquire
    helperGoneAfterHostCrash = $helperGoneAfterHostCrash
    successorAcquires = $successorAcquires
    helperGoneAfterDisconnect = $helperGoneAfterDisconnect
  }
  Stop-Helper $t
  try { $s.Proc.Dispose() } catch { }
} catch {
  $results.tests.W3_host_crash_and_ipc_disconnect = @{ pass = $false; error = $_.Exception.Message }
}

# --- W4 helper crash disqualification + epoch change -----------------------
try {
  [System.IO.File]::WriteAllText($epochFile, '1')
  $a = Start-Helper
  Invoke-HostAcquire $a 4.5
  Invoke-HostAppend $a 'epoch1-frame;'
  $sizeBefore = Get-SegSize
  # Epoch change: takeover advances the authority epoch.
  [System.IO.File]::WriteAllText($epochFile, '2')
  $epochDisqualified = $false
  try { Invoke-HostAppend $a 'stale-frame;' } catch { $epochDisqualified = $true }
  $epochZeroBytes = ((Get-SegSize) -eq $sizeBefore)
  [void](Invoke-HelperOp $a 'RELEASE')
  $a.BoundEpoch = $null
  # Successor at epoch 2 writes fine.
  Invoke-HostAcquire $a 4.5
  Invoke-HostAppend $a 'epoch2-frame;'
  $successorWrites = ((Get-SegSize) -gt $sizeBefore)
  # Helper crash: kill helper, fence must disqualify with zero bytes.
  $sizeBeforeCrash = Get-SegSize
  $a.Proc.Kill()
  Start-Sleep -Milliseconds 300
  $crashDisqualified = $false
  try { Invoke-HostAppend $a 'after-crash;' } catch { $crashDisqualified = $true }
  $crashZeroBytes = ((Get-SegSize) -eq $sizeBeforeCrash)
  $results.tests.W4_crash_disqualify_and_epoch_change = @{
    pass = ($epochDisqualified -and $epochZeroBytes -and $successorWrites -and $crashDisqualified -and $crashZeroBytes)
    epochDisqualified = $epochDisqualified; epochZeroBytes = $epochZeroBytes
    successorWrites = $successorWrites
    crashDisqualified = $crashDisqualified; crashZeroBytes = $crashZeroBytes
  }
  try { $a.Proc.Dispose() } catch { }
} catch {
  $results.tests.W4_crash_disqualify_and_epoch_change = @{ pass = $false; error = $_.Exception.Message }
}

# --- W5 WAL linearization (hash chain) + PID-reuse identity ----------------
try {
  $chainFile = Join-Path $work 'chain.log'
  if (Test-Path $chainFile) { Remove-Item $chainFile -Force }
  $appendJob = {
    param($HelperPath, $LockFile, $EpochFile, $ChainFile, $Tag, $Count)
    function Get-Hash([string]$text) {
      $sha = [System.Security.Cryptography.SHA256]::Create()
      try {
        $h = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($text))
        return ([System.BitConverter]::ToString($h) -replace '-', '').ToLowerInvariant()
      } finally { $sha.Dispose() }
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = 'powershell.exe'
    $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $HelperPath + '" -LockFile "' + $LockFile + '" -EpochFile "' + $EpochFile + '"'
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.CreateNoWindow = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    $stdin = $p.StandardInput
    $stdout = $p.StandardOutput
    [void]$stdout.ReadLine() # READY
    for ($i = 0; $i -lt $Count; $i++) {
      $stdin.WriteLine('ACQUIRE 15 2')
      $stdin.Flush()
      $r = $stdout.ReadLine()
      if ($r -ne 'OK 2') { throw "chain ACQUIRE failed: $r" }
      $stdin.WriteLine('STATUS')
      $stdin.Flush()
      $st = $stdout.ReadLine()
      if ($st -notmatch '^OK HELD 2 ') { throw "chain fence failed: $st" }
      $seq = 1
      $prev = 'GENESIS'
      if (Test-Path $ChainFile) {
        for ($tryN = 0; $tryN -lt 40; $tryN++) {
          $lines = @(Get-Content $ChainFile -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\d+\|[^|]+\|[0-9a-f]{64}\|' })
          if ($lines.Count -gt 0) {
            $m = [regex]::Match($lines[$lines.Count - 1], '^(\d+)\|([^|]+)\|([0-9a-f]{64})\|')
            if ($m.Success) {
              $seq = [int]$m.Groups[1].Value + 1
              $prev = $m.Groups[3].Value
              break
            }
          }
          Start-Sleep -Milliseconds 50
        }
      }
      $payload = $Tag + '-' + $i
      $hash = Get-Hash ($prev + ':' + $seq + ':' + $payload)
      $fs = New-Object System.IO.FileStream($ChainFile, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
      try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes(("{0}|{1}|{2}|{3}" -f $seq, $prev, $hash, $payload) + [char]10)
        $fs.Write($bytes, 0, $bytes.Length)
        $fs.Flush($true)
      } finally { $fs.Dispose() }
      $stdin.WriteLine('STATUS')
      $stdin.Flush()
      $st2 = $stdout.ReadLine()
      if ($st2 -notmatch '^OK HELD 2 ') { throw "chain post-fence failed: $st2" }
      $stdin.WriteLine('RELEASE')
      $stdin.Flush()
      [void]$stdout.ReadLine()
    }
    $stdin.WriteLine('QUIT')
    $stdin.Flush()
    $p.WaitForExit(5000) | Out-Null
    return $Tag
  }
  $job1 = Start-Job -ScriptBlock $appendJob -ArgumentList $HelperPath, $lockFile, $epochFile, $chainFile, 'hostA', 4
  $job2 = Start-Job -ScriptBlock $appendJob -ArgumentList $HelperPath, $lockFile, $epochFile, $chainFile, 'hostB', 4
  $done = Wait-Job -Job $job1, $job2 -Timeout 180
  if ($done.Count -lt 2) { throw 'chain jobs timed out' }
  [void](Receive-Job -Job $job1)
  [void](Receive-Job -Job $job2)
  Remove-Job -Job $job1, $job2 -Force
  $lines = @(Get-Content $chainFile | Where-Object { $_ -match '^\d+\|[^|]+\|[0-9a-f]{64}\|' })
  # Filtered lines must be ALL non-empty lines: a malformed frame
  # fails the test instead of being filtered away.
  $rawCount = @(Get-Content $chainFile | Where-Object { $_.Trim() -ne '' }).Count
  $chainOk = ($lines.Count -eq 8 -and $rawCount -eq 8); $chainDetail = @()
  $prev = 'GENESIS'
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $m = [regex]::Match($lines[$i], '^(\d+)\|([^|]+)\|([0-9a-f]{64})\|(.*)$')
    if (-not $m.Success) { $chainOk = $false; $chainDetail += ("line" + ($i+1) + ":nomatch"); continue }
    if ([int]$m.Groups[1].Value -ne ($i + 1)) { $chainOk = $false; $chainDetail += ("line" + ($i+1) + ":seq=" + $m.Groups[1].Value) }
    if ($m.Groups[2].Value -ne $prev) { $chainOk = $false; $chainDetail += ("line" + ($i+1) + ":prev") }
    if ($m.Groups[3].Value -ne (Get-Sha256Hex ($m.Groups[2].Value + ":" + $m.Groups[1].Value + ":" + $m.Groups[4].Value))) { $chainOk = $false; $chainDetail += ("line" + ($i+1) + ":hash") }
    $prev = $m.Groups[3].Value
  }
  # PID-reuse identity: real attestation passes; forged starttime fails.
  $h = Start-Helper
  Invoke-HostAcquire $h 20
  $realOk = $false
  try { $realOk = Invoke-Fence $h 2 } catch { $realOk = $false }
  $savedTicks = $h.Ticks
  $h.Ticks = ([long]$savedTicks + 1).ToString()
  $forgedRejected = $false
  try { [void](Invoke-Fence $h 2) } catch { $forgedRejected = $true }
  $h.Ticks = $savedTicks
  [void](Invoke-HelperOp $h 'RELEASE')
  $results.tests.W5_linearization_and_pid_reuse = @{
    pass = ($chainOk -and $realOk -and $forgedRejected)
    chainFrames = $lines.Count; chainOk = $chainOk; chainDetail = $chainDetail; chainRaw = ($lines -join " ;; ")
    identityRealAccepted = $realOk; identityForgedRejected = $forgedRejected
    helperPid = $h.Pid; helperStartTicks = $savedTicks
  }
  Stop-Helper $h
} catch {
  $results.tests.W5_linearization_and_pid_reuse = @{ pass = $false; error = ($_.Exception.Message + " STACK: " + $_.ScriptStackTrace + " POS: " + $_.InvocationInfo.PositionMessage) }
}

# --- W6 Job Object orphan prevention ---------------------------------------
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class AetherJob {
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit;
    public uint LimitFlags; public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit; public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct IO_COUNTERS {
    public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;
    public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  public struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed; public UIntPtr PeakJobMemoryUsed;
  }
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
  public static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool CloseHandle(IntPtr hObject);
}
"@
  $h = Start-Helper
  Invoke-HostAcquire $h 20
  $job = [AetherJob]::CreateJobObject([IntPtr]::Zero, $null)
  if ($job -eq [IntPtr]::Zero) { throw 'CreateJobObject failed' }
  $info = New-Object AetherJob+JOBOBJECT_EXTENDED_LIMIT_INFORMATION
  $basic = $info.BasicLimitInformation; $basic.LimitFlags = 0x2000; $info.BasicLimitInformation = $basic  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (nested-struct assignment must round-trip in PS)
  $size = [System.Runtime.InteropServices.Marshal]::SizeOf($info)
  $ptr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($size)
  try {
    [System.Runtime.InteropServices.Marshal]::StructureToPtr($info, $ptr, $false)
    if (-not [AetherJob]::SetInformationJobObject($job, 9, $ptr, [uint32]$size)) { throw 'SetInformationJobObject failed' }
  } finally { [System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr) }
  if (-not [AetherJob]::AssignProcessToJobObject($job, $h.Proc.Handle)) { throw 'AssignProcessToJobObject failed' }
  $helperPid = $h.Pid
  [void][AetherJob]::CloseHandle($job)
  Start-Sleep -Milliseconds 800
  $helperTerminated = Test-ProcessGone $helperPid
  $s = Start-Helper
  Invoke-HostAcquire $s 20
  [void](Invoke-HelperOp $s 'RELEASE')
  $results.tests.W6_job_object_orphan_prevention = @{
    pass = ($helperTerminated)
    helperTerminatedOnJobClose = $helperTerminated
    successorAcquires = $true
  }
  Stop-Helper $s
  try { $h.Proc.Dispose() } catch { }
} catch {
  $procs = (Get-Process powershell -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id)@$($_.StartTime.ToString('HH:mm:ss'))" }) -join ","; $results.tests.W6_job_object_orphan_prevention = @{ pass = $false; error = ($_.Exception.Message + " STACK: " + $_.ScriptStackTrace + " PROCS: " + $procs) }
}

$allPass = $true
foreach ($key in $results.tests.Keys) {
  if (-not $results.tests[$key].pass) { $allPass = $false }
}
$results.allPass = $allPass
$outPath = Join-Path $PSScriptRoot 'winlock-results.json'
$results | ConvertTo-Json -Depth 6 | Set-Content -Path $outPath -Encoding utf8
Write-Output ($results | ConvertTo-Json -Depth 6)
if ($allPass) { exit 0 } else { exit 1 }
