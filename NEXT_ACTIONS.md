# NEXT_ACTIONS.md — 下一步动作（精确）

更新：2026-12-04 07:36（P2 审查 #4：仅 R3 BLOCKED，最终整改中）

## 立即（等待复审与所有者）

1. **R3 最终整改（审查 #4）**：WAL append flock 临界区（临界区内 epoch 检查+fstat+writeSync+fsync，僵尸零字节中止）；恢复 excision 防御（过期帧被接管帧绕链时剔除、永不截断已 ACK 接管帧）；LOCK-T17 迟到写入反例；LOCK-T18 fence#3 后失锁语义；最终回归明示 IT-02 并纳入 T17/T18。
2. **桥接 #5 复审+所有者批准 P2**：整改完成出 docs/P2_FINAL_REPORT.md 送复审，再请所有者批准进入 Phase 3（M9 → M14 → M15 → M13，附审查 #3/#4 架构约束）。批准前不启动 Phase 3。
3. A 类待决（可与 P2 批准一并答复）：A3 Provider 凭据（M4 前索取）、A4 规划 LLM（推荐 DeepSeek）、A5 PC 配对（未授权）、A6 Blender 路径、A7 资产源顺序、A8 发布分期。

## 批准后（Phase 3 预告，不提前启动）

- M9 定制编辑器：预览/提交分离、场景修改全走 M0、Editor Mirror 只读。
- M14 可视化脚本：Graph→Compile→Execution Plan→Runtime Executor 分层、执行预算、事件幂等、禁止任意代码执行绕权限。
- M15 插件系统：权限统一接入 M0、隔离与生命周期。M13 计算机视觉：输出结构化建议、不直接改场景。

## 悬而未决（不阻塞）

- 技术债务 TD-004..TD-018（TD-011..018 为审查 #3 M3/M6 后续项，NOT STARTED）；Windows LockFileEx（TD-010，平台声明见 docs/PLATFORM_SUPPORT.md）。
- WebGPU/光追/Windows 导出真机验证（待用户 PC）。
- 3D 渲染缩略图（可基于 M31 渲染器补）。
