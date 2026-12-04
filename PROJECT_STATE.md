# PROJECT_STATE.md — 当前项目状态

更新：2026-12-04（**M36 IMPLEMENTED 待桥接第 13 条裁决（docs/M36_REPORT.md）；M4 APPROVED（审查 #13 PASS WITH ACTIONS，Agent 图片生成 VERIFIED 限定）；Phase 4：M36 → M38 → M5 → P4**）

## 当前位置

- 阶段：**Phase 4 进行中**（P3 PASS 审查 #11，Phase 3 收官）；**M16 APPROVED**（审查 #12，行动项已闭环）；**M4 APPROVED**（审查 #13）；**M36 IMPLEMENTED**（@aether/modeling：质量套件/参数化生成器/PBR/LOD/碰撞/GLB 往返/骨骼动画/程序化 Provider/质量门管线/编辑器「3D 生成」面板；modeling 39/39、E2E PASS；神经 3D Provider PARTIALLY VERIFIED 待凭据）
- P3 报告：docs/P3_REPORT.md；M13 报告：docs/M13_REPORT.md；M15 报告：docs/M15_REPORT.md；审查 #7–#10：docs/reviews/
- RC-P1-01：**PASS（Linux python-fcntl 路径，审查 #6 裁决）**——WAL 持锁写入（持锁者==写入者）+ epoch++ 入 WAL 临界区 + 恢复运行最大值判过期 + excision 纵深；LOCK-T17..T20 全过。剩余标注：flock-cli 回退 **NOT VERIFIED**（未同等故障注入，TD-019）；Windows LockFileEx 未验证（TD-010）；全部失败/审查记录保留
- 下一步：M36 桥接裁决（第 13 条）后按裁决进 M38 或整改复审；裁决前不启动 M38

## 已完成（有证据）

- P0 APPROVED；M0 COMPLETE；Phase 1（M30/M2/M31/M33）COMPLETE，P1 有条件批准（RC-P1-01/02/03）
- M1 地形 VERIFIED：格式 v2 分块地形、生成/笔刷/河道/整平命令、LOD 网格、高度场碰撞、散布、导入导出（TER 15/15、IT-01、docs/evidence/m1/）
- M3 世界构建 VERIFIED：道路/河流/湖/桥/建筑/城镇、空间质量检测器、编辑器世界面板（WB 10/10、IT-02、e2e-world、docs/evidence/m3/）
- M6 游戏运行时 VERIFIED：玩家控制器/双视角/交互/任务/NPC/触发器/场景切换/存档、独立 Player 外壳（RT 12/12、CC 2/2、IT-03/04、docs/evidence/m6/）
- 全量回归 2026-12-04（P3 时点）：tsc 全仓绿；engine-core 161、scripting 43、runtime 39、preview 23、physics 10、terrain 15、asset-pipeline 19、renderer 12、core-host 30、backend 5；E2E 十二件（editor/m9/m14/m14-gameplay/m9-crossmodule/terrain/world/materials/assets/m15-preview/m13-diagnostics）+ IT-01/03/04 全 PASS；editor/player 构建成功
- M15 APPROVED（审查 #10）：真 Worker 隔离、M15-T01 原子切换、状态迁移、50 次热重载泄漏计数、五场景真实崩溃注入、编辑器预览面板实玩 E2E；M15-T50 已闭环（commit record 判定 generation）（docs/M15_REPORT.md、docs/evidence/m15/）
- M13 IMPLEMENTED（待裁决）：五类确定性几何检测（悬空/穿地/道路断连/桥梁连通/越界）、结构化诊断、误报反例零误报、授权批量修复单 M0 事务、模板解释契约、编辑器诊断面板 E2E（docs/M13_REPORT.md、docs/evidence/m13/）

## 未完成 / 待办

- **M36 桥接审查裁决**：docs/M36_REPORT.md 待主 Agent 经对话「AI游戏引擎功能规划 (4)」送 GPT（桥接第 13 条）；裁决前不启动 M38
- M14 NL 真生成、M13 LLM 解释、M4/M36 API Provider 真实端到端待所有者凭据，凭据到达后按 docs/M4_PROVIDER_ONBOARDING.md / docs/M36_PROVIDER_ONBOARDING.md 验收
- LOCK-T14 已标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT（审查 #4 裁决），历史失败记录保留，见 KI-2026-12-03-D
- 技术债务：TD-004..021（M1 LOD 接缝等、调色、程序化建筑、Windows LockFileEx、审查 #3 M3/M6 后续项、flock-cli 同等故障注入、预览帧全量变换/地形全量重载 LOW 两项）
- 外部条件：Provider 凭据（M4）、PC 配对（未授权）、Blender（未装）、WebGPU/光追真机验证

## 关键决策（详见 ARCHITECTURE_DECISIONS.md）

ADR-001 pnpm monorepo + TS 引擎 + FastAPI/SQLite；ADR-002 自研 ECS 与规范场景格式；ADR-003 Command 管线；ADR-004 Three.js 仅渲染后端；ADR-005 Rapier；ADR-010 Core Host 单写者；ADR-011 导出优先级 Windows→Web→Linux→macOS→移动；ADR-012 提交原子性；ADR-013 权威所有权；ADR-014 权限耐久性/IPC 安全。DLSS 在 Web 不可用（原生槽位预留）；M31 PARTIALLY VERIFIED。

## 环境事实

Ubuntu 24.04.5 x86_64；CPU 配额约 1.5 核；内存约 6GB；持久盘 150G；无 GPU；WebGL2=SwiftShader；WebGPU 不可用。pnpm 12.25.1（VM 替换会丢，构建前 `pnpm --version`）。单 Agent 串行；所有等待带超时。
