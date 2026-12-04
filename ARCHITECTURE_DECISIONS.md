# ARCHITECTURE_DECISIONS.md — 架构决策记录（ADR）

## ADR-001 技术栈：pnpm monorepo + TypeScript 引擎 + FastAPI/SQLite 后端

- 决策：前端/引擎 TypeScript（React+Vite+Zustand）；后端 Python FastAPI + SQLite；包管理 pnpm workspaces。
- 依据：规格 0.4 推荐架构；P0 实测 Node 24/pnpm 12 可用、npm 可达、SQLite 3.45.1 在 Python 标准库；不引入 Redis/PostgreSQL/K8s（规格明示，除非论证）。
- 影响：单仓库多包；构建需增量与缓存以适配 1.5 核。

## ADR-002 自研 ECS 与规范场景格式

- 决策：engine-core 自研轻量 ECS（实体 uint32↔UUID 双映射、组件注册表 schema、系统查询迭代）；场景为版本化 JSON 规范格式，未知字段往返保留，迁移链升级。
- 依据：规格 0.1.5（自有场景模型/组件系统）、12.3（规范格式）；现成 ECS 库会绑架数据模型且不利于序列化控制。
- 影响：M0 需先定组件注册表与序列化测试。

## ADR-003 Command 管线统一人机操作

- 决策：所有场景修改都是可序列化 Command（带逆操作）；编辑器、AI Agent、多人同步共用同一管线。
- 依据：Undo/Redo（M9）、AI 审计（PART 3）、快照 Diff（M18）、网络同步（M34）四方共用一套机制，避免四套实现。
- 影响：M0 必须先落地 Command 核心（R-N5）。

## ADR-004 Three.js 仅作渲染后端

- 决策：`IRenderBackend` 抽象 + Three.js WebGL2 首个实现；engine-core 不引用 Three 类型；场景经投影层增量同步。
- 依据：规格 0.1.6；P0 实测 Three 0.187 WebGL2 渲染成功。
- 影响：WebGPU 后端可独立演进；渲染测试以投影正确性+截图证据为准。

## ADR-005 物理：Rapier（WASM）

- 决策：@dimforge/rapier3d-compat，固定步长 60Hz 与渲染解耦。
- 依据：规格 0.4；P0 实测 WASM 初始化+120 步 204ms、小球静止位置正确；用户《云海方块求生》已有 Rapier 实战经验。
- 影响：碰撞体生成与角色控制器在 M31/M6 落地。

## ADR-006 Web 优先导出（已被 ADR-011 取代，2026-12-03 联合审查）

- 决策：首个真实导出目标为 Web 静态包（player 外壳+项目数据）；桌面/移动逐个平台真实构建验证后才宣称支持。
- 依据：规格 12.7（不凭共享代码宣称全平台）；本机只能完整验证 Web 与 Linux。
- 影响：M17 平台矩阵诚实分级；Windows 构建经用户 PC。
- 状态：**SUPERSEDED by ADR-011**（导出优先级改为 Windows 第一；WebGL2 保留为开发验证基线）。

## ADR-007 Provider 全适配器化

- 决策：AI 服务、资产源、外部工具全部经适配器+能力声明接入；核心不绑单一服务；能力状态如实标注（NATIVE/LOCAL/EXTERNAL/REMOTE/EXPERIMENTAL/PLANNED/PARTIAL/UNSUPPORTED）。
- 依据：规格 0.1.14、11.10、11.15。
- 影响：无凭据时相关模块 PARTIALLY VERIFIED，程序化路径兜底。

## ADR-008 本地优先、离线可用

- 决策：编辑器核心（开项目/编辑/运行/保存/导出/本地资产）不依赖外部 AI API；AI 不可用时降级为纯手动引擎并明确标注。
- 依据：规格 11.13。
- 影响：后端与编辑器启动不做云端强依赖检查。

## ADR-009 文档语言

- 决策：开发文档中文、代码标识英文、TO_HUMAN 中英双语。
- 依据：用户沟通语言；规格 M37 双语要求。

## ADR-010 命令管线权威：后端 Core Host 单写者（2026-12-03 联合审查修复 1；Round 2 强化）

- 决策：Engine Core 同一份 TS 实现三处运行——后端 Core Host 进程持**权威场景状态**（唯一可写），编辑器为只读镜像（按修订号应用广播、跳号重同步），Player 运行时状态与编辑体系分离。全部场景变更（人/AI/系统任务）经单一命令队列：baseRevision + writeSet 冲突检查（无交集重定基、有交集拒绝）、单调修订号、事务全有或全无、命令日志先落盘后广播、Undo/Redo 为逆命令经同一队列。细则见 docs/COMMAND_PIPELINE.md。
- 依据：联合审查 REQUIRED FIX 1——杜绝前端/后端双状态静默分叉；localhost 往返延迟可忽略，无需乐观应用。
- 影响：M0 必须实现 Core Host+命令队列+镜像同步；M9/M18/M34 共用此管线；前端无写文件路径。
- Round 2 强化（2026-12-03）：冲突模型扩展 readSet+preconditions+validationRevision（rebase 三条件，过期读拒绝/重验）；安全 Undo（逆记录含原值/新值/前置条件/所有者，条件不成立拒绝、force 需显式确认）；幂等（commandId 去重、事务幂等、服务器提交序、未来 baseRevision 拒绝）；权限执行时复验与撤销传播。提交原子性另见 ADR-012。测试基线 CP-T01…T78（Round 2.1/2.2 扩展）。

## ADR-011 导出优先级 Windows 第一（2026-12-03 联合审查修复 4，取代 ADR-006）

- 决策：导出目标优先级 **Windows → Web → Linux → macOS → Android/iOS**。WebGL2 保留为开发期与渲染验证基线（编辑器与 Web 导出全程可验）；Windows 包为 Player Shell 桌面包装（Tauri 优先评估），构建与真机验证经用户 PC；平台优先级不删除后续平台支持；每平台真实构建+运行验证后才宣称支持。
- 依据：联合审查推荐序（用户可推翻）；用户主力平台为 Windows PC；规格 12.7。
- 影响：M8 验收以 Windows 干净环境启动为第一优先、Web 本机验证为基线；M17 平台矩阵按此序推进；export-manifest 记录 platform 与排除清单（docs/RUNTIME_BOUNDARY.md）。

## ADR-012 命令提交原子性与耐久策略（2026-12-03 联合审查 Round 2；Round 2.1 更新）

- 决策：提交五步——校验预计算（不可变增量）→ 写 WAL 记录 → fsync → 原子切换状态版本 → ack+广播。ack 语义=「已作为权威修订 R 持久化提交、崩溃后可恢复」，不表示镜像已收到。WAL 记录含 logSeq、prevHash/recordHash 哈希链、CRC32、authorityEpoch、permissionEpoch。损坏三分类：INCOMPLETE_TAIL（尾帧字节不足，安全截断）/ CORRUPTED_RECORD（完整帧校验失败，写阻塞）/ CHAIN_OR_SEQUENCE_BREAK（缺号/重排/链断，写阻塞）；永不自动丢弃已 ack 记录。快照检查点协议：临时写→flush→读回校验→原子发布→元数据落盘→才退役旧 WAL 段，两代保留；平台存储适配（Linux dir fsync / macOS F_FULLFSYNC / Windows FlushFileBuffers+MoveFileEx）分别记录保证。内存应用失败：不 ack、停写、AUTHORITY_RECOVERY_REQUIRED、丢弃内存重构并校验。耐久默认每提交 fsync；组提交（≤10ms）为可选性能模式，ack 语义不变。
- 依据：联合审查 Round 2/2.1——关闭崩溃窗口且不误截断已损坏的完整记录；WAL+哈希链为成熟做法。
- 影响：M0 验收含 CP-T01…T78；Core Host 持久化层按此实现；性能模式开关入项目配置。Round 2.2：快照改为不可变世代+清单指针（见 ADR-014）。

## ADR-013 权威所有权、权限线性化与进程锁（2026-12-03 联合审查 Round 2.1）

- 决策：① **单权威进程锁**：Core Host 以 OS 排他锁（flock/LockFileEx）持有场景权威；锁文件记 hostInstanceId+fencing epoch+PID+启动时间+boot id；PID 仅诊断不作判据；锁丢失立即停写；Backend 重启重连既有 Core Host 而非另起权威；锁语义不可靠的文件系统上拒绝权威模式并明示。② **权限线性化**：命令与权限变更进入同一排序；permissionEpoch 单调递增并写入每条 WAL 记录；撤销排在提交前则拒绝（PERMISSION_REVOKED），提交排在撤销前则保留（不回滚历史）；队列取消走同一排序。③ **服务端权威足迹**：canonical read/write footprint 由 Core Host 按命令类型+params+状态推导（含存在性/层级/集合/地形/空间/谓词负读）；客户端声明仅作提示，欠声明拒绝、决策永不用声明值。④ **幂等键完整性**：commandId 持久化指纹/actor/payload/终局结果；同 ID 异指纹拒绝 IDEMPOTENCY_KEY_REUSE；并发单飞；终局结果（含拒绝）缓存，新尝试用新 ID。⑤ **force-undo** 为独立高风险能力 scene.force-undo，默认不授予 Agent。
- 依据：联合审查 Round 2.1 FIX-R21-01/02/04/07/09——双重检查不消除竞态、客户端足迹不可信、单进程队列不防双进程。
- 影响：M0 实现排序器+epoch、足迹注册表、锁与 fencing、幂等存储；M11 网关与 M29 沙箱的权限撤销复用同一线性化机制；验收 CP-T31…T64。

## ADR-014 权限持久化、资产引用一致性与 IPC 安全（2026-12-03 联合审查 Round 2.2）

- 决策：① **权限持久化**：权限变更为 WAL 控制记录（同 logSeq/哈希链），撤销确认在 fsync 后；WAL 为权限唯一权威源，SQLite 权限表为可重建投影。② **幂等终局持久化**：拒绝为 WAL 决策记录（不递增修订号），重启后确定性重建；事务指纹校验；WAL 段退役后压缩为项目期保留的摘要。③ **资产引用一致性**：资产暂存→验证→持久发布后才可被场景引用；命令记录存 assetId+contentHash；恢复校验被引用资产，缺失则写阻塞不冒充；孤儿清理永不删除被引用资产。④ **检查点世代**：不可变快照世代+清单指针（snapshotId/revision/WAL 段/偏移/logSeq/stateHash/哈希链锚点），保留≥2 代，清单发布后才退役旧段。⑤ **事务**：临时不可变视图预计算全事务、单记录单修订原子提交、事务 Undo 为逆事务。⑥ **IPC 安全**：OS 保护本地 IPC（Unix socket 0600/Windows 命名管道 ACL）、双向认证、actor 绑定已认证 Backend 身份（不信任 payload）、握手校验 project/scene/host/epoch/协议版本、超时以 commandId 查询收敛、IPC 失败永不产生第二权威。
- 依据：联合审查 Round 2.2 六项最终关闭要求。
- 影响：M0 实现 WAL 控制记录与决策记录、资产发布门、检查点清单、IPC 握手；验收 CP-T65…T78。

## 待决（P0 后按阶段决定）

- 地形 LOD 方案（clipmap vs 分块 LOD）：M1 实测后定。
- E2E 框架（Playwright 或等价）：M0/M9 阶段评估。
- 桌面打包方案（Tauri vs Electron）：M17 阶段评估（Tauri 需 Rust 工具链，本机未装）。
- 容器沙箱（L3）可用性：M29 阶段实测。
