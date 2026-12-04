# P2 复审报告（桥接 #4 待发稿）— 审查 #3 整改 R1–R5 回应

日期：2026-12-04。项目：Project Aether 2.0，P2 检查点（Phase 2：M1→M3→M6）。
审查 #3 裁决（docs/reviews/P2_REVIEW_BRIDGE_003.md）：M3/M6 PASS WITH ACTIONS；RC-P1-01 与 P2 BLOCKED；最小整改清单 P2-R1..R5。
**状态声明：RC-P1-01 仍待复审裁决，本文不自称 VERIFIED；P2 不自批，批准归所有者。** 失败记录保留（LOCK-T14 原始失败、审查 #2/#3 BLOCKED 记录均未删除）。

## R1 提交线性化证明 — 已整改

设计变更（commit 847286e）：

- **fence #3**：executor 在 apply draft（内存交换）之后、记录 terminal result 与 ACK 之前复检权威（commit/transaction/decision/grant/revoke 全路径）。失败：不记录 terminal、不 ACK、返回 AUTHORITY_LOCK_LOST，Host exit 4 清洁重启；WAL 帧保留耐久。
- **terminal 重建幂等**：恢复时 executor.restoreFromRecords 从 WAL commit/decision 记录重建 terminal 表（checkpoint 前的由 executor-state.json 补），同 commandId+fingerprint 重试返回 committed 且不产生第二帧。EP-T07 实测：fence #3 失败后僵尸重试得 WRITE_BLOCKED（证明无 terminal 记录），恢复后重试 committed、revision 恰为 1、WAL 恰一帧。
- **副作用审计**：提交后全部外部可见副作用已逐项审计（docs/RC-P1-01_FENCING_CHAIN.md 表格）：IPC ACK、terminal、revision、镜像轮询、checkpoint、审计、资产写。③ 失败时无一发生。审计中发现并修复两处：checkpoint 原在 ACK 前执行且中途无 fence（现 executor-state rename 前与 manifest 发布前各 fence 一次；③ 通过后 checkpoint 失败保留 ACK 并 exit 4）；资产写 IPC 方法未入 fence 列表（已纳入）。
- **LOCK-T15**：钩子 AETHER_TEST_FLOCK_KILL_AFTER_FENCE2 在 ② 通过后杀 watchdog 并轮询等待接管 epoch++。结果：旧 Host 返回 AUTHORITY_LOCK_LOST 并 exit 4（从未 ACK committed）；接管 Host 恢复 revision 1、值正确；重试 committed revision 1、stateHash 一致；WAL 恰一帧（epoch = 旧 Host epoch）。
- 线性化点论证：帧 fsync + fence #2 通过 = 线性化点；ACK 仅通知，丢失安全（terminal 重建幂等）；apply 无外部副作用；接管顺序 flock→epoch++→恢复→监听保证接管者不在 epoch++ 前写 WAL、不在恢复前接受命令。

## R2 LOCK-T14 偶发根因 — 已判定（测试同步缺陷）

- 根因：旧钩子固定 1200ms 睡眠与 1.5 核 VM 接管延迟竞态 + Atomics.wait 阻塞事件循环使 flockChild exit 事件滞后（exitCode 保持 null），fence #2 在接管 epoch++ 前通过。A 的 ACK 发生在其 epoch 仍当前时，线性化有效；未观察到双写/revision 分叉/已 ACK 丢失。故为测试同步问题，非协议竞态。
- 修复：钩子轮询 authority.epoch 接管就绪信号（25ms 切片，20s 超时），断言不变。
- 运行统计（负载条件：2 个 CPU 燃烧进程，loadavg 峰值 2.85）：LOCK-T14 单测 **10/10 PASS**；lock-supplement 全套 **3/3 轮 PASS**（合计 T14 执行 13 次，失败率 0/13）。证据：docs/evidence/p2-remediation/LOCK-T14-loop.log、LOCK-T14_ROOT_CAUSE.md。原始失败记录保留于 P2 报告与 KI-2026-12-03-D 历史。

## R3 WAL 并发写入证明 — 已整改

- **帧 epoch**：每帧携带写入者 authority epoch 并纳入 recordHash。恢复兼容旧格式（无 epoch 帧仅作前缀、视为 0）；epoch 单调非递减（下限 = manifest.authorityEpoch）；首个回退帧分类 STALE_EPOCH_TAIL 截断、其后不接受；哈希无效帧仍 CORRUPTED_RECORD 阻塞写；非末段回退为 CHAIN_OR_SEQUENCE_BREAK。
- **互斥五层**（明确不声称 fstat 单独足够）：权威 flock 排他 + O_APPEND 单写原子性（整帧一次 writeSync，短写仅 ENOSPC/RLIMIT 致不完整尾）+ epoch 单调恢复截断 + fstat offset 校验 + 保留帧/exit 4。恢复打开 WalWriter 时 fsync 已恢复前缀（恢复后 ACK 的重试掉电亦耐久）。
- **取消 fence #2 回滚**（安全升级，偏离「保留回滚语义」字面要求，理由记录于 DEVELOPMENT_LOG 2026-12-04）：回滚可删除接管者已恢复并据以 ACK 的帧（writeSync 后字节已可见），构成 ACKed-loss 隐患；改为保留耐久帧 + WAL_EXTERNAL_CHANGE + exit 4，恰好一次由 terminal 重建保证。
- **LOCK-T16**：僵尸（watchdog 被杀、Host 存活）与接管者同 commandId 并发重叠。结果：僵尸不 ACK、exit 4；WAL 扫描无损坏、无交错帧、epoch 单调 [1,2]、恰一帧提交；重启后 revision/stateHash 一致。
- EP-T01..T05 覆盖回退截断/旧格式前缀/旧格式后置/哈希无效不截断/链断裂分类。

## R4 支持平台声明 — 已发布

docs/PLATFORM_SUPPORT.md：Linux = 单写者权威已验证平台（内核 flock，LOCK-T01..T16）；Windows = **NOT VERIFIED**（O_EXCL+heartbeat 显式降级、不宣称等价；LockFileEx + Windows 测试矩阵（旧 Host 复活/暂停/锁文件替换/后端重启/并发接管）为正式支持前置，TD-010）。P2 验收范围 = Linux 已验证。ADR-011 导出顺序不变，Windows 导出受此门控。

## R5 最终回归记录 — 已完成

全量回归 2026-12-04（日志 docs/evidence/p2-remediation/R5-regression.log，OVERALL FAIL=0）：

| 套件 | 结果 |
|---|---|
| engine-core | 91/91（新增 EP-T01..T07） |
| terrain / asset-pipeline / physics / renderer | 15/15、19/19、10/10、12/12 |
| runtime | 27/27（新增 RT-T13..T16 存档健壮性） |
| core-host | 24/24（新增 LOCK-T15/T16） |
| backend pytest | 5/5 |
| tsc（9 包：engine-core/terrain/asset-pipeline/physics/runtime/renderer/core-host/editor/player） | 全通过 |
| player build | 成功 |
| E2E editor/assets/materials/terrain/world | 全 PASS |
| IT-01 / IT-03 / IT-04 | IT01_PASS / IT03_PASS / IT04_PASS |

环境：VM Ubuntu 24.04.5、CPU 配额约 1.5 核、6GB 内存、无 GPU、WebGL2=SwiftShader；Node v24.22.1、pnpm 12.25.1。真机 GPU 性能未测（NOT VERIFIED）。

## M3/M6 非阻塞行动项处置

- 已做：道路坡度双阈值统一规格（26% 规划目标 / 38% 审计硬上限，docs/WORLD_BUILDER_SPEC.md，TASK_LEDGER 已引用）；M6 存档健壮性（parseSave 全字段校验：损坏 JSON/未知版本/缺字段安全拒绝且状态不动；两阶段写：临时槽暂存+往返验证后发布主槽，中断后旧档可读；RT-T13..T16 故障注入，runtime 27/27 全绿）。
- 入账（TECHNICAL_DEBT TD-011..TD-018，NOT STARTED）：M3 极端地形、审计误报与规模性能、修复事务原子性；M6 生命周期边界、重复事件幂等、玩家物理边界、NPC 边界、双实例同档协调。

## 请复审裁决的问题

1. R1 线性化论证（fence #3 + terminal 重建 + 副作用审计 + LOCK-T15）是否足以解除「第二次 fenceCheck→ACK 窗口」阻塞？
2. R3 五层互斥 + epoch 单调截断 + LOCK-T16/EP-T01..T05 是否足以解除 WAL 并发互斥阻塞？取消回滚的安全升级是否认可？
3. R2 根因判定（测试同步缺陷）与 13 次负载干净运行是否足以关闭 LOCK-T14？
4. R4 平台声明（P2 范围 = Linux 已验证，Windows NOT VERIFIED 门控导出）是否满足平台阻塞的解除条件？
5. 若 RC-P1-01 解除，P2 是否建议所有者批准进入 Phase 3（M9→M14→M15→M13，附审查 #3 架构约束）？

提交记录：847286e（R1/R3）、60807a0（R4+M3/M6）；R2/R5 与状态文档见后续提交。Phase 3 未启动，停等复审与所有者批准。
