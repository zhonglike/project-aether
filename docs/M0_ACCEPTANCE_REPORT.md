# M0 验收报告 — Core Foundation

日期：2026-12-03　状态：**IMPLEMENTED（验收标准全部有实测证据，见下）**

## 模块与状态

M0 Core Foundation：权威 TypeScript 引擎核心、序列化/迁移、命令执行器、WAL 持久化与恢复、单写者 Core Host、后端集成、编辑器骨架。

## 已完成

**engine-core（`packages/engine-core`，零 DOM/Three 依赖）**
- 场景数据模型（formatVersion 1）+ 组件注册表（Transform/MeshRenderer/Light/Camera/Collider/Rigidbody，字段校验，未知字段保留）
- 规范序列化（排序键 JSON）+ SHA-256 状态哈希 + v0→v1 迁移链（未知字段往返保留）
- 运行时 ECS（uint32 运行时 ID ↔ UUID、组件存储、查询、标签/子级查询）
- 命令执行器：服务端 canonical 足迹（entity/component/field/existence/hierarchy/collection/sceneSetting/terrain/spatial/query 含幻影冲突）、baseRevision 冲突检测、三条件重定基（写不交/读不旧/前置成立）、revalidate 重算、权限线性化（permissionEpoch 与提交同序）、幂等（指纹/单飞/终局缓存/键复用拒绝）、安全 Undo/Redo（逆转前置条件、他人改动保护、force-undo 能力+确认+审计）、原子事务（临时视图预计算、单记录单修订、事务 Undo）、RESULT_RECORDED 确定性重放、镜像增量同步与 resync
- WAL：长度前缀+CRC32 分帧、SHA-256 哈希链、logSeq、fsync 后才应用与 ack、损坏三分类（INCOMPLETE_TAIL 可截断 / CORRUPTED_RECORD 写阻塞 / CHAIN_OR_SEQUENCE_BREAK 写阻塞）、段轮转
- 检查点：不可变快照世代+清单指针（snapshotId/revision/WAL 段/偏移/logSeq/stateHash/哈希链锚点）、≥2 代保留、清单发布后才退役旧段、世代回退
- 幂等/撤销摘要随检查点持久化（段退役后去重仍有效）
- 资产注册表：暂存→哈希验证→持久发布→引用校验；恢复校验被引用资产；孤儿回收（暂存 TTL、已发布仅标记候选、被引用永不删）

**Core Host（`services/core-host`）**
- 单权威锁：O_EXCL 锁文件+心跳+fencing epoch+PID 复用防护（启动时间/开机 ID）；锁丢失停写；过期锁接管 epoch+1
- 认证 IPC：Unix socket 0600、握手校验 token/scene/hostInstanceId/fencingEpoch/协议版本、actor 会话绑定（payload actor 不符拒绝）、长度前缀 JSON 帧
- 检查点策略：每 50 提交 + 关闭时

**后端（`services/backend`，FastAPI+SQLite）**
- 项目/场景 CRUD、命令/事务/Undo/Redo、状态/增量、权限授予撤销+投影（WAL 为权威、投影可重建）、资产上传发布、审计日志
- Host 管理：发现文件重连（不拉第二权威）、锁竞争失败回退重连、超时以 commandId 收敛
- API 令牌认证 + actor 绑定（owner 会话；agent 令牌可配置）

**编辑器骨架（`apps/editor`，React+Zustand）**
- 项目/场景选择与新建、只读镜像（增量应用+resync）、实体增删改、Undo/Redo、修订号与写阻塞横幅、保存并关闭

## 测试证据（真实运行）

| 套件 | 命令 | 结果 |
|---|---|---|
| engine-core | `pnpm --filter @aether/engine-core test` | 74/74 通过（foundation 9 + executor 33 + store 22 + cp-supplement 10） |
| core-host | `pnpm --filter @aether/core-host test` | 8/8 通过（真实进程：锁竞争/过期接管/PID 复用/锁丢失/IPC 认证/重连/镜像） |
| backend | `pytest tests/` | 3/3 通过（健康+认证、全场景流、CP-T66 投影重建） |
| editor e2e | `npx tsx tests/e2e-editor.mts` | 12 项断言全过（真实编辑器 store 代码→后端→Core Host） |
| editor build | `pnpm --filter @aether/editor build` | 成功（233KB） |
| 截图 | headless Chrome | docs/evidence/m0/editor-skeleton.png |

**CP-T01…T78**：78 条全部实现并有对应测试（索引核查：每个 ID 均被测试引用且通过）。覆盖：八崩溃注入点、冲突/重定基、Undo/Redo 多 actor、幂等、权限线性化与持久化、服务端足迹与幻影冲突、WAL 三分类、单权威锁、镜像重同步、资产引用、检查点世代、事务原子性、IPC 安全。

**性能/恢复基线**（docs/evidence/m0/perf-baseline.txt，VM 实测）：
- 提交延迟（fsync/提交）：p50 3.45ms、p95 6.08ms、max 26.7ms
- 恢复：1000 条 WAL 记录 77ms；检查点后 15ms
- 序列化（1000 实体）：serialize 8ms、deserialize 4ms、hash 18ms、186KB

## 验收标准核对（M0）

- ✅ 创建→保存→关闭→重开数据一致（后端测试 + 编辑器 e2e 双路验证）
- ✅ CP-T01…T78 全过
- ✅ 序列化往返/迁移/未知字段保留
- ✅ 接口预留：统一资源 ID（UUID）、场景序列化协议、资产元数据、任务状态（后端审计/状态）、权限检查、快照、Agent Tool Gateway 接口位（命令管线即网关后端，M11 接入）、Provider Adapter 接口位（providers 包）、项目版本（formatVersion+迁移链）
- ✅ 性能/恢复基线建立

## 未完成 / 限制（如实）

- Windows/macOS 存储适配（MoveFileEx/F_FULLFSYNC）仅规格，待真机验证（[WIN]）
- 组提交（group commit）未启用，当前 fsync/提交；吞吐基线已测，优化留 M26
- 镜像同步为轮询（1s）；WebSocket 推送留 M9
- 权威锁为 O_EXCL+心跳实现（行为等价 flock 契约）；原生 flock/LockFileEx 待平台适配时替换
- 编辑器为骨架（无 3D 视口，M9/M30 后接入渲染）

## 依赖与后续

- 下一模块 M30（UI 设计系统）→ M2 → M31 → M33，Phase 1 后 P1 检查点停。
