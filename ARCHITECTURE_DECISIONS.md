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
- Round 2 强化（2026-12-03）：冲突模型扩展 readSet+preconditions+validationRevision（rebase 三条件，过期读拒绝/重验）；安全 Undo（逆记录含原值/新值/前置条件/所有者，条件不成立拒绝、force 需显式确认）；幂等（commandId 去重、事务幂等、服务器提交序、未来 baseRevision 拒绝）；权限执行时复验与撤销传播。提交原子性另见 ADR-012。测试基线 CP-T01…T30。

## ADR-011 导出优先级 Windows 第一（2026-12-03 联合审查修复 4，取代 ADR-006）

- 决策：导出目标优先级 **Windows → Web → Linux → macOS → Android/iOS**。WebGL2 保留为开发期与渲染验证基线（编辑器与 Web 导出全程可验）；Windows 包为 Player Shell 桌面包装（Tauri 优先评估），构建与真机验证经用户 PC；平台优先级不删除后续平台支持；每平台真实构建+运行验证后才宣称支持。
- 依据：联合审查推荐序（用户可推翻）；用户主力平台为 Windows PC；规格 12.7。
- 影响：M8 验收以 Windows 干净环境启动为第一优先、Web 本机验证为基线；M17 平台矩阵按此序推进；export-manifest 记录 platform 与排除清单（docs/RUNTIME_BOUNDARY.md）。

## ADR-012 命令提交原子性与耐久策略（2026-12-03 联合审查 Round 2）

- 决策：提交五步——校验预计算 → 写 WAL 记录（长度前缀+CRC32）→ fsync → 应用内存状态 → ack+广播。ack 语义=已持久化且崩溃后必然存在。持久化失败：不应用、返回 PERSISTENCE_FAULT、场景进写阻塞恢复态（只读服务+自动恢复验证，失败等人工恢复），绝不带病写入。部分记录恢复：扫描至首个坏帧截断（其 ack 从未发出，重试由 commandId 去重收敛）。快照检查点：临时写→fsync→原子 rename→目录 fsync→才许轮转日志；快照头 (revision, logOffset, stateHash)。耐久默认每提交 fsync；组提交（≤10ms）为用户显式开启的可选模式，ack 语义不变。
- 依据：联合审查 Round 2 要求关闭「内存已改、日志未落」崩溃窗口；WAL+fsync 为成熟做法，本地盘成本可接受（M0 实测记录）。
- 影响：M0 验收含八个崩溃注入点（CP-T01…T08）；Core Host 持久化层按此实现；性能模式开关入项目配置。

## 待决（P0 后按阶段决定）

- 地形 LOD 方案（clipmap vs 分块 LOD）：M1 实测后定。
- E2E 框架（Playwright 或等价）：M0/M9 阶段评估。
- 桌面打包方案（Tauri vs Electron）：M17 阶段评估（Tauri 需 Rust 工具链，本机未装）。
- 容器沙箱（L3）可用性：M29 阶段实测。
