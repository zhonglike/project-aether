# G15-A A2 Windows 真机夹具（win-fixture）

覆盖桥接 #47 Q-04 与 `docs/g15a/PREVIEW_IPC.md` §2、
`docs/g15a/M0_WAL_PROTOCOL.md` §6 的 Windows 面：Named Pipe ACL、
`PIPE_REJECT_REMOTE_CLIENTS`、LockFileEx 独占与进程死亡释放、
fencing epoch 递增与旧持有者拒绝、时钟无关性。Linux 侧等价项已在
`aether-authority/src/lease.rs`（NAT-L1-10/42/43）与
`aether-ipc`（NAT-L1-20…31）实测；本夹具是 Windows 真机证据，
**未在真机跑过之前，Windows 原生独立形态保持 NOT VERIFIED**
（Q-04：A2 租约出口门未含 fencing 真机证据前不得登记 VERIFIED）。

与既有 `tools/winlock/`（TD-010 W1–W6，LockFileEx LOCK-ONLY 助手）
互补：winlock 验助手协议，本夹具验 A2 租约/预览 IPC 的 Windows
机制面。两者都须在所有者 PC 真机通过。

## 运行（所有者 PC，Windows PowerShell 5.1，无需管理员）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\run-win-fixture.ps1
```

脚本自带内嵌 C#（`Add-Type`，零构建、无需装 SDK/Rust），只在本
目录下建 `win-fixture-work\` 临时文件，不改系统设置、不需提权。

## 回传

运行结束后把同目录生成的 `win-fixture-results.json` 发回即可
（含每项 PASS/FAIL/PARTIAL 与环境信息：OS、PowerShell 版本、
用户、时间）。PARTIAL 项（F2 远程拒绝、F6 睡眠/恢复）附带了
手动补测步骤，照做后把结果一并回传即可升级判定。

## 判定矩阵

| ID | 内容 | 通过标准 |
|---|---|---|
| F1 | Named Pipe ACL | 仅当前用户 SID 获授权；无 Everyone/BUILTIN\Users/Anonymous 的 Allow |
| F2 | PIPE_REJECT_REMOTE_CLIENTS | 带标志建管成功；远程拒绝须第二台机器补测（PARTIAL 起步） |
| F3 | LockFileEx 独占 | 跨进程第二持有者被拒 |
| F4 | 进程死亡释放 | 强杀持有者后继任者可获锁 |
| F5 | fencing epoch | 后继 epoch 递增；旧持有者 verify 失败且其 append 零字节 |
| F6 | 时钟无关 + 睡眠/恢复 | 时钟偏移不改变裁决；睡眠/恢复为手动补测（NOT_VERIFIED 起步） |

## 源码说明

单文件 `run-win-fixture.ps1`：内嵌 C# 类 `AetherWinFixture`
（`CreateNamedPipeW` P/Invoke + `PipeSecurity` ACL 构造/读取），
持有者子进程为同一脚本的 `-Mode Holder` 模式（FileStream.Lock
即 LockFileEx、epoch 递增、发布 `authority.lock.json`，字段与
TS `LockInfo` / Rust `lease.rs` 一致，mechanism=`lockfileex`）。
无需 Rust 构建；若日后要用 Rust 夹具替换，接口点是结果 JSON
格式与 F1–F6 编号，保持不变即可。
