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

## ADR-006 Web 优先导出

- 决策：首个真实导出目标为 Web 静态包（player 外壳+项目数据）；桌面/移动逐个平台真实构建验证后才宣称支持。
- 依据：规格 12.7（不凭共享代码宣称全平台）；本机只能完整验证 Web 与 Linux。
- 影响：M17 平台矩阵诚实分级；Windows 构建经用户 PC。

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

## 待决（P0 后按阶段决定）

- 地形 LOD 方案（clipmap vs 分块 LOD）：M1 实测后定。
- E2E 框架（Playwright 或等价）：M0/M9 阶段评估。
- 桌面打包方案（Tauri vs Electron）：M17 阶段评估（Tauri 需 Rust 工具链，本机未装）。
- 容器沙箱（L3）可用性：M29 阶段实测。
