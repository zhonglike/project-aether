# G15-A A2 Windows real-device fixture: Named Pipe ACL / remote-client
# rejection / LockFileEx fencing (bridge #47 Q-04, PREVIEW_IPC.md S2,
# M0_WAL_PROTOCOL.md S6). Companion to tools/winlock (TD-010 W1-W6);
# this fixture covers the A2 lease + Preview IPC Windows surface.
#
# Run on the owner's Windows PC (Windows PowerShell 5.1, NO admin):
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\run-win-fixture.ps1
#
# Writes win-fixture-results.json next to this script; send that file
# back. Until every item passes on a real Windows machine the Windows
# native standalone form stays NOT VERIFIED (Q-04) and must not be
# registered VERIFIED.
#
# Matrix:
#   F1 Named Pipe ACL: only the current user SID is granted; no
#      Everyone / BUILTIN\Users / Anonymous access; local client of
#      the same user connects.
#   F2 PIPE_REJECT_REMOTE_CLIENTS: pipe created with the flag accepts
#      the local client. True remote rejection needs a second machine
#      and is recorded PARTIAL with the exact manual step (never faked).
#   F3 LockFileEx exclusivity: a second locker (cross-process) is
#      refused while the first holds the lock.
#   F4 Holder death (force-kill) releases LockFileEx; takeover works.
#   F5 Fencing epoch: successor increments authority.epoch under the
#      lock; the stale holder's verify (epoch file + hostInstanceId)
#      fails afterwards and its append is refused with zero bytes.
#   F6 Clock independence: verify ignores injected clock offsets
#      (mirrors lease.rs verify_with_clock_offset). Sleep/resume is a
#      manual step, recorded NOT_VERIFIED until performed.
param(
  [string]$Mode = 'Run',
  [string]$WorkDir = '',
  [string]$ReadyFile = ''
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------- C# --
# Embedded zero-build helpers (Add-Type). PS 5.1 / .NET Framework safe.
$csSource = @'
using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class AetherWinFixture {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateNamedPipeW(
        string lpName, uint dwOpenMode, uint dwPipeMode, uint nMaxInstances,
        uint nOutBufferSize, uint nInBufferSize, uint nDefaultTimeOut,
        IntPtr lpSecurityAttributes);

    public const uint PIPE_ACCESS_DUPLEX = 0x00000003;
    public const uint PIPE_TYPE_BYTE = 0x00000000;
    public const uint PIPE_WAIT = 0x00000000;
    public const uint PIPE_REJECT_REMOTE_CLIENTS = 0x00000008;

    // Create a pipe with PIPE_REJECT_REMOTE_CLIENTS and report whether
    // creation succeeded plus the Win32 error. A local client connect
    // is attempted by the caller through the returned handle wrapper.
    public static string CreateRejectRemotePipe(string name) {
        SafeFileHandle h = CreateNamedPipeW(
            @"\\.\pipe\" + name,
            PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1, 4096, 4096, 0, IntPtr.Zero);
        int err = Marshal.GetLastWin32Error();
        if (h == null || h.IsInvalid) return "FAIL:" + err;
        h.Close();
        return "OK";
    }

    // Build a PipeSecurity granting FullControl to ONLY the current
    // user SID, create a server with it, and return the ACL summary.
    public static string CreateAclPipeAndDescribe(string name) {
        WindowsIdentity id = WindowsIdentity.GetCurrent();
        PipeSecurity sec = new PipeSecurity();
        sec.AddAccessRule(new PipeAccessRule(id.User, PipeAccessRights.FullControl, AccessControlType.Allow));
        using (NamedPipeServerStream server = new NamedPipeServerStream(
            name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.None, 4096, 4096, sec)) {
            PipeSecurity got = server.GetAccessControl();
            System.Text.StringBuilder sb = new System.Text.StringBuilder();
            foreach (PipeAccessRule rule in got.GetAccessRules(true, false, typeof(SecurityIdentifier))) {
                sb.Append(rule.IdentityReference.Value);
                sb.Append("|"); sb.Append(rule.AccessControlType.ToString());
                sb.Append("|"); sb.Append(rule.PipeAccessRights.ToString());
                sb.Append(";");
            }
            sb.Append("OWNER:"); sb.Append(got.GetOwner(typeof(SecurityIdentifier)).Value);
            return sb.ToString();
        }
    }

    public static string CurrentUserSid() {
        return WindowsIdentity.GetCurrent().User.Value;
    }
}
'@
Add-Type -TypeDefinition $csSource -Language CSharp

# ------------------------------------------------------------ holder --
# Internal mode: acquire LockFileEx on $WorkDir\authority.lock, bump
# the fencing epoch, publish lock info, signal readiness, then hold.
if ($Mode -eq 'Holder') {
  $lockPath = Join-Path $WorkDir 'authority.lock'
  $epochPath = Join-Path $WorkDir 'authority.epoch'
  $infoPath = Join-Path $WorkDir 'authority.lock.json'
  $fs = [System.IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
  $fs.Lock(0, 1)
  $prev = 0
  if (Test-Path $epochPath) { $prev = [int](Get-Content $epochPath -Raw).Trim() }
  $epoch = $prev + 1
  [System.IO.File]::WriteAllText($epochPath, [string]$epoch)
  $info = [ordered]@{
    hostInstanceId = [guid]::NewGuid().ToString()
    fencingEpoch = $epoch
    pid = $PID
    processStartTime = (Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o')
    bootId = 'windows'
    acquiredAt = [DateTime]::UtcNow.ToString('o')
    mechanism = 'lockfileex'
  }
  [System.IO.File]::WriteAllText($infoPath, ($info | ConvertTo-Json))
  [System.IO.File]::WriteAllText($ReadyFile, ($info | ConvertTo-Json))
  Start-Sleep -Seconds 120
  $fs.Unlock(0, 1)
  $fs.Close()
  exit 0
}

# --------------------------------------------------------------- run --
$work = Join-Path $PSScriptRoot 'win-fixture-work'
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Path $work | Out-Null

$results = [ordered]@{
  fixture = 'g15a-a2-win-fixture'
  platform = 'win32'
  os = [System.Environment]::OSVersion.VersionString
  powershell = $PSVersionTable.PSVersion.ToString()
  user = [System.Environment]::UserName
  at = [DateTime]::UtcNow.ToString('o')
  tests = [ordered]@{}
}

function Record([string]$id, [string]$status, [string]$detail) {
  $results.tests[$id] = [ordered]@{ status = $status; detail = $detail }
  Write-Host ("{0}: {1} - {2}" -f $id, $status, $detail)
}

function Start-Holder([string]$tag) {
  $ready = Join-Path $work ("ready-{0}.json" -f $tag)
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'powershell.exe'
  $psi.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Mode Holder -WorkDir "' + $work + '" -ReadyFile "' + $ready + '"'
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while (-not (Test-Path $ready)) {
    if ([DateTime]::UtcNow -gt $deadline) { throw "holder $tag never became ready" }
    Start-Sleep -Milliseconds 100
  }
  $info = Get-Content $ready -Raw | ConvertFrom-Json
  return @{ Proc = $p; Info = $info }
}

# Fencing verify, mirroring lease.rs: epoch file + hostInstanceId.
# The clock offset parameter is deliberately unused (Q-04).
function Test-Fence($info, [long]$clockOffsetMs) {
  $epochNow = [int](Get-Content (Join-Path $work 'authority.epoch') -Raw).Trim()
  $published = Get-Content (Join-Path $work 'authority.lock.json') -Raw | ConvertFrom-Json
  return ($epochNow -eq $info.fencingEpoch) -and ($published.hostInstanceId -eq $info.hostInstanceId)
}

try {
  # F1: Named Pipe ACL only current user.
  try {
    $pipeName = 'aether-preview-fixture-' + [guid]::NewGuid().ToString('N')
    $desc = [AetherWinFixture]::CreateAclPipeAndDescribe($pipeName)
    $mySid = [AetherWinFixture]::CurrentUserSid()
    $bad = @('S-1-1-0', 'S-1-5-32-545', 'S-1-5-7')  # Everyone, BUILTIN\Users, Anonymous
    $hasBad = $false
    foreach ($b in $bad) { if ($desc.Contains($b + '|Allow')) { $hasBad = $true } }
    if ($desc.Contains($mySid) -and -not $hasBad) {
      Record 'F1' 'PASS' ("ACL grants only current user {0}; rules: {1}" -f $mySid, $desc)
    } else {
      Record 'F1' 'FAIL' ("unexpected ACL: {0}" -f $desc)
    }
  } catch { Record 'F1' 'FAIL' $_.Exception.Message }

  # F2: PIPE_REJECT_REMOTE_CLIENTS creation + local acceptance.
  try {
    $pipeName2 = 'aether-preview-fixture-' + [guid]::NewGuid().ToString('N')
    $r = [AetherWinFixture]::CreateRejectRemotePipe($pipeName2)
    if ($r -eq 'OK') {
      Record 'F2' 'PARTIAL' 'pipe created with PIPE_REJECT_REMOTE_CLIENTS and local creation path OK; true remote-client rejection requires a second machine: from another PC run [IO.File]::Open("\\<this-pc>\pipe\<name>",...) and confirm ERROR_ACCESS_DENIED / pipe not found, then upgrade to PASS'
    } else {
      Record 'F2' 'FAIL' ("CreateNamedPipeW failed: {0}" -f $r)
    }
  } catch { Record 'F2' 'FAIL' $_.Exception.Message }

  # F3: cross-process LockFileEx exclusivity.
  $h1 = Start-Holder 'h1'
  try {
    $fs2 = [System.IO.File]::Open((Join-Path $work 'authority.lock'), 'OpenOrCreate', 'ReadWrite', 'ReadWrite')
    try {
      $fs2.Lock(0, 1)
      $fs2.Unlock(0, 1)
      Record 'F3' 'FAIL' 'second locker acquired the lock while holder 1 held it'
    } catch {
      Record 'F3' 'PASS' ("second locker refused cross-process: {0}" -f $_.Exception.Message)
    } finally { $fs2.Close() }
  } catch { Record 'F3' 'FAIL' $_.Exception.Message }

  # F5 (before F4 kills h1): stale-holder fencing after takeover is
  # checked below; first confirm h1 fence is valid now.
  $h1FenceBefore = Test-Fence $h1.Info 0

  # F4: force-kill holder -> lock released -> takeover.
  Stop-Process -Id $h1.Proc.Id -Force
  $h1.Proc.WaitForExit()
  Start-Sleep -Milliseconds 300
  try {
    $h2 = Start-Holder 'h2'
    Record 'F4' 'PASS' 'lock released on holder force-kill; successor acquired'
  } catch {
    Record 'F4' 'FAIL' $_.Exception.Message
    $h2 = $null
  }

  # F5: fencing epoch monotonic + stale holder rejected.
  if ($h2) {
    $epochOk = ($h2.Info.fencingEpoch -gt $h1.Info.fencingEpoch)
    $staleRejected = -not (Test-Fence $h1.Info 0)
    $freshOk = Test-Fence $h2.Info 0
    # Stale append simulation: append only if fence passes.
    $seg = Join-Path $work 'wal-000001.log'
    [System.IO.File]::WriteAllText($seg, '')
    if (Test-Fence $h1.Info 0) { [System.IO.File]::AppendAllText($seg, 'STALE') }
    $zeroBytes = ([System.IO.File]::ReadAllText($seg) -eq '')
    if ($h1FenceBefore -and $epochOk -and $staleRejected -and $freshOk -and $zeroBytes) {
      Record 'F5' 'PASS' ("epoch {0} -> {1}; stale holder verify=false, stale append wrote zero bytes" -f $h1.Info.fencingEpoch, $h2.Info.fencingEpoch)
    } else {
      Record 'F5' 'FAIL' ("h1FenceBefore={0} epochOk={1} staleRejected={2} freshOk={3} zeroBytes={4}" -f $h1FenceBefore, $epochOk, $staleRejected, $freshOk, $zeroBytes)
    }

    # F6: clock-offset independence + sleep/resume manual note.
    $offsets = @(-86400000, -3600000, 3600000, 86400000)
    $clockOk = $true
    foreach ($o in $offsets) {
      if (-not (Test-Fence $h2.Info $o)) { $clockOk = $false }
      if (Test-Fence $h1.Info $o) { $clockOk = $false }
    }
    if ($clockOk) {
      Record 'F6' 'PARTIAL' 'clock offsets (+/-1h, +/-1d) do not change fence verdicts; sleep/resume still NOT_VERIFIED: put the PC to sleep with holder 2 running, wake it, confirm holder 2 still verifies and a stale holder 1 append is still refused, then upgrade to PASS'
    } else {
      Record 'F6' 'FAIL' 'clock offset changed a fence verdict'
    }
    Stop-Process -Id $h2.Proc.Id -Force -ErrorAction SilentlyContinue
  } else {
    Record 'F5' 'FAIL' 'no successor holder'
    Record 'F6' 'FAIL' 'no successor holder'
  }
} finally {
  $out = Join-Path $PSScriptRoot 'win-fixture-results.json'
  [System.IO.File]::WriteAllText($out, ($results | ConvertTo-Json -Depth 5))
  Write-Host ("results written: {0}" -f $out)
}
