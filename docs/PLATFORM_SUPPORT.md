# PLATFORM_SUPPORT.md — 平台支持声明（P2-R4）

更新：2026-12-04（桥接审查 #6 裁决后对齐：RC-P1-01 PASS（Linux python-fcntl 路径）；flock-cli 回退标 NOT VERIFIED；Windows 仍 NOT VERIFIED）

## 单写者权威（M0 Core Host）支持状态

| 平台 | 锁机制 | 状态 | 保证 |
|---|---|---|---|
| Linux（Ubuntu 24.04 实测） | 内核 flock(2)（watchdog 持有权威锁）+ WAL 临界区 flock（持锁辅助进程执行全部 WAL 变更：append/truncate/rewrite/fsync/unlink，持锁者==写入者）+ epoch++ 在 WAL 临界区内 + fencing epoch + WAL epoch 单调恢复（运行最大值判过期、floor 不截断链有效历史帧） | **已验证** | 单写者不变量经 LOCK-T01..T20 故障注入验证（见 docs/RC-P1-01_FENCING_CHAIN.md） |
| Windows | O_EXCL claim + heartbeat（`mechanism: 'oxcl-fallback'`）；WAL 临界区 `none-degraded`（无内核互斥，进程内直写） | **NOT VERIFIED** | 显式降级模式，**不宣称与 Linux 等价**。heartbeat 过期、PID 复用、进程暂停、时钟偏差、文件系统行为均可能使租约判断出错 |

WAL 临界区机制标签（status 接口 `walLockMechanism` 可查）：`python-fcntl`（python3 fcntl.flock 常驻辅助进程，Linux 生产路径，持锁写入，**已验证路径**，LOCK-T19a/b/c 故障注入覆盖）；`flock-cli`（常驻 sh 持锁进程，util-linux flock fd 锁 + shell 工具执行 WAL 变更，WL-T07 基础覆盖）——**NOT VERIFIED**（审查 #6）：shell 持锁父进程与 dd 等写入子进程的关系未做与 python-fcntl 同等级的故障注入（父进程持锁不自动证明子进程写入受同一临界区保护），取得 T19 级同等证据前不得作为已验证替代方案或受支持路径启用；`none-degraded`（无 flock 时进程内直写，显式降级）。接管顺序（Linux）：权威 flock → WAL flock → epoch++ → WAL 恢复 → 复核 → 释放 WAL 临界区 → 接受命令。

## P2 验收范围

P2 检查点的单写者验收范围 = **Linux 已验证平台**。Windows 不在 P2 已验证范围内；P2 通过（如获批准）不构成 Windows 单写者保证声明。

## Windows 正式支持前置条件（未满足前保持 NOT VERIFIED）

1. 内核排他锁：LockFileEx（或等价的经验证 Windows 内核锁机制）辅助进程，替代 O_EXCL+heartbeat 降级路径（TD-010）。
2. Windows 测试矩阵（真机，待用户 PC Host Bridge 配对授权）：
   - 旧 Host 复活（watchdog 死亡后旧 Host 继续写被拒）
   - 进程暂停（挂起不释放锁；恢复后僵尸写被拒）
   - 锁文件被替换（inode/句柄语义下锁不失效）
   - Backend 重启（不得私自创建第二权威）
   - 并发接管（双 Host 竞争恰一权威；fence #2/#3 窗口接管恰好一次提交）
   - WAL epoch 回退截断与短写恢复
   - WAL 持锁写入等价物（LockFileEx 持有者执行 WAL 变更；辅助进程死亡时业务进程无写路径）
   - epoch 推进与 WAL 临界区排序（epoch++ 在 WAL 锁内；临界区内已过检查未写帧的恢复语义）
3. 上述矩阵全绿并经复审后，方可将 Windows 单写者状态改为已验证。

## 与导出顺序的关系

ADR-011 导出优先级（Windows → Web → Linux → macOS → Android/iOS）不变；**Windows 导出受本门控**：在 Windows 单写者验证完成前，Windows 构建不得宣称具备与 Linux 相同的单写者安全保证，导出物须标注该限制。Web/Linux 导出不受此门控影响。

## 其他平台

- macOS/iOS：无 Apple 硬件，未验证（KI-EXT-3），保持架构设计状态。
- Web（浏览器内 Player/编辑器）：不持有 Core Host 权威锁（权威在本地 Core Host 进程）；Player 独立运行不涉及单写者锁。
- GPU 能力（WebGPU/光追/DLSS）：VM 无 GPU，NOT VERIFIED；DLSS 在 Web 不可用（原生槽位预留），见 KI-ENV-5。
