# NEXT_ACTIONS.md — 下一步动作（精确）

更新：2026-12-04 07:14（P2 审查 #3 BLOCKED，整改中）

## 立即（等待所有者）

1. **P2 整改（审查 #3 清单）**：R1 提交线性化证明（fence #3 于 ACK 前+终端重建幂等+LOCK-T15）；R3 WAL 互斥（帧 epoch+恢复单调截断+单写原子性+LOCK-T16）；R2 LOCK-T14 根因（压力复现+日志+FLAKY 标记）；R4 平台声明（Linux 已验证/Windows NOT VERIFIED，LockFileEx 为正式支持前置）；R5 全量回归+复审报告（桥接 #4）。
2. **复审后所有者批准**：整改完成出 docs/P2_REREVIEW_REPORT.md 送桥接复审，再请所有者批准 P2 进入 Phase 3。
3. A 类待决（可与 P2 批准一并答复）：A3 Provider 凭据（M4 前索取）、A4 规划 LLM（推荐 DeepSeek）、A5 PC 配对（未授权）、A6 Blender 路径、A7 资产源顺序、A8 发布分期。

## 批准后（Phase 3 预告，不提前启动）

- M9 定制编辑器：专业可视化编辑器（Scene View/Hierarchy/Inspector/Gizmo/多选/预制体等，主计划 M9 章节）。
- M14 可视化脚本：节点图逻辑（原 M3 编号已按 RC-P1-02 修正为 M14）。
- M15 插件系统；M13 计算机视觉（需 Provider 凭据时再索取）。

## 悬而未决（不阻塞）

- 技术债务 TD-004..010；LOCK-T14 时序偶发（KI-2026-12-03-D）。
- WebGPU/光追/Windows 导出真机验证（待用户 PC）；Windows LockFileEx（TD-010）。
- 3D 渲染缩略图（可基于 M31 渲染器补）。
