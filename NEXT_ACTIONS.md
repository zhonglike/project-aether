# NEXT_ACTIONS.md — 下一步动作（精确）

更新：2026-12-04（审查 #6 裁决：RC-P1-01 PASS、P2 PASS WITH ACTIONS；待所有者批准。状态文件已与裁决对齐，Phase 3 开工清单 docs/PHASE3_KICKOFF.md 已备好）

## 立即（等待所有者）

1. **所有者批准 P2**：审查 #6 建议批准进入 Phase 3（明确非代替签字）。批准范围见 docs/PHASE3_KICKOFF.md（M9 Editor → M14 Visual Scripting → M15 Live Preview → M13 AI Visual Debugger → P3；审查 #6 三条新增约束已映射入验收门）。批准前不启动 Phase 3。
2. A 类待决（不阻塞 Phase 3 开工，到达时再答）：A3 Provider 凭据（M4 前索取）、A4 规划 LLM（推荐 DeepSeek；M14 NL→图子路径到达时确认凭据路线）、A5 PC 配对（未授权）、A6 Blender 路径、A7 资产源顺序、A8 发布分期。

## 批准后（按 docs/PHASE3_KICKOFF.md 执行）

1. 状态文件记 P2 APPROVED、Phase 3/M9 IN_PROGRESS。
2. 桥接 #7：Phase 3 开工确认送 GPT 审查（批准范围、模块正典口径、M9 单元计划、TD-013/TD-015 闭环、NL 凭据边界）。
3. M9 单元 1 盘点对齐开工；每单元过验证门 A–F、更新状态文件、桥接审查，模块间连续推进，只在 P3/关键阻塞停。

## 悬而未决（不阻塞）

- 技术债务 TD-004..019（TD-011..018 为审查 #3 M3/M6 后续项；TD-013 在 M9 闭环、TD-015 在 M14 闭环；TD-019 flock-cli 同等故障注入；TD-010 Windows LockFileEx，平台声明见 docs/PLATFORM_SUPPORT.md）。
- WebGPU/光追/Windows 导出真机验证（待用户 PC，A5 未授权）。
- 3D 渲染缩略图（可基于 M31 渲染器补）。
