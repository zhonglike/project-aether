# COMMAND_PIPELINE.md — 命令管线权威设计（P0 Round 2.1 修订版）

已批准原则（保持不变）：每场景一个权威 Core Host；一份 TypeScript Engine Core 实现；Editor 为只读镜像；Player 运行时状态与编辑历史分离；单一序列化提交路径；WAL 追加+fsync 先于内存应用与确认；单调修订号；读/写集冲突检测与条件重定基；原子事务；幂等提交；Undo/Redo 走同一管线；完整性失败时写阻塞而非带病写入。

本版按 Round 2.1 十项修正硬化：权限线性化、服务端权威足迹、WAL 损坏三分类、单权威进程锁、内存应用失败恢复、ack 语义修正、幂等键完整性、检查点/轮转协议、确定性恢复与 force-undo 能力。

## 1. 执行位置与权威状态

Engine Core（`@aether/engine-core`）同一份 TS 实现三处运行：

| 实例 | 位置 | 角色 |
|---|---|---|
| 权威实例 | 后端管理的 Node Core Host 进程 | 唯一可写场景状态；命令校验/应用；修订号与 WAL 所有者 |
| 编辑器镜像 | 浏览器 | 只读镜像；按修订号应用广播；永不写项目文件 |
| 运行时实例 | Player 外壳 | 加载快照运行游戏；运行时状态与编辑历史分离 |

后端（FastAPI）负责项目/任务/权限/持久化编排；场景命令语义只在 engine-core（Core Host 执行），无双实现。

**单权威保证（R21-04）**：Core Host 启动时对项目/场景获取 **OS 级排他锁**（Linux/macOS `flock`、Windows `LockFileEx`，锁文件随进程持有至退出）；锁文件记录 `hostInstanceId`、**authority fencing epoch**（每次成功获取递增）、PID、进程启动时间、boot id。规则：
- 已有有效持有者时，第二个 Core Host 不得成为权威（只能报错退出或以只读诊断模式运行）。
- PID 文件仅作诊断，**不作权威判据**（防 PID 复用误判）；权威以 OS 锁为准——锁随进程死亡自动释放，stale 锁文件由新持有者覆写并递增 fencing epoch。
- WAL 每条记录携带 authority epoch；每次提交前校验「本进程仍持有锁且 epoch 为当前」；**锁丢失或无法验证所有权 → 立即停写**（进入写阻塞，见 §6）。
- Backend 重启而 Core Host 仍在运行：Backend 经发现文件（hostInstanceId+端点+epoch）重连既有 Core Host；Core Host 不可达但锁被持有时等待重试，**不另起第二个权威**；锁已释放才启动新 Core Host（epoch+1，从 WAL 恢复）。
- 文件系统限制：网络共享（NFS/SMB）等锁语义不可靠的文件系统上，锁文件须放在本地文件系统目录；检测到锁不可靠时拒绝以权威模式打开场景并明示原因，不假装安全。

## 2. 提交路径与排序

- 三类来源同一入口：Editor（HTTP 命令 API）、AI Gateway（工具调用）、Backend 内部任务。无第二条写路径。
- **统一排序机制**：命令与权限变更进入同一序列化序。排序器为每个事件分配单调 `commitSeq`；修订号按 commitSeq 顺序产生。客户端时间戳不参与排序。
- **权限线性化（R21-01）**：维护单调递增的 `permissionEpoch`；每次权限变更（授予/撤销/策略变更）是一个排序事件，递增 epoch。命令的**提交线性化点**是它在排序中的位置：
  - 撤销事件排在命令提交之前 → 命令执行时以新 epoch 复验，授权已失 → 拒绝 `PERMISSION_REVOKED`，不落 WAL。
  - 命令提交排在撤销之前 → 命令已提交，撤销不回滚已提交历史（历史修正走 Undo/快照）。
  - 每条 WAL 提交记录存储提交时的 `permissionEpoch`。
  - 队列取消使用同一排序：撤销事件之后排队的受影响命令在其轮次被复验拒绝并逐条返回结果。
  - 不依赖「检查两次」：两次检查只是实现手段，正确性来自排序线性化——复验发生在命令的排序位置上，与撤销事件的相对顺序唯一确定结果。

## 3. 命令模型与服务端权威足迹（R21-02）

命令字段：`commandId`、`transactionId?`、`actor`、`baseRevision`、`type`、`params`、客户端声明的 `declaredReadSet?`/`declaredWriteSet?`（仅作提示）、`preconditions`。

**足迹由服务器权威推导**：Core Host 按「命令类型注册的足迹函数 + params + 当前权威状态」计算 **canonical read/write footprint**。冲突与 rebase 决策只用 canonical 足迹，永不信任客户端声明。
- 客户端声明若存在，必须是 canonical 足迹的超集（过度声明允许）；欠声明（canonical ⊄ declared）→ 拒绝 `FOOTPRINT_INCOMPLETE` 并返回 canonical 足迹供客户端修正构造器；声明格式错误 → `FOOTPRINT_MALFORMED`。未声明时服务器直接使用 canonical（正确性不依赖客户端）。
- 足迹作用域类型：entity、component、field、entity-existence（创建/删除）、hierarchy（父/子关系）、collection-membership（场景实体集、标签集）、scene-settings、terrain-region（地形区域/瓦片）、spatial-range（AABB 范围）、query-predicate（查询谓词+结果集版本）。
- **负读（negative reads）**：命令行为依赖「某实体/结果不存在」时，足迹记录 query-predicate 条目（如「区域 R 内无 tag=bridge 的实体」）；中间命令创建匹配实体 → 谓词读冲突（phantom conflict），rebase 拒绝或重验。
- 动态足迹：revalidation 改变 params 时重算 canonical 足迹并重跑全部冲突检查。

冲突与 rebase（沿用 Round 2 三条件，足迹换 canonical）：
- `baseRevision > currentRevision` → 拒绝 `INVALID_REVISION`。
- rebase 须同时满足：① canonical writeSet 与中间写集不交；② canonical readSet（含谓词读）不被中间写集触及；③ 全部 preconditions 在当前修订成立（以 `validationRevision=currentRevision` 记录）。
- 不满足：命令类型支持重验则重算 params+足迹后重查（标记 `rebasedWithRevalidation`）；否则拒绝并返回冲突详情。

## 4. 原子提交协议

五步：**校验预计算 → 写 WAL → fsync → 应用 → ack+广播**。

1. 校验：schema、引用、canonical 足迹冲突、preconditions、权限（在命令排序位置以当前 permissionEpoch 复验）；预计算**不可变状态增量**（copy-on-write：构造下一状态版本，不原地修改当前状态）与逆命令记录。
2. 写 WAL：追加提交记录（§5 格式）。
3. fsync（默认每提交；组提交 ≤10ms 为可选性能模式，ack 语义不变）。
4. 应用：原子切换状态版本引用，修订号 +1（事务整体 +1）。因增量已预计算且切换为单步引用赋值，应用失败面被压缩到极小（§6 处理残余失败）。
5. ack + 广播（语义 §7）。

**确定性（R21-09）**：命令类型声明确定性类——`DETERMINISTIC`（可由 params+状态重算）或 `RESULT_RECORDED`（涉及 AI 生成/随机/外部计算：提交记录持久化**确定结果**——生成资产 ID、种子、状态增量）。恢复只重放记录的增量，**永不重跑 AI Provider、网络请求、随机生成或环境相关计算**。

## 5. WAL 格式与损坏分类（R21-03）

每条记录：`[length][payload][crc32]` 分帧；payload 含 `logSeq`（单调递增）、`prevHash`、`recordHash = H(prevHash ‖ payloadCore)`、`revision`、`authorityEpoch`、`permissionEpoch`、`commandId`、`transactionId?`、`actor`、canonical 命令、状态增量、逆命令记录、幂等结果。CRC32 检随机损坏；哈希链检连续性（缺失/重排/篡改）。

恢复扫描按三类分类处置，**不自动截断一切 CRC 失败**：

| 分类 | 判定 | 处置 |
|---|---|---|
| `INCOMPLETE_TAIL` | 最后一帧不完整：长度字段本身截断，或声明长度 > 文件剩余字节，且其后无任何字节 | 安全截断（其 ack 不可能已发出：ack 在完整记录 fsync 之后）；截断事件审计+UI 提示 |
| `CORRUPTED_RECORD` | 帧完整（字节数满足声明长度）但 CRC 或 recordHash 校验失败 | **写阻塞恢复**（§6）；不自动丢弃；要求备份恢复 |
| `CHAIN_OR_SEQUENCE_BREAK` | logSeq 缺号/重排、prevHash 与前条 recordHash 不衔接 | **写阻塞恢复**；同上 |

区分依据：完整帧 = 文件中存在声明长度的全部字节；不完整 = 字节不足。完整帧 CRC 失败说明「曾经完整落盘的记录被损坏」（含已 ack 记录事后损坏），绝不按撕裂尾处理。恢复必须保全全部已 ack 命令，否则保持阻塞并要求备份恢复——永不自动丢弃已 ack 记录。

## 6. 恢复、写阻塞与内存应用失败（R21-05）

- **写阻塞恢复态**触发：WAL `CORRUPTED_RECORD`/`CHAIN_OR_SEQUENCE_BREAK`、快照哈希不一致、持久化失败、权威锁丢失、内存应用失败。行为：拒绝一切写（`PERSISTENCE_FAULT`/`AUTHORITY_RECOVERY_REQUIRED`）、读以最后已验证状态服务、UI 显示恢复指引。
- **内存应用失败**（WAL 已 fsync 但应用/切换失败）：不 ack；立即停写；进入 `AUTHORITY_RECOVERY_REQUIRED`；**丢弃可能部分变更的内存状态**，从最后已验证快照+WAL 重构；校验 revision、stateHash、logSeq、哈希链；全部通过才恢复写入；否则保持阻塞要求人工恢复。注：该命令已在 WAL 中，重构后存在；提交者未收到 ack，以同 commandId 重试由幂等机制返回已提交结果。
- 自动恢复顺序：锁校验 → 快照加载与哈希验证 → WAL 扫描分类 → （仅 INCOMPLETE_TAIL 截断）→ 重放增量 → 哈希链与 stateHash 验证 → 解除阻塞。任一步失败保持阻塞。

## 7. ack 语义与镜像同步（R21-06）

**ack 语义**：「该命令已作为权威修订 R 持久化提交，进程崩溃后可恢复。」ack **不**表示所有镜像已收到 R。
- ack 在持久化提交后发出；广播是最终一致的传播机制，广播失败不回滚已提交命令。
- 每镜像独立跟踪 `appliedRevision`；修订跳号 → 全量重同步：服务器提供一致快照（修订 S）+ WAL 尾（S+1…当前），重同步流与新提交衔接（追赶至实时）。
- 过期镜像（appliedRevision < 当前或存在跳号）标记 STALE：其 UI 禁用编辑提交直至重同步完成；以过期 baseRevision 提交的命令按 §3 冲突规则处理（rebase 或拒绝），不假装拥有当前状态。
- 未收到 ack 的命令：提交者以同 commandId 重试（§8）。

## 8. 幂等键完整性（R21-07）

每 `commandId` 持久化（WAL 可重建）：请求指纹（canonical payload+actor+type 的哈希）、actor、canonical payload、transactionId、最终结果、提交修订号、终局状态。

- 同 ID + 同指纹 → 返回原结果，不重复执行。
- 同 ID + 不同 actor 或 payload → 拒绝 `IDEMPOTENCY_KEY_REUSE`。
- 并发重复提交：单飞（single-flight）——在途重复请求加入原提交并共享其结果，绝不双执行。
- **拒绝结果的缓存策略（明确）**：全部终局结果（含拒绝）按 commandId 缓存并可由 WAL 重建；同 ID+同指纹重试返回同一终局结果。状态变化后想重试（如冲突已消解、权限已恢复）必须使用**新 commandId**（新尝试）。此策略保证重试确定性，代价是客户端需为新尝试生成新 ID——写入 API 文档。
- 事务重试：返回完整原事务结果；事务内每条命令映射到同一原子结果（全提交于修订 R，或全拒绝并附原因）。

## 9. 安全 Undo/Redo 与 force-undo（R21-09）

逆记录字段：`originalValues`、`resultingValues`、`affectedFields`、`inversionPreconditions`（每字段当前值须等于 resultingValue 或自该命令后未被触及）、`actor`/`owner`、`revisionApplied`、每字段 lastTouchRevision、原 commandId 链接。

- Undo = 逆命令经同一管线提交（新修订、同样冲突/权限检查）；默认仅 owner 可 Undo 自己的命令；Undo 他人命令需显式确认。
- 前置条件不成立 → 拒绝并返回冲突说明（字段、改动命令、actor）；**不静默覆盖**他人后续修改。
- **Redo 失效**：Redo 条目在其 affectedFields 被后续已提交命令的 canonical writeSet 触及、或 Redo 前置条件（当前值==originalValues）不成立时失效；Redo 尝试返回 `REDO_INVALIDATED` 并说明失效原因。
- **force-undo** 是独立高风险能力 `scene.force-undo`：默认**不授予 Agent 身份**（仅人类用户；授予 Agent 需用户显式策略变更）；执行前必须展示将被覆盖的确切字段与命令清单并经确认；强制执行产生审计记录（操作者、被覆盖命令、字段、原值→新值）。

## 10. 快照检查点与 WAL 轮转协议（R21-08）

检查点与轮转作为单一崩溃安全协议：

1. 写新快照至临时文件；
2. flush 并**读回校验**（stateHash）；
3. 原子发布（rename 替换）；
4. 持久化检查点元数据 `(revision, walSegment, walOffset, stateHash, authorityEpoch)`（元数据文件同样临时写+flush+rename）；
5. 新检查点可独立恢复后，才允许退役旧 WAL 段；
6. 新检查点验证通过前，保留上一代可恢复快照+WAL 链（两代保留）。

平台存储适配（不假设各平台保证相同）：
- **Linux**：rename 原子；文件 fsync + 目录 fsync。
- **macOS**：rename 原子；耐久用 `F_FULLFSYNC`（普通 fsync 可能不刷驱动缓存），适配层封装。
- **Windows**：`MoveFileEx(REPLACE_EXISTING)` 发布；`FlushFileBuffers` 刷文件；无等价目录 fsync——以「元数据文件写后 FlushFileBuffers + 发布顺序」保证可恢复性，适配层记录该平台的实际保证等级。
存储适配接口：`writeTemp / flushFile / publishAtomic / flushDir(best-effort per platform)`，每平台保证在适配层文档中明示。

## 11. 序列图

```mermaid
sequenceDiagram
  participant E as Editor Mirror
  participant B as Backend
  participant C as Core Host (Authority)
  participant D as WAL + Snapshot
  E->>B: POST command (commandId, baseRevision=128)
  B->>C: enqueue (commitSeq assigned; permissionEpoch=7)
  C->>C: single-flight dedupe; canonical footprint derived
  C->>C: conflict+precondition check @ validationRevision
  C->>C: permission revalidate at commit position (epoch 7)
  C->>D: append record (logSeq, prevHash, CRC) + fsync
  C->>C: swap immutable state version, revision=129
  C-->>B: ack r129 (durably committed; mirrors may lag)
  B-->>E: ack; broadcast r129 (eventual)
  Note over B,C: revocation event sequenced before a queued command -> PERMISSION_REVOKED at its turn
  Note over C,D: apply failure after fsync -> AUTHORITY_RECOVERY_REQUIRED, rebuild from snapshot+WAL
  Note over E,C: mirror gap -> resync (snapshot@S + WAL tail)
```

## 12. 验收要点

M0 验收基线：`docs/TEST_SPECS_COMMAND_PIPELINE.md` CP-T01…T48（含八崩溃注入点、权限线性化、足迹绕过、幻影冲突、WAL 三分类、双权威竞争、锁恢复、应用失败、镜像断连、幂等键复用、并发重复、事务重启重试、检查点中断、确定性重放、Redo 失效、未授权 force-undo）。
