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

---

## 修订记录（2026-12-03 联合审查第一轮反馈）

ChatGPT 第一轮技术审查结论：架构方向可接受，P0 未批准。五项 REQUIRED FIX 已逐项处理：

1. **Command Pipeline Authority** → 新增 `docs/COMMAND_PIPELINE.md`：Engine Core 同一实现三处运行（后端 Core Host 权威实例/编辑器镜像/Player 运行时）；权威状态单写者；baseRevision+writeSet 冲突检查；单调修订号；事务全有或全无；命令日志先落盘后广播（autosave=已持久化修订号）；Undo/Redo 为逆命令经同一队列；含序列图。ADR-010 定版。
2. **Runtime Independence** → 新增 `docs/RUNTIME_BOUNDARY.md`：六系统边界表、11 包真实依赖图（package.json 生成，证据 `docs/evidence/p0/dependency-graph.txt`、`dependency-evidence.txt`、`dependency-diagram.png`）；engine-core 零直接/传递依赖（锁文件 importer 为 `{}`，pnpm why 实证 three 仅 renderer、react 仅 editor/editor-ui）；导出最小依赖与 export-manifest.json 设计（含 excludedDevDependencies 构建断言）。
3. **Host Bridge Security** → `docs/HOST_BRIDGE.md` 全面扩展：用户主导配对（指纹核对、配对不授权）、设备密钥身份与撤销、逐能力权限（默认全关）、文件 allowlist、命令 allowlist（无任意 shell）、UAC 单次授权、会话过期、断开对账（修改任务不自动重跑）、紧急停止、全审计；九项威胁模型表。当前阶段无 PC 配对授权。
4. **Export Priority** → 统一为 **Windows → Web → Linux → macOS → Android/iOS**（ADR-011 取代 ADR-006）；WebGL2 保留为开发验证基线；已对账 SYSTEM_ARCHITECTURE、FEASIBILITY_MATRIX、TRACEABILITY_MATRIX（R-M17）、MODULE_MAPPING（M8/M17）、TEST_AND_ACCEPTANCE_PLAN、P0_DECISIONS（A2 定版）、PROJECT_STATE 全部矛盾表述；优先级不删除后续平台。
5. **Requirement Ownership** → M5 只拥有世界构建（逻辑向 M14 请求）；M14 独占 NL→节点图生成并对 M5/M7 提供服务；M7 为纯编排复合工作流；M35 本地化无 AI 凭据全功能可用、AI 翻译可选。追溯矩阵 R-M5/R-M7/R-M14/R-M35 与 MODULE_MAPPING 已同步。

**ADDITIONAL VERIFICATION 对应**：① 11 包依赖图 ✔（证据文件）② engine-core 无 React/Three 直接/传递依赖 ✔（pnpm why+锁文件）③ Core/Runtime 包边界 ✔（RUNTIME_BOUNDARY §1–2）④ 命令管线序列与事务设计 ✔（COMMAND_PIPELINE §4/§7）⑤ Host Bridge 威胁模型 ✔（HOST_BRIDGE §11）⑥ 导出依赖清单设计 ✔（RUNTIME_BOUNDARY §4）⑦ 平台优先级矛盾对账 ✔ ⑧ ADR 与验收标准更新 ✔（ADR-010/011、M8/M17/R-M17）。

修订后暂停，等待最终审查。

## 修订记录 Round 2（2026-12-03）

FIX 2/4/5 原则接受。FIX 1 与 FIX 3 按要求强化：

1. **持久化原子性**：五步提交（校验预计算→写 WAL→fsync→应用→ack）；未持久化不 ack；持久化失败不应用并进写阻塞恢复态；部分记录以长度+CRC32 分帧截断恢复；快照检查点 (revision, logOffset, stateHash) 与日志轮转顺序定版；耐久默认每提交 fsync、组提交可选（ack 语义不变）。ADR-012。
2. **读/写冲突**：命令模型扩展 readSet/writeSet/preconditions/validationRevision；rebase 三条件（写集不交、读集不被改、前置条件成立）；过期读拒绝或重验；含安全/不安全示例。
3. **安全 Undo/Redo**：逆记录含原值/新值/受影响字段/逆转前置条件/所有者/修订信息；条件不成立拒绝并说明，force 需显式确认；Redo 同样校验；他人命令 Undo 需确认。
4. **幂等与权限竞态**：commandId 去重、transactionId 幂等、服务器 commitSeq 定序、未来 baseRevision 拒绝、执行时权限复验、撤销传播至排队命令。
5. **Manifest 精修**：runtimeDependencies/developmentDependencies 术语区分；新增 licenseManifest、runtimeCompatibility、requiredCapabilities、assetDependencyGraph、integrityAlgorithm、signature（Ed25519）；最终验证解析真实包图而非文件名。
6. **Host Bridge 威胁场景**：T1–T9 具体场景（恶意 Agent、运行中撤销、凭据泄漏、设备冒充、未授权访问、命令注入、操作中断等）+ 进程终止/凭据撤销语义（边界停止、进程树清理、半成品隔离、密钥轮换）。未配对任何真实 PC。
7. **证据与测试**：新增 docs/TEST_SPECS_COMMAND_PIPELINE.md（CP-T01…T30：八崩溃注入点、rebase、多 actor Undo、幂等、撤销竞态、镜像重同步）；COMMAND_PIPELINE/RUNTIME_BOUNDARY/SECURITY_AND_RECOVERY/RISK_ANALYSIS/TRACEABILITY_MATRIX/MODULE_MAPPING/ACCEPTANCE_CRITERIA/ADR 同步更新；CP-T 规格为 M0 验收基线。

修订后暂停，等待最终 P0 审查。

## 修订记录 Round 2.1（2026-12-03）

命令管线硬化十项（FIX-R21-01…10），逐项回应见 docs/P0_REVIEW_ROUND_2_1.md：权限线性化（permissionEpoch 与提交同序）、服务端权威足迹（canonical 推导、欠声明拒绝、谓词负读）、WAL 损坏三分类+哈希链、单权威 OS 锁+fencing、内存应用失败恢复（不可变增量）、ack 语义修正（持久化≠镜像已收）、幂等键完整性（指纹/单飞/终局缓存策略）、检查点与轮转协议（含平台存储适配）、确定性恢复与 force-undo 能力、测试规格扩展至 CP-T01…T64（全部 specified，未实现）。ADR-012 更新、新增 ADR-013。暂停等待人工审查。

## 修订记录 Round 2.2（2026-12-03，最终关闭）

六项关闭：权限持久化（WAL 控制记录+投影重建）、幂等终局持久化（决策记录+摘要保留）、资产/场景事务一致性（发布门+恢复校验+孤儿规则）、检查点世代（不可变世代+清单指针）、完整事务语义（预计算+单记录原子+事务 Undo）、IPC 安全（认证+actor 绑定+重连收敛）。新增 CP-T65…T78（每条七字段，全部 specified）。ADR-014 新增。最终汇总见 docs/P0_FINAL_REPORT.md（含不变量核查、一致性审计、M0 就绪评估）。暂停等待人工审查。
