# PROJECT_STATE.md — 当前项目状态

更新：2026-12-04（**Phase 3：M9 已批准、M9-T36 已闭环、M14 已完成待桥接审查裁决**）

## 当前位置

- 阶段：**Phase 3 进行中**；M9 已获 GPT 批准（审查 #8 PASS WITH ACTIONS，行动项 M9-T36 已闭环：批量删除五规则+测试）；M14 Visual Scripting 已完成（IMPLEMENTED，待 GPT 桥接审查裁决：五验收门逐项证据见 docs/M14_REPORT.md；TD-015 已闭环；NL 子路径 PARTIALLY VERIFIED 待所有者凭据）；顺序 M9→M14→M15→M13→P3 停 GPT 裁决批准
- P2 报告：docs/P2_REPORT.md；审查 #3–#6：docs/reviews/P2_REVIEW_BRIDGE_003.md … P2_REVIEW_BRIDGE_006.md；最终报告 docs/P2_FINAL_REPORT_006.md
- RC-P1-01：**PASS（Linux python-fcntl 路径，审查 #6 裁决）**——WAL 持锁写入（持锁者==写入者）+ epoch++ 入 WAL 临界区 + 恢复运行最大值判过期 + excision 纵深；LOCK-T17..T20 全过。剩余标注：flock-cli 回退 **NOT VERIFIED**（未同等故障注入，TD-019）；Windows LockFileEx 未验证（TD-010）；全部失败/审查记录保留
- 下一阶段（批准后）：Phase 3：M9 Editor → M14 Visual Scripting → M15 Live Preview → M13 AI Visual Debugger → P3（模块口径以 docs/MODULE_MAPPING.md 为准；审查 #6 三条新增约束已映射入 docs/PHASE3_KICKOFF.md）

## 已完成（有证据）

- P0 APPROVED；M0 COMPLETE；Phase 1（M30/M2/M31/M33）COMPLETE，P1 有条件批准（RC-P1-01/02/03）
- M1 地形 VERIFIED：格式 v2 分块地形、生成/笔刷/河道/整平命令、LOD 网格、高度场碰撞、散布、导入导出（TER 15/15、IT-01、docs/evidence/m1/）
- M3 世界构建 VERIFIED：道路/河流/湖/桥/建筑/城镇、空间质量检测器、编辑器世界面板（WB 10/10、IT-02、e2e-world、docs/evidence/m3/）
- M6 游戏运行时 VERIFIED：玩家控制器/双视角/交互/任务/NPC/触发器/场景切换/存档、独立 Player 外壳（RT 12/12、CC 2/2、IT-03/04、docs/evidence/m6/）
- 全量回归 2026-12-04（M14 收尾）：tsc 全仓绿；engine-core 144、scripting 35、physics 10、terrain 15、asset-pipeline 19、renderer 12、runtime 36、core-host 30、backend 5；E2E 九件套（editor/editor-m9/editor-m14/m14-gameplay/m9-crossmodule/terrain/world/materials/assets）+ unit 三件 + IT-01/03/04 全 PASS；Player 构建成功

## 未完成 / 待办

- **M14 Visual Scripting**：八单元完成（scripting 包 35 测试、runtime 36、engine-core 144、e2e-editor-m14/e2e-m14-gameplay、截图 docs/evidence/m14/）；待 GPT 桥接审查裁决（所有者授权 GPT 代行批准）；裁决通过后进 M15
- LOCK-T14 已标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT（审查 #4 裁决），历史失败记录保留，见 KI-2026-12-03-D
- 技术债务：TD-004..019（M1 LOD 接缝等、调色、程序化建筑、Windows LockFileEx、审查 #3 M3/M6 后续项、flock-cli 同等故障注入）
- 外部条件：Provider 凭据（M4）、PC 配对（未授权）、Blender（未装）、WebGPU/光追真机验证

## 关键决策（详见 ARCHITECTURE_DECISIONS.md）

ADR-001 pnpm monorepo + TS 引擎 + FastAPI/SQLite；ADR-002 自研 ECS 与规范场景格式；ADR-003 Command 管线；ADR-004 Three.js 仅渲染后端；ADR-005 Rapier；ADR-010 Core Host 单写者；ADR-011 导出优先级 Windows→Web→Linux→macOS→移动；ADR-012 提交原子性；ADR-013 权威所有权；ADR-014 权限耐久性/IPC 安全。DLSS 在 Web 不可用（原生槽位预留）；M31 PARTIALLY VERIFIED。

## 环境事实

Ubuntu 24.04.5 x86_64；CPU 配额约 1.5 核；内存约 6GB；持久盘 150G；无 GPU；WebGL2=SwiftShader；WebGPU 不可用。pnpm 12.25.1（VM 替换会丢，构建前 `pnpm --version`）。单 Agent 串行；所有等待带超时。
