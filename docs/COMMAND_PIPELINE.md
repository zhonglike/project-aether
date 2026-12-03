# COMMAND_PIPELINE.md — 命令管线权威设计（P0 审查修复 1）

本文件回答：Engine Core 在哪里执行、谁拥有权威场景状态、命令如何序列化/冲突检查/修订/事务、autosave 如何与命令提交交互、Undo/Redo 如何跨来源保持一致。原则：**单一权威、单一历史、单一持久化路径；前端与后端永不静默分叉。**

## 1. Engine Core 的执行位置

Engine Core（`@aether/engine-core`）是纯 TypeScript 库，**同一份实现**在三处运行：

| 实例 | 运行位置 | 角色 |
|---|---|---|
| **权威实例（Authority）** | 后端管理的 Node Core Host 进程（localhost，随后端启动） | 唯一可写场景状态；执行全部命令校验与应用；拥有修订号与命令日志 |
| 编辑器镜像实例（Mirror） | 浏览器（Editor 前端内） | 只读镜像：按修订号顺序应用权威广播的命令；做拾取/预览计算；**永不直接改权威状态、永不写项目文件** |
| 运行时实例（Runtime） | Player 外壳（导出游戏内） | 加载场景快照运行游戏；游戏内状态变化（血量/背包等）是运行时存档数据，与编辑命令体系完全分离 |

后端服务（FastAPI）负责项目/任务/权限/持久化编排，场景命令的校验与应用委托给 Core Host（同机 IPC，带超时）。这样命令语义只有一份 TS 实现，不存在 Python/TS 双实现漂移。

## 2. 权威状态与提交路径

- **权威场景状态**只存在于 Core Host 进程内存（ECS 数据）+ 后端持久化（场景快照文件 + 命令日志）。每打开一个场景，一个权威实例。
- **提交路径**（三类来源同一入口）：
  - Editor：UI 操作 → 构造命令 → `POST /scenes/{id}/commands`（含 baseRevision）→ 后端权限检查 → Core Host 队列。
  - AI Gateway：工具调用 → 后端权限检查 → 同一命令入口（actor=agent 标识）。
  - Backend 内部任务（导入完成放置、世界构建等）：经同一队列提交，actor=system 任务 ID。
- 没有第二条写路径：任何代码不得绕过命令队列直接改场景数据（CI 静态检查：场景数据写 API 仅命令执行器可调用）。

## 3. 序列化与冲突检查

- 每场景一个**单写者队列**：命令按到达顺序串行执行，无并发写。
- 每条命令携带：`commandId`（UUID）、`actor`、`baseRevision`（提交者所见修订号）、`type`、`params`、`writeSet`（触及的 entityId+component+field 集合，由命令类型声明）、可选 `transactionId`。
- 冲突规则：
  - `baseRevision == currentRevision`：直接校验应用。
  - `baseRevision < currentRevision`：比较 writeSet 与中间命令的 writeSet 交集；**无交集 → 自动重定基（rebase）应用**；**有交集 → 拒绝**，返回冲突详情（冲突字段、当前值、冲突命令 actor），提交者重读状态后重新提交。不做静默覆盖。
- 校验失败（schema 不符、引用不存在、权限不足）同样拒绝并返回结构化原因；拒绝的命令不进历史、不占修订号。

## 4. 修订号与事务

- **修订号**：每场景单调递增整数；每条应用的命令 +1；一个事务整体 +1。修订号是镜像同步与冲突检查的唯一时钟。
- **事务**：`begin → 提交多条命令（暂存）→ 全量校验 → 全有或全无应用 → 单次修订递增 → 持久化 → 广播`。用于粘贴实体组、AI 批量构建、世界生成步骤。事务内任一命令校验失败，整事务拒绝并报告失败点。
- 高频拖拽（Gizmo 移动）：拖拽中只做本地视觉预览（不提交）；释放时提交一条合并命令（起止值），避免历史灌爆。

## 5. 持久化与 autosave

持久化不是「定时保存」，而是**命令提交即持久化**：

1. 命令应用后，先追加写入**命令日志**（append-only，同步落盘）；
2. 再广播给镜像；
3. 场景快照 JSON 防抖刷写（≤1s 内合并）并在关闭场景时强制刷写（原子写：临时文件+替换+fsync）。

- autosave 指示 = 已持久化的最新修订号（UI 显示「已保存 r128」）。
- 崩溃恢复：加载最近快照 → 重放其后命令日志 → 状态与崩溃前一致（已广播必已落日志，不丢已确认命令）。
- 快照（M18）是修订号锚点：快照记录修订号，恢复 = 回到该修订号状态（新修订号继续递增，不回退计数）。

## 6. Undo/Redo 跨来源一致性

- 历史是**全局权威历史**（Core Host 持有，含全部 actor 的命令），不是各前端各自一份。
- Undo = 把目标命令的逆命令作为**新命令**经同一队列提交（新修订号、同样冲突检查）。逆命令在原命令应用时由执行器捕获旧值生成，不手写。
- 多 actor 语义：Undo 作用于「最近一条可撤销命令」；若其后有命令改过相同字段，逆命令按当前值重新计算（字段级 set 命令可安全逆转）；无法安全逆转时 Undo 被拒绝并说明原因（不产生漂移状态）。
- Redo 对称：重放被撤销命令的正向命令（同样过队列）。
- 历史范围：会话内（进程重启后撤销栈清空，跨会话恢复靠 M18 快照）；历史深度有上限，超限丢弃最旧并在 UI 明示。
- 运行时状态永不进编辑历史（M15 隔离验收覆盖）。

## 7. 序列图

```mermaid
sequenceDiagram
  participant E as Editor Mirror
  participant A as AI Gateway
  participant B as Backend (FastAPI)
  participant C as Core Host (Authority)
  participant D as Disk (log+snapshot)
  E->>B: POST command (baseRevision=128)
  B->>B: permission check
  B->>C: enqueue command
  C->>C: writeSet conflict check vs r128
  C->>C: apply, revision=129, capture inverse
  C->>D: append command log (sync)
  C-->>B: applied r129
  B-->>E: broadcast command r129
  B-->>A: broadcast command r129
  E->>E: apply to mirror in revision order
  Note over E,C: mirror gap (missed revision) -> full resync (snapshot + log tail)
  A->>B: POST command (baseRevision=128, stale)
  B->>C: enqueue
  C->>C: writeSet overlaps r129 -> reject with conflict detail
  C-->>B: conflict (fields, current values)
  B-->>A: 409 conflict, resubmit after re-read
```

## 8. 防分叉保证（验收要点）

- 镜像只按修订号顺序应用广播；出现跳号立即全量重同步，不猜测补齐。
- 镜像与权威的场景哈希定期比对（调试构建每 N 修订比对一次）；不一致即重同步并记录事件。
- 前端无任何写项目文件的代码路径；文件写入只发生在后端持久化层。
- M0 验收含：双来源并发提交冲突测试、事务原子性测试、崩溃重放测试、镜像跳号重同步测试。
