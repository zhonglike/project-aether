# M17 Multi-Platform — 多平台报告（P5 检查点送审稿）

- 日期：2026-12-05
- 治理：审查 #22（docs/reviews/M8_REVIEW_BRIDGE_022.md）批准 M17 启动；Windows 真机整改为首要任务（已完成代码侧，见 docs/WINDOWS_REMEDIATION_REPORT.md）；平台状态 SUPPORTED / EXPERIMENTAL / UNSUPPORTED，编译成功 ≠ SUPPORTED；每平台十领域验收（安装启动/IPC/文件系统/持久化/生命周期/编辑器/运行时/资产/构建/安全）。
- 状态口径：本报告为送审稿，**不宣称 Phase 5 完成**；M17 完成后停 P 检查点等桥接裁决。
- 本轮范围：Windows 整改（前置已完成）+ M26-ACTION-02 断言硬化 + Web/Linux 平台证据。Windows 真机证据待所有者 PC。

## 1. 平台状态总览

| 平台 | 状态 | 依据 |
|---|---|---|
| Linux (Ubuntu 24.04 x86_64) | <!-- LINUX-STATUS --> | docs/evidence/m17-linux/ |
| Web (browser) | <!-- WEB-STATUS --> | docs/evidence/m17-web/ |
| Windows 10/11 x64 | EXPERIMENTAL | 整改代码完成（Linux 侧回归绿）；真机验收清单待所有者 PC（WINDOWS_REMEDIATION_REPORT §10）；TD-010 NOT VERIFIED |
| macOS | UNSUPPORTED | 未验证；POSIX 路径为主，锁/IPC 需单独验证 |
| Android / iOS | UNSUPPORTED | 未实现（导出目标预留） |

## 2. M26-ACTION-02 — 性能断言硬化

- 分类：T11-A1..A4 功能不变量（污染下强制），T11-A5 性能预算（仅 VALID 裁决）。A5 非正确性断言的核查结论与理由见 docs/evidence/m26/action02-hardening.md §1。
- 硬化：固定热身 2 + 交错测量 9/路径、P50 对 P50 裁决、ACTION-01 分类门、污染运行记录保留且不入基线、INVALID 即测试失败。目标未降低、容差未放宽、无重试无剔除。
- 证据：<!-- ACTION02-EVIDENCE -->
- 状态：EVIDENCE SUBMITTED，关闭待桥接确认。

## 3. Web 平台证据（十领域）

<!-- WEB-TABLE -->

边界：全部渲染为 SOFTWARE-RENDERING（SwiftShader），GPU 性能 NOT VERIFIED；多浏览器（Firefox/Safari）未验。

## 4. Linux 平台证据（十领域）

<!-- LINUX-TABLE -->

## 5. Windows（EXPERIMENTAL，未升格）

代码侧整改完成：FastAPI 钉版、fsync r+、TCP+令牌 IPC、close_scene 进程树治理、TD-010 只持锁助手、pytest 跨平台、THREE.Clock 替换（详见 WINDOWS_REMEDIATION_REPORT）。升 SUPPORTED 的剩余门：所有者 PC 真机清单（安装/场景全链路/锁助手 W1–W6/pytest 真跑/构建导出），TD-010 关闭需 winlock-results.json 真机证据。

## 6. 回归

<!-- REGRESSION -->

## 7. 剩余项与 P5 就绪度

- 所有者 PC：Windows 真机清单（§5）；真实 GPU 性能证据。
- 桥接裁决点：M17 平台状态认定、M26-ACTION-02 关闭、Phase 5（P5）检查点。
- 未验证边界保持：TD-010、GPU、造化宿主、API Provider（PARTIALLY VERIFIED）、TD-007 流式、TD-019 flock-cli。

## 8. 证据索引

- docs/evidence/m26/action02-hardening.md + t11-runs.jsonl
- docs/evidence/m17-web/
- docs/evidence/m17-linux/
- docs/PLATFORM_MATRIX.md（逐领域证据链接）
- docs/WINDOWS_REMEDIATION_REPORT.md + docs/evidence/windows-fix/
