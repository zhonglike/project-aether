# P0_FULL_REPORT.md — P0 Architecture & Feasibility Report（联合审查提交版）

提交日期：2026-12-03　审查方：用户 + ChatGPT 联合审查　状态：待批准（批准前不启动 M0–M38 实现）

本报告按联合审查的 10 项要求组织。每项给出结论与可检查的文档/代码/证据位置。仓库：`~/workspace/project-aether`（git，Clean Rebuild）。

---

## 1. 完整架构图

![架构图](evidence/p0/architecture-diagram.png)

图源：`docs/evidence/p0/architecture-diagram.html`（可编辑重渲染）。关系要点：

- **前端（Editor）**经 Command 管线操作 **Engine Core**（ECS/场景/序列化），经 REST/WS 调 **Backend**；**Player** 独立加载导出包运行 **Runtime**，不依赖编辑器。
- **Engine Core** 向 **Rendering Backend** 做场景投影（增量同步），向 **Physics** 提供组件；Runtime 在 Core 之上组装玩法系统。
- **Asset Pipeline** 产物以 assetId 引用进入场景；Backend 驱动导入任务；**Database**（SQLite+项目文件）存元数据与规范格式。
- **AI Gateway**（Agent Gateway+Provider Gateway）是 AI 的唯一入口：工具调用先过 **Permission System**，再落到 Backend 任务或 Core 命令——与人类同一条命令管线。
- **Host Bridge** 连接本机/WSL/SSH/用户 PC；外部工具与 Provider 在边界外，经适配器与权限接入。

Mermaid 源码（文本可查版）：

```mermaid
flowchart LR
  Agent[AI Agent / User] -->|tool calls| GW[AI Gateway]
  GW --> PERM[Permission System]
  GW -->|task & project ops| BE[Backend FastAPI]
  GW -->|scene commands| CORE[Engine Core ECS/Scene/Command]
  Editor[Editor Frontend] -->|commands| CORE
  Editor -->|REST/WS| BE
  CORE -->|scene projection| RB[Rendering Backend]
  CORE -->|components| PHY[Physics Rapier]
  RT[Game Runtime] -->|systems| CORE
  Player[Player shell] -->|loads build| RT
  BE --> DB[(SQLite + Project Files)]
  BE -->|import jobs| AP[Asset Pipeline]
  AP -->|asset refs| CORE
  BE --> HB[Host Bridge]
  HB --> EXT[External Tools & Providers]
  SRC[Asset Sources] -->|search/download| AP
  EXT -->|generation| GW
  RT --> BUILD[Build & Export]
```

架构决策依据：`ARCHITECTURE_DECISIONS.md`（ADR-001…009）；分层细节：`docs/SYSTEM_ARCHITECTURE.md`、`docs/ENGINE_ARCHITECTURE.md`、`docs/RENDERING_ARCHITECTURE.md`、`docs/DATA_MODEL.md`。

## 2. M0–M38 实施映射

全文：`docs/MODULE_MAPPING.md`（每模块：依赖、实施顺序、交付物、验收条件，按 Phase 0–8 与 P1–P8 门组织）。依赖图与去重口径：`docs/MODULE_DEPENDENCY_GRAPH.md`。关键路径：M0 → M31 → M6 → M32/M8（能做出可玩游戏并导出）；M16/M4/M36（AI 资产生态）；M11/M29（自动化平台）。

## 3. 83 条需求追溯矩阵

全文：`docs/TRACEABILITY_MATRIX.md`——39 条模块主需求（R-M0…R-M38）+ 36 条横切需求（R-X1…R-X36）+ 8 项新增任务（R-N1…R-N8），每条含归属模块、状态、验收标准、验证方式（含 [VM]/[CLOUD]/[GPU]/[WIN]/[EXT] 分级）。P0 时点：6 条 IN PROGRESS（建档/定规类），77 条 NOT STARTED，0 条 VERIFIED（实现未开始，不假报）。

## 4. 新增 8 项必要任务

逐项（原因/归属/架构影响）见追溯矩阵第三节。摘要：R-N1 CI 基础设施（M0）、R-N2 编辑器双语（M30+M35）、R-N3 遥测开关（M0）、R-N4 崩溃报告（M26/M28）、R-N5 Undo 命令管线核心（M0，**正向影响架构**，已定 ADR-003）、R-N6 参考游戏排期（P2 起）、R-N7 依赖许可清单（M0）、R-N8 原创图标集（M30）。除 R-N5 外均不改变现有架构，均为既有模块的交付子项或接口预留。

## 5. 技术可行性分析

全文：`docs/FEASIBILITY_MATRIX.md`。五分级结论：

- **VM 可实现并验证**：M0/M30/M2 主体/M31 WebGL2 子集/M33/M1/M3/M6/M9/M14/M15/M13 几何侧/M16 公开源/M26/M32/M8 Web/M27/M18/M28/M22 本地/M23/M29 L1/M11/M19/M24/M25/M34 本地/M35/M37。
- **需云端 Provider**：M4/M36 真 AI 生成、M5 规划、M14 自然语言、M13 视觉模型、M35 AI 翻译（无凭据时 PARTIALLY VERIFIED）。
- **需 Windows 真机**：M10/M21/UAC/Windows 构建/专业工具验证（经 Host Bridge 配对用户 PC）。
- **需 GPU 原生环境**：WebGPU 后端、光追、时域超分、GPU 性能指标；DLSS 在 Web 不可用（专有原生），架构预留原生槽位。
- **暂时无法验证**：macOS/iOS 构建（需 Apple 硬件）、Sketchfab 下载（需认证）、Muse 插件本地访问（待实测）。

实测支撑（TEST_RESULTS.md #1–12）：Three.js WebGL2 渲染成功、Rapier 物理正确、pnpm 全 workspace 安装 56s、后端 venv 安装 26s、typecheck 通过、vite/esbuild 可运行。

## 6. 关键架构风险

全文：`docs/RISK_ANALYSIS.md`。六个指定面均已深挖并给出对策与残余风险：① Three.js 边界（core 零 Three 依赖+投影重建测试）；② 渲染后端扩展（引擎语义接口+能力分级+双着色器编译成本登记）；③ Undo 命令管线（可序列化命令+事务+合并窗口+会话内历史）；④ 项目文件格式（规范化 JSON+原子写+未知字段保留）；⑤ 数据迁移（小步迁移链+八步流程+失败回滚）；⑥ Host Bridge（aether:// 标识+设备授权+超时心跳+原子传输）。另登记 6 项次级风险。

## 7. 安全与恢复机制

全文：`docs/SECURITY_AND_RECOVERY.md`（整合 PERMISSIONS/SANDBOX/HOST_BRIDGE）。要点：四级权限真实拦截+超时拒绝+审计；沙箱三模式+L1 起步+Diff→审批→Apply；快照/备份/删除保护；原子写+任务状态机+草稿恢复+崩溃诊断；密钥只存后端安全存储、永不进前端/日志/Git/打包；路径防穿越+导入校验+受限子进程；append-only 审计。

## 8. 资源预算

全文：`docs/RESOURCE_BUDGET.md`（实测版）。关键数字：node_modules 138M、venv 49M、安装 56s/26s、物理单步约 1.7ms；CPU 纪律「同时至多一个重任务」；内存分进程预算合计 ≤6G；持久盘分区预算（资产 ≤60G、快照备份 ≤30G、余量 ≥25G）；临时盘只放可丢弃物、单任务 ≤2G；超限排队/降级并明示，不静默 OOM。

## 9. 测试与验收计划

全文：`docs/TEST_AND_ACCEPTANCE_PLAN.md` + `docs/TESTING.md`。本机可完整验证 20 类能力（ECS/序列化/渲染/物理/管线/运行时/编辑器/构建/恢复/沙箱/网关/多人本地/插件等）；云端类 6 项待凭据；Windows 类 7 项待 PC；EXT 类 4 项。每 M 全绿才 VERIFIED，每 P 全量回归+里程碑验收；P5 执行 12.13 真实游戏门，P8 执行 11.29 最终门。

## 10. P0 决策清单

全文：`docs/P0_DECISIONS.md`。A 类 8 项需用户拍板（DLSS 路线、导出顺序、AI Provider 凭据、规划 LLM、PC 配对、Blender 路径、资产源顺序、发布分期），每项给选项与推荐；B 类 6 项推荐方案可否决；C 类技术细节已定并记录依据（ADR-001…009）。

---

## 附：可检查的真实产物清单

**代码结构与配置**（P0 脚手架，M0 在此上实现）：
- `package.json`、`pnpm-workspace.yaml`（含 allowBuilds: esbuild）、`tsconfig.base.json`（严格模式）
- 11 个 workspace 包各自 `package.json`+`tsconfig.json`+`src/index.ts`（依赖关系即架构边界：engine-core 无 three/react 依赖）
- `services/backend/pyproject.toml` + `.venv`（fastapi 0.165.0 实测可装）
- `pnpm-lock.yaml`（依赖锁定）

**主文档**（docs/）：MASTER_PLAN_SOURCE（原文）、MASTER_SPECIFICATION、MASTER_ROADMAP、SYSTEM_ARCHITECTURE、ENGINE_ARCHITECTURE、RENDERING_ARCHITECTURE、MODULE_DEPENDENCY_GRAPH、MODULE_MAPPING、DATA_MODEL、API_REFERENCE、ASSET_PIPELINE、ASSET_LIBRARY、ASSET_LICENSE_POLICY、AI_3D_GENERATION、EXTERNAL_TOOLS、PERMISSIONS、SANDBOX、HOST_BRIDGE、SECURITY_AND_RECOVERY、TESTING、TEST_AND_ACCEPTANCE_PLAN、ACCEPTANCE_CRITERIA、PERFORMANCE_TARGETS、RESOURCE_BUDGET、DOCUMENTATION_PLAN、FEASIBILITY_MATRIX、TRACEABILITY_MATRIX、RISK_ANALYSIS、P0_DECISIONS、P0_REPORT、P0_FULL_REPORT。

**连续性文件**（根目录）：AGENTS、PROJECT_STATE、TASK_LEDGER、DEVELOPMENT_LOG、ARCHITECTURE_DECISIONS、KNOWN_ISSUES、NEXT_ACTIONS、TEST_RESULTS、FILE_INDEX、RECOVERY_GUIDE、P_CHECKPOINTS、TECHNICAL_DEBT、HANDOFF。

**验证证据**（docs/evidence/p0/）：env-probe.txt、probe-rapier.mjs、probe.html、three-webgl2-render.png、architecture-diagram.html/.png；测试记录 TEST_RESULTS.md #1–12。

**提交后暂停**：等待联合审查结论。批准后按 NEXT_ACTIONS.md 进入 M0；有修改意见则先修订文档与 ADR 再复审。
