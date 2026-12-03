# DOCUMENTATION_PLAN.md — 文档计划（P0 定版）

## 1. 文档集

| 文档 | 位置 | 维护时机 |
|---|---|---|
| MASTER_PLAN_SOURCE.md（用户计划原文） | docs/ | 只读归档，不改 |
| MASTER_SPECIFICATION.md（合并规格） | docs/ | P0 建；需求变更时更新并记历史 |
| MASTER_ROADMAP.md / MODULE_DEPENDENCY_GRAPH.md | docs/ | 阶段变化时 |
| SYSTEM_ARCHITECTURE.md / ENGINE_ARCHITECTURE.md / RENDERING_ARCHITECTURE.md | docs/ | 架构决策时（配 ADR） |
| DATA_MODEL.md / API_REFERENCE.md | docs/ | 格式/API 变更时同步（11.28） |
| ASSET_PIPELINE.md / ASSET_LIBRARY.md / ASSET_LICENSE_POLICY.md | docs/ | M2/M16 落地时细化 |
| AI_3D_GENERATION.md / EXTERNAL_TOOLS.md | docs/ | Provider/工具实测后回填真实能力 |
| PERMISSIONS.md / SANDBOX.md / HOST_BRIDGE.md | docs/ | 安全相关变更时 |
| TESTING.md / ACCEPTANCE_CRITERIA.md / PERFORMANCE_TARGETS.md | docs/ | 基线与标准变化时 |
| TRACEABILITY_MATRIX.md | docs/ | 每 M 完成时更新状态 |
| 连续性文件集（AGENTS/PROJECT_STATE/…） | 根目录 | 每 M 后更新（PART 9） |
| TO_AI / TO_HUMAN（M37） | docs/to-ai、docs/to-human | 随实现持续写，P8 验收 |

## 2. 同步规则

- 公共 API、项目格式、插件接口、重要工作流变更时：识别受影响文档→更新 API 参考→更新示例→更新教程→更新兼容说明→验证示例可运行。
- 文档区分：稳定 / 实验 / 规划中。不许文档描述不存在的功能。
- TO_AI 含：AGENTS、SYSTEM_ARCHITECTURE、API_REFERENCE、MCP_TOOLS、HOST_BRIDGE、PERMISSIONS、SANDBOX、ENGINE_API、ASSET_PIPELINE、AI_3D_GENERATION、ASSET_LICENSES、EXTERNAL_TOOLS、TESTING、TROUBLESHOOTING、CONTRIBUTING、CHANGELOG。
- TO_HUMAN 简体中文 + English 双语：产品介绍、安装、快速入门、编辑器、场景编辑、AI 使用、AI 3D 生成、资产库、开源资产搜索、商用/非商用许可、世界构建、游戏制作、Blender/Blockbench 集成、沙箱、权限、WSL、远程主机、导出、故障排除、FAQ。
- 双教程：《从零制作第一款游戏》《从一句话到完整游戏》——每步操作、真实 UI 截图、实际结果、关键配置、常见错误与解法、最终成果。截图必须来自真实软件。

## 3. 语言

开发文档以中文为主（与用户沟通语言一致），API/代码标识英文；TO_HUMAN 双语。术语表在 M37 阶段建立并全程一致。
