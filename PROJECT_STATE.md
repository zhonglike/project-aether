# PROJECT_STATE.md — 当前项目状态

更新：2026-12-04（**P2 审查 #5：R1/R2/R5 PASS，R3 PASS WITH ACTIONS；T19/T20 最后验证进行中**）

## 当前位置

- 阶段：**Phase 2 完成，停在 P2；审查 #4 五项追加整改全部完成**（R3 临界区+LOCK-T17、R1 LOCK-T18、R2 标记与证据字段、R5 回归含 IT-02 明示重跑），最终报告 docs/P2_FINAL_REPORT.md 待桥接 #5 复审+所有者批准
- P2 报告：docs/P2_REPORT.md；审查 #3/#4：docs/reviews/P2_REVIEW_BRIDGE_003.md、P2_REVIEW_BRIDGE_004.md；最终报告 docs/P2_FINAL_REPORT.md（桥接 #5 待发稿，发送由主 Agent 执行）
- RC-P1-01：**BLOCKED→整改完成待复审**——WAL append flock 临界区（临界区内 epoch 检查、僵尸零字节中止，LOCK-T17 证伪审查 #4 反例）+恢复 excision 纵深（EP-T08..T10）；不得自称 VERIFIED
- 下一阶段（批准后）：Phase 3：M9 定制编辑器 → M14 可视化脚本 → M15 插件系统 → M13 计算机视觉 → P3

## 已完成（有证据）

- P0 APPROVED；M0 COMPLETE；Phase 1（M30/M2/M31/M33）COMPLETE，P1 有条件批准（RC-P1-01/02/03）
- M1 地形 VERIFIED：格式 v2 分块地形、生成/笔刷/河道/整平命令、LOD 网格、高度场碰撞、散布、导入导出（TER 15/15、IT-01、docs/evidence/m1/）
- M3 世界构建 VERIFIED：道路/河流/湖/桥/建筑/城镇、空间质量检测器、编辑器世界面板（WB 10/10、IT-02、e2e-world、docs/evidence/m3/）
- M6 游戏运行时 VERIFIED：玩家控制器/双视角/交互/任务/NPC/触发器/场景切换/存档、独立 Player 外壳（RT 12/12、CC 2/2、IT-03/04、docs/evidence/m6/）
- 全量回归 2026-12-04（审查 #4 最终，docs/evidence/p2-remediation/regression-final.log）：engine-core 97、terrain 15、asset-pipeline 19、physics 10、runtime 27、renderer 12、core-host 26、backend 5；IT-02（WB-T09）显式重跑 PASS；LOCK-T17/T18 PASS；e2e 五件套+IT-01/03/04 全 PASS；tsc 9 包通过；Player 构建成功。LOCK-T14 负载循环 5/5（LOCK-T14-loop2.log）

## 未完成 / 待办

- **LOCK-T19/T20（审查 #5 最后两项：辅助进程死亡、epoch 推进排序）→ 桥接 #6 复审 → 所有者批准 P2**——批准前不启动 Phase 3；审查 #5 存档 docs/reviews/P2_REVIEW_BRIDGE_005.md
- LOCK-T14 已标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT（审查 #4 裁决），历史失败记录保留，见 KI-2026-12-03-D
- 技术债务：TD-004..018（M1 LOD 接缝等、调色、程序化建筑、Windows LockFileEx、审查 #3 M3/M6 后续项）
- 外部条件：Provider 凭据（M4）、PC 配对（未授权）、Blender（未装）、WebGPU/光追真机验证

## 关键决策（详见 ARCHITECTURE_DECISIONS.md）

ADR-001 pnpm monorepo + TS 引擎 + FastAPI/SQLite；ADR-002 自研 ECS 与规范场景格式；ADR-003 Command 管线；ADR-004 Three.js 仅渲染后端；ADR-005 Rapier；ADR-010 Core Host 单写者；ADR-011 导出优先级 Windows→Web→Linux→macOS→移动；ADR-012 提交原子性；ADR-013 权威所有权；ADR-014 权限耐久性/IPC 安全。DLSS 在 Web 不可用（原生槽位预留）；M31 PARTIALLY VERIFIED。

## 环境事实

Ubuntu 24.04.5 x86_64；CPU 配额约 1.5 核；内存约 6GB；持久盘 150G；无 GPU；WebGL2=SwiftShader；WebGPU 不可用。pnpm 12.25.1（VM 替换会丢，构建前 `pnpm --version`）。单 Agent 串行；所有等待带超时。
