# FILE_INDEX.md — 重要文件索引

## 根目录（连续性文件集，PART 9）

| 文件 | 用途 |
|---|---|
| AGENTS.md | 开发铁律、工作流、恢复协议（先读） |
| PROJECT_STATE.md | 当前状态总览 |
| TASK_LEDGER.md | M/P 台账与状态 |
| DEVELOPMENT_LOG.md | 时间序开发日志 |
| ARCHITECTURE_DECISIONS.md | ADR 记录 |
| KNOWN_ISSUES.md | 已知问题与限制 |
| NEXT_ACTIONS.md | 精确下一步 |
| TEST_RESULTS.md | 测试证据记录 |
| FILE_INDEX.md | 本文件 |
| RECOVERY_GUIDE.md | 恢复协议 |
| P_CHECKPOINTS.md | 检查点台账与报告格式 |
| TECHNICAL_DEBT.md | 技术债务登记 |
| HANDOFF.md | 交接文件 |

## docs/（主文档集，PART 6）

| 文件 | 用途 |
|---|---|
| MASTER_PLAN_SOURCE.md | 用户计划原文（4431 行，只读归档） |
| MASTER_SPECIFICATION.md | 合并规格与去重口径 |
| MASTER_ROADMAP.md | 阶段路线与里程碑 |
| SYSTEM_ARCHITECTURE.md | 系统架构 |
| ENGINE_ARCHITECTURE.md | 引擎架构 |
| RENDERING_ARCHITECTURE.md | 渲染架构 |
| MODULE_DEPENDENCY_GRAPH.md | 模块依赖与重叠口径 |
| DATA_MODEL.md | 数据模型与规范格式 |
| API_REFERENCE.md | 接口契约骨架 |
| ASSET_PIPELINE.md | 资产管线（M2） |
| ASSET_LIBRARY.md | 资产库（M16） |
| ASSET_LICENSE_POLICY.md | 许可策略 |
| AI_3D_GENERATION.md | AI 生成（M4/M36） |
| EXTERNAL_TOOLS.md | 外部工具（M38） |
| M35_REPORT.md | 本地化/无障碍报告（证据 docs/evidence/m35/） |
| M27_REPORT.md | 插件 SDK 报告（证据 docs/evidence/m27/） |
| PLUGIN_SDK.md | 插件 API 参考/权限指南/迁移说明 |
| ai-authoring/13-plugins.md | 指南：插件章节 |
| ai-authoring/12-localization-accessibility.md | 指南：本地化与无障碍章节 |
| PERMISSIONS.md / SANDBOX.md / HOST_BRIDGE.md | 安全三件套 |
| TESTING.md / ACCEPTANCE_CRITERIA.md / PERFORMANCE_TARGETS.md | 测试/验收/性能 |
| DOCUMENTATION_PLAN.md | 文档计划 |
| FEASIBILITY_MATRIX.md | 可行性分级与风险 |
| TRACEABILITY_MATRIX.md | 需求追溯矩阵 |
| P0_REPORT.md | P0 检查点报告 |
| evidence/p0/ | P0 实测证据（探针代码、截图、环境记录） |

## 代码目录（M0 起逐步填充）

apps/editor、apps/player、packages/engine-core、packages/renderer、packages/physics、packages/runtime、packages/asset-pipeline、packages/editor-ui、packages/agent-tools、packages/providers、services/backend、tools/cli、tests/。

- docs/COMMAND_PIPELINE.md、docs/RUNTIME_BOUNDARY.md（审查修复新增）
- packages/perf-lab（M26 性能实验室）、docs/M26_PERF_LAB.md（设计）、docs/M26_REPORT.md（验收报告）、docs/evidence/m26/（基准报告/复现记录/截图）；tests/e2e-m26-perf.mts、tests/m26-benchmark.mts、tests/m26-worldgen-scale.mts
- F1–F10 批次：docs/FEATURES_F1_F10_REPORT.md、docs/evidence/features/（截图/doctor 输出）、docs/M32_ENTRY_PREP.md；新增代码：tools/cli/src/doctor.ts、packages/asset-library/src/references.ts|duplicates.ts、packages/world-builder/src/presets.ts|variant.ts、packages/scripting/src/search.ts、apps/editor/src/hierarchyFilter.ts|HistoryPanel.tsx|shortcutsCatalog.ts|ShortcutsPanel.tsx、apps/player/src/screenshot.ts；E2E tests/e2e-f1..f9*.mts、单元 tests/unit-hierarchy-filter.mts|unit-shortcuts.mts|unit-screenshot.mts
- M32 QA Lab：docs/M32_REPORT.md、docs/evidence/m32/（探针/压力/规模/故障注入/自测/矩阵/E2E 截图）；代码 packages/engine-core/src/qa-detectors.ts、packages/qa-lab/；测试 packages/engine-core/test/qa-detectors.test.ts|world-extreme.test.ts、packages/runtime/test/boundaries.test.ts、packages/qa-lab/test/qa-lab.test.ts、tests/m32-*.mts、tests/e2e-m32-qa.mts
- M8 构建与导出：docs/M8_REPORT.md、docs/evidence/m8/（e2e-summary/panel-summary/截图）；代码 packages/build-export/（manifest/closure/outdir/cache/states/pipeline/winlock/csr/graph-ts/forgeax/behavior）、tools/winlock/（TD-010 夹具）、apps/editor/src/ExportPanel.tsx；测试 packages/build-export/test/build-export.test.ts、tests/e2e-m8-export.mts、tests/e2e-m8-panel.mts
- M17 多平台：docs/M17_REPORT.md、docs/PLATFORM_MATRIX.md、docs/evidence/m17-web/（summary.json/截图/索引）、docs/evidence/m17-linux/（summary.json/日志）、docs/evidence/m17-judge-fixes/（FID 复检）、docs/evidence/m26/action02-hardening.md + t11-runs.jsonl；测试 tests/m17-web-evidence.mts、tests/m17-linux-evidence.mts、packages/perf-lab/src/assertion-hardening.ts
- M34 联机 + FID-03：docs/M34_REPORT.md、docs/evidence/m34/（fid03-summary/e2e-summary/stress/browser-summary + 4 截图）；代码 packages/multiplayer/（protocol/session/authority/sim/server/transport/tcp-transport/ws-transport/client）、services/core-host/src/multiplayer-host.ts、apps/editor/src/MultiplayerPanel.tsx、apps/player/src/multiplayer.ts；FID-03：packages/engine-core/src/export-disposition.ts、packages/build-export qa-disposition 阶段、apps/editor/src/ExportPanel.tsx 处置区；测试 packages/multiplayer/test/（MP-T01..T41）、packages/engine-core/test/export-disposition.test.ts（FID03-T01..T10）、packages/build-export/test（FID03-B01..B06）、tests/e2e-m34-multiplayer.mts、tests/m34-stress.mts、tests/e2e-m34-browser.mts、tests/e2e-fid03-disposition.mts

## 部署（2026-12-05）

| 文件 | 用途 |
|---|---|
| docs/DEPLOY_UBUNTU.md | Ubuntu 部署指南（安装/启停/更新/安全/排障） |
| deploy/ubuntu/install.sh | 幂等安装脚本（--dry-run 预览） |
| deploy/ubuntu/update.sh | 更新脚本（回滚点） |
| deploy/ubuntu/aether-host.service / aether-backend.service | systemd 单元（启动更新检查） |
| deploy/ubuntu/nginx-aether.conf | nginx 示例（本机默认） |
| deploy/ubuntu/.env.example | 环境模板 |
| tools/cli/src/update-check.ts | 启动更新检查实现 |
| docs/evidence/deploy/ | 部署证据（真实检查/dry-run/单元验证/提示条截图） |

## Windows 部署（2026-12-05）

| 文件 | 用途 |
|---|---|
| docs/DEPLOY_WINDOWS.md | Windows 部署指南（安装/启停/服务/更新/安全/排障/真机验证清单） |
| deploy/windows/install.ps1 | 幂等安装脚本（-DryRun/-InstallDeps/-NoStart） |
| deploy/windows/start.ps1 / stop.ps1 / status.ps1 | 启停与状态（PID 文件、日志、更新检查、监督模式） |
| deploy/windows/install-service.ps1 / uninstall-service.ps1 | 计划任务服务模式（登录自启+监督重启） |
| deploy/windows/update.ps1 | 更新脚本（回滚点） |
| deploy/windows/serve.mjs | 零依赖 Node 静态服务 + /api 代理 |
| deploy/windows/aether-common.ps1 | 共享助手（环境解析/超时命令/更新检查） |
| deploy/windows/.env.example | 环境模板 |
| docs/evidence/deploy-windows/ | 证据（静态检查/serve 实测/update-check 实测） |

- docs/WINDOWS_REMEDIATION_REPORT.md — Windows 真机修复报告（8 项 + redo 缺陷 + PC 清单）
- docs/PLATFORM_MATRIX.md — 平台支持矩阵（SUPPORTED/EXPERIMENTAL/UNSUPPORTED）
- docs/AI_GAME_AUTHORING_GUIDE.md + docs/ai-authoring/ — AI 游戏制作指南与能力清单
- docs/evidence/windows-fix/、docs/evidence/agent-guide/ — 本批证据
