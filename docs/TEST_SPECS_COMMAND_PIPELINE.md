# TEST_SPECS_COMMAND_PIPELINE.md — 命令管线测试规格（M0 验收基线）

实现未获批准前以规格形式提交；M0 实施时逐条转成自动化测试（Vitest+故障注入 harness）。每条含：前置、动作、断言。全部通过才可标 M0 VERIFIED。

## A. 崩溃注入（提交边界）

| ID | 注入点 | 动作 | 断言 |
|---|---|---|---|
| CP-T01 | 写日志前 kill -9 | 提交命令 C1（已 ack），提交 C2 时在写日志前杀 Core Host | 重启后状态含 C1 不含 C2；C2 提交者以同 commandId 重试成功且只应用一次 |
| CP-T02 | 日志记录中段（写一半字节）kill | 故障注入截断记录 | 恢复扫描在该记录处停止并截断尾部；状态=C1；审计有截断事件；C2 重试收敛 |
| CP-T03 | 记录写完、fsync 前 kill | 注入延迟 fsync 后杀进程 | 恢复后 C2 存在或不存在均可，但若存在必须完整（CRC 通过）；重试返回确定结果（已应用则返回原修订号） |
| CP-T04 | fsync 后、应用前 kill | 杀进程 | 恢复重放日志后 C2 存在（已持久化必恢复）；镜像重同步后哈希一致 |
| CP-T05 | 应用后、ack 前 kill | 杀进程 | C2 存在；提交者未收到 ack，重试同 commandId 返回原修订号、不重复应用 |
| CP-T06 | 快照临时文件写中 kill | 触发检查点后杀进程 | 旧快照完好；恢复用旧快照+日志重放，哈希一致 |
| CP-T07 | 快照 rename 后、目录 fsync 前 kill | 杀进程 | 恢复后快照为新或旧均可，但 (revision, logOffset, stateHash) 三者自洽；重放后哈希链连续 |
| CP-T08 | 日志轮转中 kill | 杀进程 | 不丢已 ack 命令；轮转后日志与快照修订衔接正确 |
| CP-T09 | fsync 持续失败（注入 IO 错误） | 提交命令 | 命令被拒 PERSISTENCE_FAULT；内存状态未变；场景进入写阻塞态；读请求正常；故障解除+自动恢复验证通过后解除阻塞 |
| CP-T10 | 快照哈希被篡改 | 改快照一字节后重启 | 哈希校验失败 → 写阻塞态；不自动解除；提示从备份恢复 |

## B. 冲突与重定基

| ID | 场景 | 断言 |
|---|---|---|
| CP-T11 | 安全 rebase：C1 改 A 材质（r129），C2（base r128）改 B 位置，read/write 集不交 | C2 直接应用为 r130 |
| CP-T12 | 过期读（可重验）：C2 桥墩高度由 r128 地形采样，r129 雕刻该区域；命令类型支持重验 | C2 以新高度重算应用，标记 rebasedWithRevalidation；最终高度=新地形高度 |
| CP-T13 | 过期读（不可重验）：同上但 params 写死高度且 precondition terrainHeight==h | C2 被拒，返回过期字段与改动者信息 |
| CP-T14 | 读-改-写丢失更新：两命令都读 counter=5 后提交 set 6（precondition counter==5） | 先到者应用；后到者 precondition 失败被拒；counter=6 不被重复 +1 逻辑覆盖 |
| CP-T15 | 未来 baseRevision（r999，当前 r130） | 拒绝 INVALID_REVISION |
| CP-T16 | writeSet 交集：两命令同改实体 A 位置 | 后到者被拒并返回冲突字段与当前值 |

## C. Undo/Redo（多 actor）

| ID | 场景 | 断言 |
|---|---|---|
| CP-T17 | 单 actor：C1 改 A 颜色 红→蓝，Undo | A=红；Undo 本身是新修订；Redo 后 A=蓝 |
| CP-T18 | 多 actor 冲突：用户 C1 改 A 颜色→蓝；Agent C2 改 A 颜色→绿；用户 Undo C1 | inversionPrecondition（当前==蓝）不成立 → 拒绝并说明 C2 改动；A 保持绿 |
| CP-T19 | 显式冲突解决：CP-T18 后用户确认 force-undo | A=红；记录 force-undo 审计（操作者、被覆盖命令 C2） |
| CP-T20 | Undo 他人命令未确认 | 拒绝并要求显式确认（显示原 actor 与影响） |
| CP-T21 | Redo 前置条件破坏：Undo C1 后 Agent 改 A 颜色→黄，Redo C1 | Redo 前置条件（当前==红）不成立 → 拒绝 |
| CP-T22 | 事务 Undo：事务 T（含 3 命令）整体 Undo | 三命令逆操作原子应用，单修订递增；中途注入失败则整体不应用 |

## D. 幂等与权限竞态

| ID | 场景 | 断言 |
|---|---|---|
| CP-T23 | 网络重试：同一 commandId 提交两次（第二次在第一次 ack 后） | 第二次返回原修订号；状态只应用一次 |
| CP-T24 | 超时重发：ack 丢失后同 commandId 重发 | 返回原结果；无重复应用（与 CP-T05 联动） |
| CP-T25 | 事务重试：同 transactionId 重发 | 返回原事务结果；无部分重复应用 |
| CP-T26 | 排队中撤销：命令入队后、执行前撤销 actor 权限 | 执行时复验失败 → 拒绝 PERMISSION_REVOKED；状态未变；审计有记录 |
| CP-T27 | 撤销传播：撤销能力后队列中有 3 条该能力命令 | 3 条全部取消并逐条返回拒绝；其他能力命令不受影响 |
| CP-T28 | 提交顺序：两客户端并发提交 20 条命令 | 修订号严格按服务器 commitSeq 递增；两镜像最终哈希一致 |

## E. 镜像一致性

| ID | 场景 | 断言 |
|---|---|---|
| CP-T29 | 镜像丢弃一条广播（模拟跳号） | 镜像检测跳号 → 全量重同步 → 哈希与权威一致 |
| CP-T30 | 镜像哈希比对注入不一致 | 触发重同步并记录事件；不继续以错误镜像提交命令（提交时 baseRevision 校验兜底） |
