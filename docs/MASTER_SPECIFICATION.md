# MASTER_SPECIFICATION.md — 合并规格（P0）

本文档是 M0–M38、P0–P8、PART 9–12 的合并规格索引：原文见 `MASTER_PLAN_SOURCE.md`；本文档负责去重、归口与指向实现文档。需求原文不改写；变更走版本记录。

## 1. 产品定义

Project Aether 2.0：AI 原生 3D 游戏开发平台 = AI-Native Game Engine + 3D Creation Studio + Game Development Automation Platform。核心目标：用户经自然语言、可视化编辑器、脚本与外部专业工具，完成创意→3D 模型→地形→场景→逻辑→调试→测试→发布的完整流程。运行形态：localhost 网页（本地服务+浏览器）。

核心原则（0.1）：引擎优先；模块 ID M0–M38 稳定；自有场景模型/组件系统/资源管理/运行时/构建管线；Three.js 仅渲染后端；功能真实实现并验证；不用假 UI/假按钮/模拟成功；不因环境低配删产品目标；模块化；资产可追踪可恢复；AI 操作守权限与沙箱；第三方资产留来源与许可；外部能力实测不虚构；文档与代码同步。

Clean Rebuild：旧工程 M:\PROJECT_AETHER 不迁移代码、不复制模块、不以旧报告为验收证据；新工程独立仓库/数据库/资产/文档。

## 2. 规格结构与归口

| 原文部分 | 内容 | 归口文档 |
|---|---|---|
| PART 0 主指令 | 原则/环境/技术架构 | AGENTS.md、SYSTEM_ARCHITECTURE.md |
| PART 1 路线 | 阶段顺序与依赖规则 | MASTER_ROADMAP.md、MODULE_DEPENDENCY_GRAPH.md |
| PART 2 M0–M38 | 模块规格 | TRACEABILITY_MATRIX.md（逐条映射）、各专题文档 |
| PART 3 安全 | 权限/完全访问/快照/Agent 控制 | PERMISSIONS.md、SANDBOX.md |
| PART 4 里程碑 | A–H 验收 | ACCEPTANCE_CRITERIA.md |
| PART 5 工作流 | 每模块 13 步与报告格式 | AGENTS.md、TASK_LEDGER.md |
| PART 6 主文档 | 20 份文档清单 | docs/ 全集（本目录） |
| PART 7 立即指令 | 先审查后开发 | P0_REPORT.md |
| PART 8 M/P 系统 | 连续开发+P 检查点 | P_CHECKPOINTS.md |
| PART 9 连续性 | 持久记忆/恢复/交接 | 根目录连续性文件集、RECOVERY_GUIDE.md |
| PART 10 工程质量 | 防假完成/垂直切片/回归/债务 | TESTING.md、TECHNICAL_DEBT.md、AGENTS.md |
| PART 11（两版） | AI 原生智能/自主开发/产品生命周期 | 以第二版（Unified）为正典；映射到 M11/M13/M19/M24/M25/M26/M27/M32 与 API_REFERENCE.md |
| PART 12A | 发布工程/兼容/演进 | MASTER_ROADMAP.md（发布分期）、ACCEPTANCE_CRITERIA.md |
| PART 12B | 真实游戏验证/运行时独立 | TESTING.md §4、ENGINE_ARCHITECTURE.md |
| FINAL DIRECTIVES | 愿景守护/P0 先行/不假完成 | AGENTS.md 铁律 |

## 3. 去重结论

见 MODULE_DEPENDENCY_GRAPH.md「已识别的重复/重叠」。核心口径：PART 11 第二版为正典；PART 12 两版并存（12A/12B）；M7 为复合工作流；M31 框架/M6 玩法分工；M2 管线/M33 创作分工；M24 与 PART 9 同一知识存储的两种形态；M11+M25+任务系统一套网关；M32 检测/M13 体验分工；M18 机制/M28 策略分工；M22 抽象/M12 传输/M10 WSL 分工。去重不删功能，只定归口。

## 4. 需求分级（11.30）

FOUNDATION（M0 接口与数据模型）→ CORE（引擎/运行时/管线/编辑器）→ ADVANCED（AI 生态/多人/自动化）→ OPTIONAL（便利功能）；叠加 HARDWARE-DEPENDENT（GPU 真机项）、CLOUD-DEPENDENT（Provider 项）、EXPERIMENTAL（WebGPU 光追等）。逐项分级见 FEASIBILITY_MATRIX.md。

## 5. 变更规则

用户确认的需求变更：保留原文、记录批准变更、更新追溯矩阵。不许把规格改写成「已实现的样子」。规格与实现冲突时按 9.9 优先级处理：用户指令 > 实测实现 > 已批准架构/P 记录 > 状态文件 > 日志/交接 > 对话历史 > Agent 假设。
