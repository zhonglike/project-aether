
# Aether Windows LockFileEx holder helper (TD-010).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File winlock-holder.ps1 -LockFile <path> -ReadyFile <path>
# Holds an exclusive LockFileEx lock until stdin closes or the process dies.
param([Parameter(Mandatory=$true)][string]$LockFile, [Parameter(Mandatory=$true)][string]$ReadyFile)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinLock {
  [StructLayout(LayoutKind.Sequential)]
  public struct OVERLAPPED { public IntPtr Internal; public IntPtr InternalHigh; public uint Offset; public uint OffsetHigh; public IntPtr hEvent; }
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool LockFileEx(IntPtr hFile, uint dwFlags, uint dwReserved, uint nNumberOfBytesToLockLow, uint nNumberOfBytesToLockHigh, ref OVERLAPPED lpOverlapped);
  [DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool UnlockFileEx(IntPtr hFile, uint dwReserved, uint nNumberOfBytesToUnlockLow, uint nNumberOfBytesToUnlockHigh, ref OVERLAPPED lpOverlapped);
}
"@
$LOCKFILE_EXCLUSIVE_LOCK = 0x2
$LOCKFILE_FAIL_IMMEDIATELY = 0x1
$fs = [System.IO.File]::Open($LockFile, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::ReadWrite)
$ov = New-Object WinLock+OVERLAPPED
$ok = [WinLock]::LockFileEx($fs.SafeFileHandle.DangerousGetHandle(), ($LOCKFILE_EXCLUSIVE_LOCK -bor $LOCKFILE_FAIL_IMMEDIATELY), 0, 1, 0, [ref]$ov)
if (-not $ok) { $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error(); Write-Output "LOCK_FAILED $err"; exit 3 }
Set-Content -Path $ReadyFile -Value ('{"pid":' + $PID + ',"mechanism":"windows-lockfileex"}') -Encoding utf8
Write-Output "LOCK_HELD"
# Hold until stdin EOF (host death closes the pipe) — then exit, kernel releases.
while ($null -ne [Console]::In.ReadLine()) { }
$ov2 = New-Object WinLock+OVERLAPPED
[void][WinLock]::UnlockFileEx($fs.SafeFileHandle.DangerousGetHandle(), 0, 1, 0, [ref]$ov2)
$fs.Dispose()
exit 0
