# P2 最终报告（桥接 #5 待发稿）— 审查 #4 五项裁决与追加指令逐条回应

日期：2026-12-04。项目：Project Aether 2.0，P2 检查点（Phase 2：M1→M3→M6）。
审查 #4 裁决（docs/reviews/P2_REVIEW_BRIDGE_004.md）：R1/R2/R5 PASS WITH ACTIONS、R4 PASS、取消 fence #2 回滚 PASS、**R3 BLOCKED（唯一阻塞）**；RC-P1-01 整体 BLOCKED 仅因 R3；P2 暂不建议批准。
**状态声明：RC-P1-01 仍待复审裁决，本文不自称 VERIFIED；P2 不自批，批准归所有者；Phase 3 未启动。** 失败记录保留：LOCK-T14 原始失败、审查 #2/#3/#4 BLOCKED 记录、历史回归日志均未删除（见「失败记录保留声明」）。

## R3（BLOCKED → 已整改）：WAL 写入权威保护

审查 #4 要求：选择方案 A/B/C 之一并证明写入者与锁的实际关系。采用**方案 A（写入进程持内核排他锁）+ 方案 B（提交授权在锁内校验）结合**：

- **flock 实际由谁持有**：两把内核 flock。权威 flock 由 watchdog 子进程持有（决定 epoch 推进权）；WAL 临界区 flock（`wal/wal.lock`）由每个 Host 的常驻 python3 辅助进程（fcntl.flock，标准库）持有，仅在单次 append / 恢复 / checkpoint 临界区内。机制标签 `python-fcntl`（status 接口 `walLockMechanism` 可查，LOCK-T17 已断言）；python3 不可用时 `flock-cli`（`flock -w` 持有者）；两者皆无（Windows）`none-degraded` 显式降级，平台 NOT VERIFIED（R4 声明不变）。
- **WAL writeSync 实际由谁执行**：业务 Host 本人，在 WAL flock 临界区内。临界区顺序固定：获取 flock → **临界区内 epoch 检查**（authority.epoch == 本 Host epoch 且 watchdog 存活）→ fstat offset 校验 → 整帧 writeSync → fsync → 释放 flock。
- **watchdog 死亡后旧 Host 如何被阻止写入**：watchdog 死亡使接管者推进 epoch。旧 Host 下一次 append 无论何时获取 WAL flock，临界区内 epoch 检查必然失败 → **零字节中止**（断言文件大小不变）、抛 AUTHORITY_LOCK_LOST、Host exit 4。辅助进程死亡/协议超时/获取超时（有界：append 6s、恢复 15s）同样走锁丢失路径，绝不无锁写入；Host 死亡时辅助进程随 FIFO EOF 退出释放 flock（测试验证无进程泄漏）。
- **新 Host 接管后旧 Host 是否还能进入 WAL 写入路径**：不能完成写入。接管者的恢复（扫描+截断/excision+打开 WalWriter）全程在 WAL flock 临界区内，并复核文件大小与 hash 链尾与恢复结果一致后才接受命令。旧 Host 在 epoch 推进前已写入的帧属其线性化点内提交（接管恢复包含、旧 Host 不 ACK、重试恰好一次，既有语义不变）。
- **epoch 检查与 writeSync 如何避免竞态**：检查与写入在同一 flock 临界区串行化——要么旧 Host 临界区先完成（帧在接管恢复前落盘并被包含），要么接管恢复临界区先完成（旧 Host 随后 epoch 检查失败零字节）。fstat 与 writeSync 之间亦无窗口。完整论证：docs/RC-P1-01_FENCING_CHAIN.md（R3 部分已重写）。

**LOCK-T17（审查 #4 反例逐字场景）PASS**：钩子 AETHER_TEST_PAUSE_BEFORE_WAL_WRITE 在 WalWriter.append 入口（临界区获取前、真实写入边界）暂停 A（epoch=1，walOffset=0）→ 杀 A 的 watchdog → B 接管 epoch=2、恢复、提交 t17-b 并 ACK（walOffset=778，stateHash 356f992d…）→ 放行 A → A 临界区内 epoch 检查失败，**零字节追加**（walOffset 仍 778、hash 链不含 epoch1 帧、tail hash 不变）、返回 AUTHORITY_LOCK_LOST、exit 4 → 重启 B（epoch=3）再次恢复：t17-b 仍在，revision=1、stateHash 与 ACK 时逐字节一致、hash chain 与 terminal 一致（重试 committed rev1、WAL 恰一帧）。证据：docs/evidence/p2-remediation/LOCK-T17.log（时间线、epoch、PID、WAL offset、commandId）。

**恢复 excision 纵深防御**（不替代预防层）：扫描遇过期 epoch 帧时同段内前瞻——后续帧链到已接受前缀（接管者未构建其上）→ 剔除过期帧（分类 STALE_EPOCH_EXCISED，物理重写+复扫）；后续帧链在过期帧上（接管者恢复时包含它）→ 作为历史接受并记录；否则既有链断裂分类。铁律：epoch >= floor、哈希有效、链到已接受前缀的帧永不被截断。EP-T08（绕链剔除）、EP-T09（链上接受）、EP-T10（剔除后 hash 链/revision/stateHash 与接管者提交一致，僵尸 k=99 永不生效）PASS。WL-T01..T03 覆盖双锁互斥、辅助进程死亡毒化、临界区内检查失败零字节。

残余 liveness 边界（诚实记录）：Host 在临界区中途被外部 SIGSTOP 且 watchdog 同时被杀时，接管者恢复获取 WAL flock 有界等待后失败退出、后端重生重试；接管者在恢复完成前不 ACK 任何命令，故无 ACKed-loss。Host 恢复后其帧或被恢复包含（未 ACK、重试恰好一次）或被 epoch 检查拒绝。

## R1（PASS WITH ACTIONS → 追加项已完成）：fence #3 后失锁语义

**LOCK-T18 PASS**：钩子在 fence #3 通过后、terminal/ACK 前杀 watchdog 并等待接管（epoch++）。结果：A 的 ACK 属实（committed rev1——提交已在线性化点完成：帧耐久 + fence #2 通过，ACK 只是通知）；B 恢复同一提交，同 commandId 重试返回 committed rev1，revision 总增量 1、WAL 恰一帧、terminal 单条、无重复副作用；A 后续提交被拒（AUTHORITY_LOCK_LOST）并 exit 4。ACK 语义已写入 docs/RC-P1-01_FENCING_CHAIN.md「ACK 语义」段：安全性不建立在「ACK 前最后一次检查来得及」上，线性化点在 ACK 之前，ACK 延迟/丢失不改变提交结果。证据：docs/evidence/p2-remediation/LOCK-T18.log。

## R2（PASS WITH ACTIONS → 追加项已完成）：LOCK-T14

按审查 #4 裁决标记 **RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT**（KNOWN_ISSUES KI-2026-12-03-D 已更新，历史失败记录保留）。证据字段已补：LOCK-T14.log 含接管 epoch、钩子阶段（afterWriteBeforeFsync）、Host PID、WAL offset、commandId。审查 #4 整改后新跑负载循环：2 个 CPU 燃烧进程下 5/5 PASS（docs/evidence/p2-remediation/LOCK-T14-loop2.log，每轮证据字段随附）；此前 13 次干净运行记录保留（LOCK-T14-loop.log）。原始失败记录保留于 P2 报告与 KI 历史，未删除、断言未弱化。

## R4（PASS）：平台声明不变

docs/PLATFORM_SUPPORT.md 不变：Linux = P2 已验证平台（本轮 WAL 临界区 python-fcntl 为 Linux 路径）；Windows = NOT VERIFIED（`none-degraded` 显式降级、导出门控、LockFileEx 为正式支持前置）。本轮未为 P2 强制实现 Windows LockFileEx（审查 #4 明确不需要）。

## R5（PASS WITH ACTIONS → 追加项已完成）：最终回归

全量回归 2026-12-04（日志 docs/evidence/p2-remediation/regression-final.log，OVERALL FAIL=0；环境：VM Ubuntu 24.04.5、约 1.5 核、6GB、无 GPU、WebGL2=SwiftShader，真机 GPU 性能 NOT VERIFIED）：

| 套件 | 命令 | 结果 |
|---|---|---|
| engine-core | `pnpm --filter @aether/engine-core test` | 97/97（新增 EP-T08..T10、WL-T01..T03） |
| terrain | `pnpm --filter @aether/terrain test` | 15/15 |
| asset-pipeline | `pnpm --filter @aether/asset-pipeline test` | 19/19 |
| physics | `pnpm --filter @aether/physics test` | 10/10 |
| runtime | `pnpm --filter @aether/runtime test` | 27/27 |
| renderer | `pnpm --filter @aether/renderer test` | 12/12 |
| core-host | `pnpm --filter @aether/core-host test` | 26/26（新增 LOCK-T17/T18，含 LOCK-T14/T15/T16） |
| **IT-02（WB-T09）** | engine-core world.test.ts -t WB-T09 **显式重跑** | **PASS（本次最终回归已重跑，单列此行）** |
| LOCK-T17/T18 | lock-supplement -t LOCK-T17\|T18 显式重跑 | PASS |
| backend | `pytest tests/ -q` | 5/5 |
| tsc | 9 包（engine-core/terrain/asset-pipeline/physics/runtime/renderer/core-host/editor/player） | 全通过 |
| player build | `pnpm --filter @aether/player build` | 成功 |
| E2E | e2e-editor/assets/materials/terrain/world | 全 PASS |
| IT-01 | tests/it01-terrain-recovery.mts | IT01_PASS |
| IT-03/IT-04 | tests/it03-it04-game.mts | IT03_PASS / IT04_PASS |

LOCK-T14 负载循环 5/5（LOCK-T14-loop2.log）。视觉证据沿用 docs/evidence/m1/、m3/、m6/（本轮无 UI 变更）。

## 失败记录保留声明

以下记录全部保留，未删除、未弱化断言：LOCK-T14 原始偶发失败（P2 报告 + KI-2026-12-03-D 历史 + LOCK-T14_ROOT_CAUSE.md）；审查 #2/#3/#4 BLOCKED 裁决原文（docs/reviews/）；审查 #4 反例构造（P2_REVIEW_BRIDGE_004.md）；历史回归日志（R5-regression.log、LOCK-T14-loop.log）。本轮整改中真实缺陷修复均有测试先行证据（CP-T42..T44 曾因恢复复核误判失败，复核逻辑修正后全绿，失败过程保留于本轮开发记录）。

## 状态声明与请裁决问题

- RC-P1-01：**BLOCKED→整改完成，待复审裁决**（不自称 VERIFIED）。
- P2：**不自批**；Phase 3（M9→M14→M15→M13）未启动，批准归所有者。
- M1/M3/M6 未返工（审查 #4 明确不需要）；Windows LockFileEx 未为 P2 强制实现。

请复审裁决：
1. R3 临界区方案（方案 A+B 结合）+ LOCK-T17 反例证伪 + excision 纵深，是否足以解除「watchdog 持锁 ≠ writeSync 被保护」的 BLOCKED？
2. R1 追加（LOCK-T18 + ACK 语义明确）是否关闭 PASS WITH ACTIONS 的剩余项？
3. R2 标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT + 新证据字段/负载循环是否足够？
4. R5 最终回归（含 IT-02 显式重跑、T17/T18 纳入）是否关闭记录问题？
5. 若 RC-P1-01 解除，P2 是否建议所有者批准进入 Phase 3（附审查 #3/#4 架构约束）？

提交记录：c893a4a（临界区+excision+EP/WL 测试）、07dc234（LOCK-T17/T18+钩子）；文档与回归见后续提交。
