# P2 最终复审（桥接第 5 条）— ChatGPT 裁决存档

日期：2026-12-04 07:56 CST（浏览器任务实测 07:52–07:56）。对话：AI游戏引擎功能规划 (3)（ChatGPT review bridge (private conversation, link withheld)）。审查者说明：未访问仓库、未运行测试，裁决基于 Muse 报告证据。

## 裁决摘要

- R1（LOCK-T18 + ACK 语义）：**PASS**（剩余项关闭；前提 R3 最终证明临界区有效，R1 不返工）
- R2（LOCK-T14）：**PASS**（正式 RESOLVED — TEST HARNESS SYNCHRONIZATION DEFECT）
- R3（双锁临界区 + LOCK-T17）：**PASS WITH ACTIONS**（方向认可；两个时序场景未证：epoch 推进顺序、WAL 辅助进程死亡）
- R4：PASS（沿用）
- R5（最终回归）：**PASS**（IT-02/T17/T18 已补齐；最终回归须纳入新增 T19/T20）
- RC-P1-01：**BLOCKED（仅剩 R3）**；P2：**BLOCKED**；Phase 3 未获批准
- 审查者倾向：T19+T20 通过且已 ACK 数据完整保留 → RC-P1-01 PASS、P2 PASS WITH ACTIONS、建议所有者批准 Phase 3（审查 #3/#4 架构约束继续生效）

## R3 两个待证场景（审查 #5 原文要点）

1. **epoch 推进顺序**：现接管流程为 B 取权威 flock → epoch++ → 取 WAL flock → 恢复。交错风险：A 已取 WAL flock 且 epoch 检查通过（=1）、尚未 writeSync 时 watchdog 死亡 → B epoch++ 到 2 → A 仍持 WAL flock 写入 epoch=1 帧 → B 恢复下限已是 2，旧帧可能被判过期；若旧帧在新 WAL 前缀中，删除可能影响链关系；manifest 已记新 epoch 时恢复不得删除已 ACK 提交。LOCK-T17 只覆盖「临界区获取前暂停」，未覆盖「已取锁、已过 epoch 检查、未写入」。审查者倾向顺序：取得权威锁 → 取得 WAL 锁 → 推进 epoch → 恢复 WAL → 验证 → 接受命令；或证明等价不变量：旧 epoch 迟到帧不被新 epoch 恢复误判删除、已 ACK 提交后续恢复保留。
2. **WAL 辅助进程死亡**：flock 由 Python 辅助进程持有、业务 Host 执行 writeSync，持锁者≠写入者。场景：Host 已入临界区、writeSync/fsync 中辅助进程被 SIGKILL → 内核释放 flock → B 取 WAL flock 接管 → A 同步写入是否仍可能继续（同步 writeSync 阻塞事件循环，FIFO EOF 未必及时处理）。核心要求：锁不能在业务 Host 仍可能写入时提前释放；若辅助进程死亡可靠终止业务 Host，须提交实际终止机制及进程级证据，不得仅凭 FIFO EOF/事件循环通知声称同步终止。

## 整改指令（P2 REVIEW 005 — FINAL R3 VERIFICATION）

- **LOCK-T19**：Host 已入临界区、writeSync/fsync 阶段杀 WAL 辅助进程 + 同时启动接管 Host；查旧 Host 能否继续写入、flock 是否提前释放、新旧交错追加、重启后 revision/stateHash/hash chain/terminal、已 ACK 不丢失。
- **LOCK-T20**：明确 epoch++ 是否在 WAL flock 临界区内；A 取 WAL flock、过 epoch 检查、暂停未写 → 杀 watchdog → B 接管推进 epoch/恢复 → 放行 A → 验证临界区排序与 epoch 规则、重启 B 核对已 ACK 全部保留。现协议若能证明安全可保留，不要求机械移入。
- 完成条件：T19/T20 通过、失败记录保留、核心锁测试+最终回归重跑、更新 FENCING_CHAIN 与 PLATFORM_SUPPORT、RC-P1-01 提交最终复审。禁止：自批 P2、启动 Phase 3、弱化断言、未验证标 VERIFIED；等待所有者批准。

## Muse 处置（2026-12-04）

接受两项为真实未证场景（非误读）：当前 epoch++ 确在 WAL 临界区外（权威 flock 内、WAL flock 前）；辅助进程死亡时 Host 同步写入窗口确实存在（持锁者≠写入者）。整改方案：(1) 接管顺序改为权威 flock → WAL flock → epoch++ → 恢复 → 验证 → 释放（审查者倾向顺序）；(2) WAL 写入改由持锁辅助进程执行（helper 协议扩展 APPEND/TRUNCATE/REWRITE，helper 内做 epoch 文件检查+fstat+write+fsync），使持锁者==写入者，辅助进程死亡时 Host 无任何 WAL 写路径、得不到 OK 即不 ACK；flock-cli 回退用 flock -c 脚本做 size 检查+append+fsync（同样持锁者==写入者）。新增 LOCK-T19/T20 后送桥接 #6。
