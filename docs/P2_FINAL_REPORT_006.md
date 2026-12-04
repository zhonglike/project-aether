# P2 最终报告 006（桥接 #6 待发稿）— 审查 #5 最后两项验证回应

日期：2026-12-04。项目：Project Aether 2.0，P2 检查点（Phase 2：M1→M3→M6）。
审查 #5 裁决（docs/reviews/P2_REVIEW_BRIDGE_005.md）：R1 PASS、R2 PASS、R4 PASS、R5 PASS、**R3 PASS WITH ACTIONS（唯一阻塞）**；RC-P1-01 仅剩 R3；P2 BLOCKED；Phase 3 未获批准。审查者倾向：T19+T20 通过且已 ACK 数据完整保留 → RC-P1-01 PASS、P2 PASS WITH ACTIONS、建议所有者批准 Phase 3。
**状态声明：RC-P1-01 仍待复审裁决，本文不自称 VERIFIED；P2 不自批，批准归所有者；Phase 3 未启动。** 失败记录全部保留（见「失败记录保留声明」）。

## R3 场景 1（epoch 推进顺序）→ LOCK-T20 PASS

审查 #5 质疑：新 Host 的 epoch++ 在 WAL 临界区外时，旧 Host 已过 epoch 检查、尚未写入的交错可能使旧 epoch 帧在新 epoch 推进后落盘并被恢复误判。

**整改（采用审查者倾向顺序）**：接管顺序改为 **取得权威 flock → 取得 WAL flock → epoch++（写 authority.epoch + fsync + 发布 authority.lock.json）→ WAL 恢复（扫描/截断/excision/打开 writer）→ 复核文件大小与 hash 链尾 → 释放 WAL 临界区 → 接受命令**。首次启动同序。epoch 推进被 WAL 临界区串行化：「A 检查通过 → B 推进 epoch → A 写入」不可能交错——A 在临界区内时 B 的 epoch++ 必然等其临界区结束；A 临界区结束时帧已耐久（epoch 仍为当前值时写入，属线性化点内提交，恢复包含、A 不 ACK、重试恰好一次）或已零字节中止；A 在 epoch++ 后进临界区则 epoch 校验必然失败零字节。

**恢复 epoch 规则同步修正**：过期判定改以**运行最大值**（已接受帧 epoch 最大值）为准，manifest floor 不再单独截断任何帧。链有效、epoch 单调的帧即使 epoch 低于 floor 也是合法历史（ACK 于记录该 floor 的 checkpoint 之前，或前任权威有效期内写入），记 acceptedStaleHistory 永不截断（EP-T11）。已 ACK 帧永不截断的证明：已 ACK 帧写入时 epoch 必为当时权威 epoch，其后帧 epoch 均 >= 它；扫描按物理顺序到达该帧时运行最大值 <= 其 epoch 且链连续 → 必被接受。另补 floor=0 时接管帧绕链的 excision 形状（EP-T12：中间帧尚不「过期」但被更高 epoch 接管帧绕链时剔除、接管提交存活）。

**LOCK-T20 PASS**：钩子 AETHER_TEST_PAUSE_IN_WAL_CS 在临界区内 epoch 检查通过后、APPEND 下发前暂停 A（epoch=1，walOffset=0）→ 杀 A watchdog → 启动 B 并轮询观测 2.5s（13 次观测）：**authority.epoch 始终为 1、discovery 仍为 A、B 存活未服务——epoch++ 未发生**（B 阻塞于 WAL flock）→ 放行 A：epoch 仍为 1，持锁者 epoch 校验通过、帧耐久（walOffset=778），fence #2 同步检出 watchdog 死亡 → 不 ACK、exit 4 → B 在临界区内 epoch++→2，恢复包含 A 的 epoch-1 帧（历史不截断），同 commandId 重试恰好一次，B 自身提交 ACK（revision=2，stateHash 2bd775c6…）→ 重启 B：两帧完好（epochs [1,2]）、hash 一致、t20-a 恰一帧。证据：docs/evidence/p2-remediation/LOCK-T20.log（观测序列、epoch、PID、WAL offset、commandId）。

## R3 场景 2（WAL 辅助进程死亡）→ LOCK-T19a/b/c PASS

审查 #5 质疑：flock 由 Python 辅助进程持有、业务 Host 执行 writeSync，持锁者≠写入者；辅助进程在写入中途被 SIGKILL 时内核释放 flock，业务 Host 的同步写入可能继续（同步 writeSync 阻塞事件循环，FIFO EOF 未必及时处理）。核心要求：锁不能在业务 Host 仍可能写入时提前释放。

**整改（持锁者==写入者）**：全部 WAL 变更改由持锁辅助进程执行，业务 Host 不打开 WAL 写 fd、没有任何 WAL 写路径。辅助进程协议扩展：APPEND（帧字节全量传输、读满才写；辅助进程内读 authority.epoch 校验 == 发送者 epoch，不符零字节 ERR STALE_EPOCH；fstat size == expectedOffset，不符 ERR OFFSET；整帧 write + fsync；回 OK+newSize）、TRUNCATE、REWRITE（tmp+fsync+rename+目录 fsync）、FSYNC、UNLINK。Host 仅在收到 OK 后才可能 ACK。辅助进程死亡时写入能力与锁持有同时终止：Host 得不到 OK → LOCK_LOST + exit 4，永不 ACK；中途死亡至多留下部分帧（从未 ACK，恢复截断）。存活检查改为 /proc 状态感知（僵尸 Z 视为已死，不依赖事件循环投递）。flock-cli 回退同步改造为常驻 sh 持锁进程执行相同协议（util-linux flock fd 锁 + shell 工具写入，持锁者==写入者，WL-T07 覆盖）；none-degraded（Windows）不变、显式降级。

**LOCK-T19a PASS**（临界区内、APPEND 前杀辅助进程）：A 临界区内暂停 → 杀 WAL 辅助进程（helperPid 记录）+ watchdog → B 接管（只能在辅助进程死亡释放 flock 后取得 WAL flock）提交并 ACK → 放行 A：无持锁者可写 → 不 ACK、exit 4、WAL 零字节变化 → 重启 B ACKed 帧完好。证据 LOCK-T19a.log（helper PID、死亡/接管时刻、WAL offset、exit 码）。

**LOCK-T19b PASS**（APPEND 中途死亡）：辅助进程写半帧后自杀（AETHER_TEST_HELPER_DIE_MID_APPEND 模拟 SIGKILL 中途）→ A 不 ACK、exit 4；WAL 仅部分帧，扫描分类 INCOMPLETE_TAIL、0 有效帧 → B 恢复截断、提交 ACK、重启完好。证据 LOCK-T19b.log。

**LOCK-T19c PASS**（APPEND 已回 OK 后死亡）：帧已在锁内 fsync 耐久 → A 的 ACK 属实（committed rev1，线性化先于死亡）；A 下一次写因无持锁者被拒、exit 4；B 恢复该帧恰好一次并继续提交（revision=2），重启完好（epochs [1,2]）。证据 LOCK-T19c.log。

进程级证据要点（审查 #5 要求）：三段日志均记录 WAL helper PID、死亡时刻、接管者取得 WAL flock/开始服务时刻、旧 Host exit 码与时刻、WAL offset 变化——证明接管者取锁在辅助进程死亡之后、辅助进程死亡后旧 Host 无任何 WAL 字节写入（结构上无写路径，非仅事件循环通知）。

## 既有裁决状态（审查 #5 已 PASS，本轮未返工）

- R1（LOCK-T18 + ACK 语义）：PASS，本轮协议改造后 LOCK-T18 回归仍 PASS（fence #3 语义不变；T14/T16 的 kill-after-write 钩子位置随持锁写入移至「帧耐久+临界区释放后、fence #2 前」，断言未改、全部通过）。
- R2（LOCK-T14）：PASS（RESOLVED — TEST HARNESS SYNCHRONIZATION DEFECT，历史保留）。
- R4（平台声明）：已更新 docs/PLATFORM_SUPPORT.md（持锁写入机制、接管顺序、Windows 测试矩阵补两项）。
- R5：最终回归已纳入 LOCK-T19/T20（见下）。

## 最终回归（审查 #5 完成条件）

全量回归 2026-12-04（日志 docs/evidence/p2-remediation/regression-final-006.log，OVERALL FAIL=0；环境：VM Ubuntu 24.04.5、约 1.5 核、6GB、无 GPU、WebGL2=SwiftShader，真机 GPU 性能 NOT VERIFIED）：

| 套件 | 命令 | 结果 |
|---|---|---|
| engine-core | `pnpm --filter @aether/engine-core test` | 103/103（新增 WL-T04..T07、EP-T11/T12） |
| terrain | `pnpm --filter @aether/terrain test` | 15/15 |
| asset-pipeline | `pnpm --filter @aether/asset-pipeline test` | 19/19 |
| physics | `pnpm --filter @aether/physics test` | 10/10 |
| runtime | `pnpm --filter @aether/runtime test` | 27/27 |
| renderer | `pnpm --filter @aether/renderer test` | 12/12 |
| core-host | `pnpm --filter @aether/core-host test` | 30/30（新增 LOCK-T19a/b/c、LOCK-T20） |
| **IT-02（WB-T09）** | engine-core world.test.ts -t WB-T09 显式重跑 | PASS |
| LOCK-T17..T20 | lock-supplement -t LOCK-T17\|T18\|T19\|T20 显式重跑 | PASS（6 项） |
| backend | `pytest tests/ -q` | 5/5 |
| tsc | 9 包（engine-core/terrain/asset-pipeline/physics/runtime/renderer/core-host/editor/player） | 全通过 |
| player build | `pnpm --filter @aether/player build` | 成功 |
| E2E | e2e-editor/assets/materials/terrain/world | 全 PASS |
| IT-01 | tests/it01-terrain-recovery.mts | PASS |
| IT-03/IT-04 | tests/it03-it04-game.mts | PASS |

视觉证据沿用 docs/evidence/m1/、m3/、m6/（本轮无 UI 变更）。

## 失败记录保留声明

以下记录全部保留，未删除、未弱化断言：LOCK-T14 原始偶发失败（P2 报告 + KI-2026-12-03-D 历史 + LOCK-T14_ROOT_CAUSE.md）；审查 #2/#3/#4/#5 BLOCKED/PASS WITH ACTIONS 裁决原文（docs/reviews/）；审查 #4 反例与审查 #5 两场景构造原文；历史回归日志（R5-regression.log、regression-final.log、LOCK-T14-loop*.log）。本轮改造中一处真实缺陷已修复并留痕：WAL 辅助进程存活检查对僵尸子进程误判存活（kill(pid,0) 对僵尸成功），致 WL-T05 首跑超时——已改 /proc 状态感知（Z 视为已死），失败过程保留于本轮开发记录（DEVELOPMENT_LOG 2026-12-04 条目）。

## 状态声明与请裁决问题

- RC-P1-01：**BLOCKED→整改完成，待复审裁决**（不自称 VERIFIED）。
- P2：**不自批**；Phase 3（M9→M14→M15→M13）未启动，批准归所有者。
- M1/M3/M6 未返工；Windows LockFileEx 未为 P2 强制实现（平台 NOT VERIFIED 不变）。

请复审裁决：
1. LOCK-T20（epoch++ 入 WAL 临界区 + 观测证据 + 恢复 floor 修正）是否关闭「epoch 推进顺序」场景？
2. LOCK-T19a/b/c（持锁者==写入者 + 三段死亡时点 + 进程级证据）是否关闭「辅助进程死亡」场景？
3. 若两项关闭，RC-P1-01 是否 PASS、P2 是否建议所有者批准进入 Phase 3（附审查 #3/#4 架构约束）？

提交记录：15165df（持锁写入+epoch++ 入临界区+floor 修正）、2a0748e（T19/T20/WL/EP 测试）；文档与回归见后续提交。
