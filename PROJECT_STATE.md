# PROJECT_STATE.md — 当前项目状态

更新：2026-12-03（P0 已批准，M0 实施中）

## 当前位置

- 阶段：**Phase 1 — M30 UI 设计系统**（M0 已完成：CP-T01…T78 全过，验收报告 docs/M0_ACCEPTANCE_REPORT.md）
- 审查材料：docs/P0_FULL_REPORT.md（10 项要求全覆盖）+ 脚手架配置与实测证据
- 当前 M 模块：M33（M30、M2、M31 已完成；Phase 1：M30→M2→M31→M33，P1 检查点停）
- 下一个检查点：P1（Phase 1：M30→M2→M31→M33 完成后）

## 已完成（有证据）

- 计划原文归档：docs/MASTER_PLAN_SOURCE.md（4431 行，M0–M38/P0–P8/PART 9–12 全量阅读完成）
- 环境实测：Node/pnpm/Python/git/ffmpeg/SQLite 版本、npm/PyPI 可达、磁盘 126G 空闲；Three.js WebGL2 渲染与 Rapier WASM 物理探针通过（docs/evidence/p0/）
- 主文档集（PART 6）：MASTER_SPECIFICATION、MASTER_ROADMAP、SYSTEM_ARCHITECTURE、MODULE_DEPENDENCY_GRAPH、DATA_MODEL、API_REFERENCE、ENGINE_ARCHITECTURE、RENDERING_ARCHITECTURE、ASSET_PIPELINE、ASSET_LIBRARY、ASSET_LICENSE_POLICY、AI_3D_GENERATION、EXTERNAL_TOOLS、PERMISSIONS、SANDBOX、HOST_BRIDGE、TESTING、ACCEPTANCE_CRITERIA、PERFORMANCE_TARGETS、DOCUMENTATION_PLAN、FEASIBILITY_MATRIX、TRACEABILITY_MATRIX
- 连续性基础设施（PART 9）：AGENTS.md + 本文件集
- Git 仓库初始化（~/workspace/project-aether）
- 联合审查补充：monorepo 脚手架（11 包+后端 venv）实测通过（pnpm install 56s、typecheck 通过、vite/esbuild 可用）；完整架构图、M0–M38 实施映射、83 条追溯矩阵（补验收标准与验证方式）、8 项新任务展开、六面风险深挖、安全恢复整合、资源预算量化、测试验收计划、P0 决策清单（A 类 8 项待用户拍板）

## 未完成

- P0 报告待用户审查批准
- 全部 M0–M38 实现（NOT STARTED，见 TASK_LEDGER.md）
- Blender 本机安装未验证；FastAPI 未安装（M0 时 venv 安装）
- Provider 凭据、用户 PC 配对、Sketchfab 认证等外部条件未到索取阶段

## 关键决策（详见 ARCHITECTURE_DECISIONS.md）

ADR-001 pnpm monorepo + TS 引擎 + FastAPI/SQLite 后端；ADR-002 自研 ECS 与规范场景格式；ADR-003 Command 管线统一人机操作；ADR-004 Three.js 仅渲染后端；ADR-005 Rapier 物理；ADR-006 Web 优先导出（已被 ADR-011 取代：Windows→Web→Linux→macOS→移动）；ADR-010 命令管线权威（后端 Core Host 单写者）；ADR-011 导出优先级；ADR-007 Provider 全适配器化；ADR-008 本地优先离线可用。

## 环境事实

Ubuntu 24.04.5 x86_64；CPU 配额约 1.5 核；内存约 6GB；持久盘 150G；无 GPU；WebGL2=SwiftShader（Chrome 需 --enable-unsafe-swiftshader --use-angle=swiftshader）；WebGPU 不可用。单 Agent 串行；所有等待带超时。
