# PLATFORM_SUPPORT.md — 平台支持声明（P2-R4）

更新：2026-12-04（桥接审查 #3 P2-R4）

## 单写者权威（M0 Core Host）支持状态

| 平台 | 锁机制 | 状态 | 保证 |
|---|---|---|---|
| Linux（Ubuntu 24.04 实测） | 内核 flock(2)（watchdog 持有）+ fencing epoch + WAL epoch 单调恢复 | **已验证** | 单写者不变量经 LOCK-T01..T16 故障注入验证（见 docs/RC-P1-01_FENCING_CHAIN.md） |
| Windows | O_EXCL claim + heartbeat（`mechanism: 'oxcl-fallback'`） | **NOT VERIFIED** | 显式降级模式，**不宣称与 Linux 等价**。heartbeat 过期、PID 复用、进程暂停、时钟偏差、文件系统行为均可能使租约判断出错 |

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
3. 上述矩阵全绿并经复审后，方可将 Windows 单写者状态改为已验证。

## 与导出顺序的关系

ADR-011 导出优先级（Windows → Web → Linux → macOS → Android/iOS）不变；**Windows 导出受本门控**：在 Windows 单写者验证完成前，Windows 构建不得宣称具备与 Linux 相同的单写者安全保证，导出物须标注该限制。Web/Linux 导出不受此门控影响。

## 其他平台

- macOS/iOS：无 Apple 硬件，未验证（KI-EXT-3），保持架构设计状态。
- Web（浏览器内 Player/编辑器）：不持有 Core Host 权威锁（权威在本地 Core Host 进程）；Player 独立运行不涉及单写者锁。
- GPU 能力（WebGPU/光追/DLSS）：VM 无 GPU，NOT VERIFIED；DLSS 在 Web 不可用（原生槽位预留），见 KI-ENV-5。
