# NEXT_ACTIONS.md — 下一步动作（精确）

更新：2026-12-04（P2 审查 #5 最后两项验证完成，待桥接 #6 复审）

## 立即（等待复审与所有者）

1. **桥接 #6 复审**：发送 docs/P2_FINAL_REPORT_006.md（回应审查 #5 两场景：LOCK-T20 epoch++ 入临界区+观测证据、LOCK-T19a/b/c 持锁写入+三段死亡时点、恢复 floor 修正 EP-T11/T12、最终回归含 T19/T20 与 IT-02）。发送由主 Agent 执行；回复存档 docs/reviews/P2_REVIEW_BRIDGE_006.md 并按裁决更新 RC-P1-01/P2 状态（不自称 VERIFIED、不自批）。
2. **所有者批准 P2**：复审后请所有者批准进入 Phase 3（M9 → M14 → M15 → M13，附审查 #3/#4 架构约束）。批准前不启动 Phase 3。
3. A 类待决（可与 P2 批准一并答复）：A3 Provider 凭据（M4 前索取）、A4 规划 LLM（推荐 DeepSeek）、A5 PC 配对（未授权）、A6 Blender 路径、A7 资产源顺序、A8 发布分期。

## 批准后（Phase 3 预告，不提前启动）

- M9 定制编辑器：预览/提交分离、场景修改全走 M0、Editor Mirror 只读。
- M14 可视化脚本：Graph→Compile→Execution Plan→Runtime Executor 分层、执行预算、事件幂等、禁止任意代码执行绕权限。
- M15 插件系统：权限统一接入 M0、隔离与生命周期。M13 计算机视觉：输出结构化建议、不直接改场景。

## 悬而未决（不阻塞）

- 技术债务 TD-004..TD-018（TD-011..018 为审查 #3 M3/M6 后续项，NOT STARTED）；Windows LockFileEx（TD-010，平台声明见 docs/PLATFORM_SUPPORT.md；WAL 临界区 Windows 为 none-degraded 显式降级）。
- WebGPU/光追/Windows 导出真机验证（待用户 PC）。
- 3D 渲染缩略图（可基于 M31 渲染器补）。
