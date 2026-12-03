# PROJECT_STATE.md — 当前项目状态

更新：2026-12-04 07:14 CST（**P2 桥接审查 #3：BLOCKED，整改中**）

## 当前位置

- 阶段：**Phase 2 完成，停在 P2；桥接审查 #3 判定 P2 BLOCKED**（M3/M6 PASS WITH ACTIONS；RC-P1-01 仍 BLOCKED）
- P2 报告：docs/P2_REPORT.md；桥接审查 #3：docs/reviews/P2_REVIEW_BRIDGE_003.md（所有者 2026-12-04 指示问 GPT 后提交）。整改清单 P2-R1..R5 执行中，完成后出复审报告再送审
- RC-P1-01：审查 #3 维持 BLOCKED——L11 修正 PASS；剩余：第二次 fenceCheck→apply/ACK 线性化证明、WAL 跨进程互斥、LOCK-T14 偶发根因、Windows 平台声明（R1/R2/R3/R4）
- 下一阶段（批准后）：Phase 3：M9 定制编辑器 → M14 可视化脚本 → M15 插件系统 → M13 计算机视觉 → P3

## 已完成（有证据）

- P0 APPROVED；M0 COMPLETE；Phase 1（M30/M2/M31/M33）COMPLETE，P1 有条件批准（RC-P1-01/02/03）
- M1 地形 VERIFIED：格式 v2 分块地形、生成/笔刷/河道/整平命令、LOD 网格、高度场碰撞、散布、导入导出（TER 15/15、IT-01、docs/evidence/m1/）
- M3 世界构建 VERIFIED：道路/河流/湖/桥/建筑/城镇、空间质量检测器、编辑器世界面板（WB 10/10、IT-02、e2e-world、docs/evidence/m3/）
- M6 游戏运行时 VERIFIED：玩家控制器/双视角/交互/任务/NPC/触发器/场景切换/存档、独立 Player 外壳（RT 12/12、CC 2/2、IT-03/04、docs/evidence/m6/）
- 全量回归 2026-12-03 22:35：engine-core 84、terrain 15、asset-pipeline 19、physics 10、runtime 23、renderer 12、core-host 22、backend 5；e2e 五件套+IT-01/03/04 全 PASS；各包 tsc 通过；Player 构建成功

## 未完成 / 待办

- **P2 整改（R1–R5）→ 复审报告 → 所有者批准**——批准前不启动 Phase 3
- LOCK-T14 标记 FLAKY/INVESTIGATING（根因查明前不得称稳定通过）
- 技术债务：TD-004..010（M1 LOD 接缝等、调色、程序化建筑、Windows LockFileEx）；LOCK-T14 时序偶发（KI-2026-12-03-D）
- 外部条件：Provider 凭据（M4）、PC 配对（未授权）、Blender（未装）、WebGPU/光追真机验证

## 关键决策（详见 ARCHITECTURE_DECISIONS.md）

ADR-001 pnpm monorepo + TS 引擎 + FastAPI/SQLite；ADR-002 自研 ECS 与规范场景格式；ADR-003 Command 管线；ADR-004 Three.js 仅渲染后端；ADR-005 Rapier；ADR-010 Core Host 单写者；ADR-011 导出优先级 Windows→Web→Linux→macOS→移动；ADR-012 提交原子性；ADR-013 权威所有权；ADR-014 权限耐久性/IPC 安全。DLSS 在 Web 不可用（原生槽位预留）；M31 PARTIALLY VERIFIED。

## 环境事实

Ubuntu 24.04.5 x86_64；CPU 配额约 1.5 核；内存约 6GB；持久盘 150G；无 GPU；WebGL2=SwiftShader；WebGPU 不可用。pnpm 12.25.1（VM 替换会丢，构建前 `pnpm --version`）。单 Agent 串行；所有等待带超时。
