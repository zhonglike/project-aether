# COMMAND_PIPELINE.md — 命令管线权威设计（P0 审查 Round 2 修订版）

本文件回答：Engine Core 在哪里执行、谁拥有权威场景状态、命令如何原子提交/冲突检查/修订/事务、持久化崩溃窗口如何关闭、Undo/Redo 如何跨来源安全、幂等与权限竞态如何处理。原则：**单一权威、单一历史、单一持久化路径；未持久化不确认；无法保证一致时写阻塞而非带病写入。**

## 1. Engine Core 的执行位置

Engine Core（`@aether/engine-core`）是纯 TypeScript 库，**同一份实现**在三处运行：

| 实例 | 运行位置 | 角色 |
|---|---|---|
| **权威实例（Authority）** | 后端管理的 Node Core Host 进程（localhost，随后端启动） | 唯一可写场景状态；执行全部命令校验与应用；拥有修订号与命令日志 |
| 编辑器镜像实例（Mirror） | 浏览器（Editor 前端内） | 只读镜像：按修订号顺序应用权威广播的命令；做拾取/预览计算；**永不直接改权威状态、永不写项目文件** |
| 运行时实例（Runtime） | Player 外壳（导出游戏内） | 加载场景快照运行游戏；游戏内状态变化（血量/背包等）是运行时存档数据，与编辑命令体系完全分离 |

后端服务（FastAPI）负责项目/任务/权限/持久化编排，场景命令的校验与应用委托给 Core Host（同机 IPC，带超时）。命令语义只有一份 TS 实现，不存在 Python/TS 双实现漂移。

## 2. 权威状态与提交路径

- **权威场景状态**只存在于 Core Host 进程内存（ECS 数据）+ 后端持久化（命令日志 WAL + 场景快照）。每打开一个场景，一个权威实例。
- **提交路径**（三类来源同一入口）：
  - Editor：UI 操作 → 构造命令 → `POST /scenes/{id}/commands` → 后端权限检查 → Core Host 队列。
  - AI Gateway：工具调用 → 后端权限检查 → 同一命令入口（actor=agent 标识）。
  - Backend 内部任务（导入完成放置、世界构建等）：经同一队列提交，actor=system 任务 ID。
- 没有第二条写路径：任何代码不得绕过命令队列直接改场景数据（CI 静态检查：场景数据写 API 仅命令执行器可调用）。
- **提交顺序由服务器赋值**：命令入队时由 Core Host 分配单调递增的 `commitSeq`；修订号按 commitSeq 顺序产生。客户端时间戳不参与排序。

## 3. 命令模型

每条命令携带：

| 字段 | 含义 |
|---|---|
| `commandId` | 客户端生成的 UUID，幂等去重键 |
| `transactionId` | 可选；同一事务的命令共享，事务整体幂等 |
| `actor` | 提交者身份（用户/Agent/系统任务） |
| `baseRevision` | 提交者构造命令时所见的修订号 |
| `type` / `params` | 命令类型与参数 |
| `readSet` | 构造 params 时实际读取的 entityId+component+field 集合（由命令构造器声明） |
| `writeSet` | 将修改的 entityId+component+field 集合 |
| `preconditions` | 断言列表（如 `field == value`、`entity exists`、`entityRevision == n`），应用前必须成立 |
| `validationRevision` | 服务器执行校验时的修订号（服务器填写，记录在案） |

## 4. 原子提交协议（关闭崩溃窗口）

提交分五步，**确认（ack）只在持久化完成后发出**：

1. **校验与预计算**：在当前权威状态上校验命令（schema、引用、readSet/writeSet 冲突、preconditions、权限复验 §7）；预计算状态增量与逆命令记录（§6），不修改权威状态。
2. **写日志**：把提交记录（`revision`、`commandId`、`transactionId`、命令、逆命令记录、长度前缀 + CRC32 校验和）追加写入命令日志（WAL）。
3. **落盘**：`fsync` 日志文件（新文件首次创建时同时 fsync 目录）。**此步成功前不应用、不确认。**
4. **应用**：把预计算增量应用到内存权威状态，修订号 +1（事务整体 +1）。
5. **确认与广播**：向提交者返回 ack（语义见下），向镜像广播已提交命令。

**ack 语义**：ack 表示「该命令已持久化、进程崩溃后必然存在、且在修订号 R 对所有镜像可见」。未收到 ack 的命令，提交者不得假定成功或失败——以同一 `commandId` 重试，由去重机制（§7）返回确定结果。

**持久化失败处理**：
- 第 2/3 步失败（写错误、fsync 失败、磁盘满）：命令**未应用**，返回 `PERSISTENCE_FAULT`；场景进入**写阻塞恢复态**（§5），权威状态停留在最后已确认修订，继续提供只读服务。
- 绝不出现「内存已改、日志未落」的分叉：应用严格发生在落盘之后。

**耐久策略**：默认**每提交 fsync**（localhost 本地盘、记录小，成本可接受，M0 实测记录）。可选组提交（group commit，≤10ms 窗口合并多条后一次 fsync）仅在用户显式开启性能模式时启用，且 ack 仍只在批次 fsync 后发出——耐久语义不变，只改变延迟分布。策略写入项目配置并在 UI 明示。

## 5. 恢复与写阻塞态

- **部分写入的日志记录**：记录以「长度前缀 + CRC32」分帧。恢复扫描时在第一条不完整/校验失败记录处停止，该记录及其后尾部截断丢弃——其 ack 从未发出（ack 在 fsync 后），提交者重试由去重收敛。截断事件写审计并在 UI 提示。
- **快照/日志检查点一致性**：快照文件头记录 `(revision, logOffset, stateHash)`。检查点流程：写临时快照 → fsync → 原子 rename → fsync 目录 → 之后才允许轮转/截断 ≤ 该修订的日志。恢复：加载快照 → 重放 revision > 快照.revision 的日志记录 → 重放后校验 stateHash 与日志链哈希；不一致则进入写阻塞态。
- **写阻塞恢复态**：触发条件 = 持久化失败、日志校验失败（非尾部截断可修复类）、快照哈希不一致。行为：拒绝一切写命令（`PERSISTENCE_FAULT`）、读请求以最后已验证状态服务、UI 显示恢复指引；自动恢复先尝试（尾部截断+重放+哈希验证），验证通过自动解除阻塞；验证失败则保持阻塞，等待用户从快照/备份恢复（M18/M28）。阻塞期间不接受「带病写入」。
- **崩溃注入测试**在每个提交边界执行（见测试规格 CP-T01…T08）：杀进程于写日志前/记录中段/写后未 fsync/fsync 后未应用/应用后未 ack/快照临时写中/rename 中/日志轮转中；恢复后断言：已 ack 命令全部存在、未 ack 命令至多完整存在一条且可由重试收敛、状态哈希链连续。

## 6. 冲突检测与重定基（rebase）

`baseRevision > currentRevision`（未来修订号）直接拒绝（`INVALID_REVISION`）。`baseRevision < currentRevision` 时，rebase 必须同时满足三条件，缺一即拒绝或要求重验：

1. `writeSet` 与中间命令的 writeSet 无交集；
2. `readSet` 与中间命令的 writeSet 无交集（结果不依赖过期读取）；
3. 全部 `preconditions` 在当前修订下仍成立（服务器以 `validationRevision = currentRevision` 重新校验）。

不满足时：命令类型支持**重验**（revalidate，如「按当前地形高度放置」可重算 params）则服务器以当前状态重算并标记 `rebasedWithRevalidation` 后应用；不支持则拒绝并返回过期读取详情（哪些 readSet 字段已被谁改动），提交者重读后重新提交。

**示例**：
- 安全 rebase：命令改实体 A 的材质颜色（readSet=∅ 或仅 A 材质），期间实体 B 被移动 → 三条件满足，直接应用。
- 不安全（过期读）：命令「把桥墩放到地形高度 h（r120 时采样）」readSet 含地形高度场区域，r121 有人雕刻该区域 → 条件 2 失败；该命令类型支持重验 → 以新高度重算后应用并标记；若命令写死高度值且带 precondition `terrainHeight == h` → 条件 3 失败，拒绝。
- 不安全（读-改-写）：命令「把计数器 +1」params 由读到的当前值算出，期间计数器已被改 → precondition `counter == 读到的值` 失败，拒绝（防止丢失更新）。

## 7. 幂等与权限竞态

- **commandId 去重**：服务器维护 commandId→提交结果映射（会话内内存 + 日志中可重建）。重复提交同一 commandId 直接返回原结果（原修订号），不重复应用。网络重试、客户端超时重发均收敛。
- **transactionId 幂等**：同一 transactionId 重试返回同一事务结果；事务部分命令已落日志时以事务提交记录为准（事务是单条日志记录：全有或全无）。
- **权限复验**：权限在提交时检查一次、**执行时（出队应用前）再检查一次**（能力/授权可能在排队期间被撤销）。复验失败 → 拒绝（`PERMISSION_REVOKED`），不应用、不占修订号。
- **撤销传播**：权限撤销事件使队列中该 actor/能力的待执行命令批量取消并逐条返回拒绝结果；正在校验未落日志的命令在落日志前中止；已落日志的命令不受影响（撤销不回滚历史，历史修正走 Undo/快照）。
- 测试覆盖：重复提交、事务重试、未来 baseRevision、排队中撤销、执行瞬间撤销（见 CP-T20…T25）。

## 8. 安全 Undo/Redo

每条可逆命令在提交记录中保存完整逆信息：

| 字段 | 内容 |
|---|---|
| `originalValues` | 受影响字段的原值 |
| `resultingValues` | 应用后的新值 |
| `affectedFields` | entityId+component+field 列表 |
| `inversionPreconditions` | 逆转前置条件：每字段当前值须等于 resultingValue（或该字段自此命令后未被触及） |
| `actor` / `owner` | 命令所有者 |
| `revisionApplied` | 应用修订号；每字段的 lastTouchRevision |

Undo 规则：
- Undo = 把逆命令作为**新命令**经同一队列提交（新修订号、同等冲突与权限检查）。
- **所有权**：默认仅命令 owner 可 Undo 自己的命令；Undo 他人命令需要显式确认（UI 显示原 actor 与影响范围），确认后以操作者身份提交并审计。
- **前置条件校验**：inversionPreconditions 不成立（字段已被后续命令改动）→ **拒绝**并返回冲突说明（哪些字段、被哪条命令改动）；用户可选择显式冲突解决（强制逆转=以新命令覆盖当前值，记录为 force-undo 并审计）或放弃。绝不静默覆盖他人后续修改。
- Redo 对称：校验「当前值 == originalValues」等前置条件后重放正向命令；不成立同样拒绝/显式解决。
- 历史范围：会话内（重启后撤销栈清空，跨会话靠 M18 快照）；深度有上限，超限丢弃最旧并明示。运行时状态永不进编辑历史。

## 9. 序列图

```mermaid
sequenceDiagram
  participant E as Editor Mirror
  participant A as AI Gateway
  participant B as Backend (FastAPI)
  participant C as Core Host (Authority)
  participant D as WAL + Snapshot
  E->>B: POST command (commandId, baseRevision=128)
  B->>B: permission check (submit-time)
  B->>C: enqueue (server assigns commitSeq)
  C->>C: dedupe commandId; revalidate permission (execution-time)
  C->>C: readSet/writeSet/preconditions check @ validationRevision=128
  C->>D: append commit record (len+CRC32)
  C->>D: fsync
  C->>C: apply to authoritative state, revision=129
  C-->>B: ack r129 (durable)
  B-->>E: ack + broadcast r129
  B-->>A: broadcast r129
  A->>B: POST command (baseRevision=128, readSet overlaps r129 writes)
  B->>C: enqueue
  C->>C: stale-read detected -> revalidate or reject
  C-->>B: 409 stale-read detail / rebased r130
  Note over C,D: fsync failure -> no apply, PERSISTENCE_FAULT, scene write-blocked
  Note over E,C: mirror revision gap -> full resync (snapshot + log tail)
```

## 10. 防分叉保证（验收要点）

- 镜像只按修订号顺序应用广播；出现跳号立即全量重同步，不猜测补齐。
- 镜像与权威的场景哈希定期比对（调试构建每 N 修订比对一次）；不一致即重同步并记录事件。
- 前端无任何写项目文件的代码路径；文件写入只发生在后端持久化层。
- M0 验收含：八个崩溃注入点、过期读拒绝、rebase 三条件、多 actor Undo 冲突、重复提交去重、排队撤销——规格见 `docs/TEST_SPECS_COMMAND_PIPELINE.md`（CP-T01…）。
