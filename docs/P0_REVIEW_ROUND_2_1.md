# P0_REVIEW_ROUND_2_1.md — Round 2.1 逐项回应

提交日期：2026-12-03　范围：命令管线硬化（设计修正，无实现）。全部测试为**规格已定（specified）**，未实现、未通过——M0 获批后按规格实现并运行。

## FIX-R21-01 权限撤销线性化

- **原问题**：提交时+执行时两次权限检查仍留竞态窗口（复验后、WAL 提交前撤销）。
- **修正**：命令与权限变更进入同一序列化序；`permissionEpoch` 单调递增并写入每条 WAL 记录；命令以其排序位置的 epoch 复验——撤销排前则 `PERMISSION_REVOKED`，提交排前则保留且不回滚历史；队列取消走同一排序。不再依赖「检查两次」。
- **文件**：docs/COMMAND_PIPELINE.md §2/§11；ADR-013。
- **测试**：CP-T31…T34（提交前撤销、校验后撤销、提交后撤销、队列批量取消）。
- **测试状态**：specified，未实现。
- **剩余限制**：排序器单点吞吐上限未实测（localhost 规模预期足够，M0 记录基线）。

## FIX-R21-02 服务端权威足迹

- **原问题**：客户端声明的 readSet/writeSet 被当作冲突判据，可被省略/伪造绕过。
- **修正**：Core Host 按命令类型足迹函数+params+当前状态推导 canonical 足迹，决策只用 canonical；客户端声明仅提示，欠声明拒绝 `FOOTPRINT_INCOMPLETE`、格式错误拒绝 `FOOTPRINT_MALFORMED`、过度声明允许。足迹作用域含 entity/component/field、存在性、层级、集合成员、场景设置、地形区域、空间范围、查询谓词（含负读与幻影冲突）；重验改变 params 时重算足迹并重查。
- **文件**：docs/COMMAND_PIPELINE.md §3；ADR-013。
- **测试**：CP-T35…T40（欠声明、不声明、过度声明、幻影冲突、存在性、动态足迹）。
- **测试状态**：specified。
- **剩余限制**：每种命令类型的足迹函数需在 M0/M9 逐类型实现与评审；谓词读的判定范围以注册的谓词类型为限。

## FIX-R21-03 WAL 损坏分类

- **原问题**：一切 CRC 失败自动截断，可能丢弃已 ack 记录。
- **修正**：记录含 logSeq、prevHash/recordHash 哈希链、CRC32。三分类：`INCOMPLETE_TAIL`（尾帧字节不足，安全截断）/`CORRUPTED_RECORD`（完整帧校验失败，写阻塞）/`CHAIN_OR_SEQUENCE_BREAK`（缺号/重排/链断，写阻塞）。以「声明长度 vs 实际字节」区分不完整尾与完整损坏帧；永不自动丢弃已 ack 记录，恢复保全已 ack 否则保持阻塞要求备份恢复。
- **文件**：docs/COMMAND_PIPELINE.md §5/§6；ADR-012。
- **测试**：CP-T41…T45（尾截断、中间损坏、缺号、链断裂、已 ack 记录损坏）。
- **测试状态**：specified。
- **剩余限制**：哈希链防篡改不防「整链重写」（需签名链或外部锚定，列为后续可选强化，未承诺）。

## FIX-R21-04 单权威进程锁

- **原问题**：单进程队列不防两个 Core Host 打开同一场景。
- **修正**：OS 排他锁（flock/LockFileEx）+ fencing epoch + hostInstanceId；PID 仅诊断；锁丢失立即停写；Backend 重启重连既有 Core Host（发现文件），不另起权威；锁语义不可靠的文件系统拒绝权威模式并明示。
- **文件**：docs/COMMAND_PIPELINE.md §1；ADR-013。
- **测试**：CP-T49…T53（双宿主竞争、stale 锁恢复、PID 复用、锁丢失停写、Backend 重启重连）。
- **测试状态**：specified。
- **剩余限制**：网络文件系统场景仅做「拒绝+明示」，不提供分布式锁方案（单机产品定位）。

## FIX-R21-05 内存应用失败

- **原问题**：WAL fsync 成功而内存应用失败时状态未定义。
- **修正**：预计算不可变增量+原子版本切换压缩失败面；仍失败则不 ack、停写、进 `AUTHORITY_RECOVERY_REQUIRED`、丢弃内存状态、从快照+WAL 重构并校验 revision/stateHash/logSeq/哈希链，通过才恢复写入，否则保持阻塞。已入 WAL 的命令经幂等重试返回已提交结果。
- **文件**：docs/COMMAND_PIPELINE.md §4/§6；ADR-012。
- **测试**：CP-T54（应用失败注入）、CP-T04/T05 联动。
- **测试状态**：specified。
- **剩余限制**：不可变增量对超大场景的内存开销需 M0 实测（结构共享缓解）。

## FIX-R21-06 ack 语义修正

- **原问题**：ack 被表述为「对所有镜像可见」，混淆持久化与传播。
- **修正**：ack=「已作为权威修订 R 持久化提交、崩溃后可恢复」；广播为最终一致传播，失败不回滚；镜像独立跟踪 appliedRevision，跳号全量重同步（一致快照+WAL 尾）；STALE 镜像禁用编辑提交直至重同步；过期 baseRevision 按冲突规则处理。
- **文件**：docs/COMMAND_PIPELINE.md §7/§11；ADR-012。
- **测试**：CP-T55（ack 后断连重同步）、CP-T29/T30。
- **测试状态**：specified。
- **剩余限制**：无。

## FIX-R21-07 幂等键完整性

- **原问题**：仅按 commandId 去重，未防同 ID 异 payload/actor、并发双执行、拒绝结果语义不明。
- **修正**：每 commandId 持久化请求指纹/actor/canonical payload/transactionId/终局结果/修订号/状态；同 ID 异指纹 → `IDEMPOTENCY_KEY_REUSE`；并发单飞加入原提交；**终局结果（含拒绝）缓存**，新尝试须用新 commandId（策略明示）；事务重试返回完整原结果、事务内命令同映射原子结果。
- **文件**：docs/COMMAND_PIPELINE.md §8；ADR-013。
- **测试**：CP-T56…T60（异 payload、异 actor、并发重复、事务重启重试、拒绝缓存）。
- **测试状态**：specified。
- **剩余限制**：幂等记录保留期与 WAL 保留期绑定；超长保留的存储成本 M0 评估。

## FIX-R21-08 检查点与轮转协议

- **原问题**：快照发布与日志轮转未作为单一崩溃安全协议定义，平台保证被默认等同。
- **修正**：临时写→flush→读回校验→原子发布→元数据（revision/WAL 段偏移/stateHash）落盘→才退役旧段；两代保留至新检查点独立可恢复。平台适配分别记录：Linux（rename+dir fsync）、macOS（F_FULLFSYNC）、Windows（MoveFileEx+FlushFileBuffers，无目录 fsync 等价物，以发布顺序保证）。
- **文件**：docs/COMMAND_PIPELINE.md §10；ADR-012。
- **测试**：CP-T46…T48（快照写中断、元数据失败、轮转中断）。
- **测试状态**：specified。
- **剩余限制**：Windows/macOS 适配行为待真机验证（[WIN] 类，M0 先验 Linux 路径）。

## FIX-R21-09 确定性恢复与 Undo/Redo

- **原问题**：恢复可能重跑非确定性生成；Redo 失效与 force-undo 权限未定。
- **修正**：命令分 DETERMINISTIC / RESULT_RECORDED 两类，后者持久化确定结果（资产 ID/种子/增量），恢复只重放增量、永不重跑 Provider/随机/网络。Undo/Redo 保留原所有权与修订链接；Redo 在 affectedFields 被后续写集触及或前置条件破坏时失效（`REDO_INVALIDATED`）。force-undo 为独立能力 `scene.force-undo`，默认不授予 Agent；执行前展示确切字段与被覆盖命令并审计。
- **文件**：docs/COMMAND_PIPELINE.md §4/§9；ADR-013。
- **测试**：CP-T61…T64（确定性重放、Redo 失效、未授权 force-undo、授权 force-undo 审计）。
- **测试状态**：specified。
- **剩余限制**：RESULT_RECORDED 增量体积（大资产生成）以引用资产 ID 而非内嵌数据控制，M4/M36 落地时复核。

## FIX-R21-10 测试规格扩展

- **原问题**：Round 2 规格未覆盖本轮 16 类场景。
- **修正**：保留 CP-T01…T30 不变，新增 CP-T31…T64（34 条），每条含前置/动作/断言，覆盖审查列出的全部场景。
- **文件**：docs/TEST_SPECS_COMMAND_PIPELINE.md §F–I。
- **测试状态**：全部 specified；无一 implemented/passed（实现未获批准，不冒充）。

## 一致性检查

- 追溯矩阵：R-M0/R-X1/R-X2 更新（权限线性化、足迹、WAL 分类、幂等、CP-T01…T64）。
- MODULE_MAPPING M0 验收、ACCEPTANCE_CRITERIA M0 条目同步 CP-T 范围。
- 全文检索旧表述（「对所有镜像可见」ack 旧语义、自动截断旧语）已清除（见提交记录）。
- 未改动：已批准的 FIX 2/4/5 结论、ADR-001…011 既有决策（ADR-010 按 Round 2/2.1 强化、ADR-012 更新、新增 ADR-013）。

## 停止点

Round 2.1 设计修正完成，暂停等待人工审查。未启动 M0，未实现命令管线，未改动无关子系统。
