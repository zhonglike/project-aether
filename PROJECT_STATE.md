# PROJECT_STATE.md — 当前项目状态

更新：2026-12-03 22:20 CST（Phase 2：M1 VERIFIED、M3 VERIFIED、RC-P1-01 整改待复审、M6 待启动）

## 当前位置

- 阶段：**Phase 2 进行中**（P1 有条件批准 2026-12-03 21:09；PART 13 自主持续开发+Chrome 审查桥生效）
- 顺序：M1（VERIFIED）→ M3（VERIFIED）→ **M6 游戏运行时（下一步）** → IT-03/IT-04 → **P2 检查点停，等所有者批准**
- 桥接审查：#1（P1_REVIEW_BRIDGE_001）通过带行动项；#2（P1_REVIEW_BRIDGE_002）M1 PASS WITH ACTIONS、RC-P1-01 BLOCKED（L11 语义+fencing 原子性）。RC-P1-01 整改已完成并本地全绿，**待桥接 #3 复审裁决**；M3 报告随 #3 一并提交。

## 已完成（有证据）

- P0 APPROVED；M0 COMPLETE（CP-T01…T78）；Phase 1（M30→M2→M31→M33）COMPLETE，P1 有条件批准（RC-P1-01/02/03）
- RC-P1-02：模块映射修正 M3=World Builder、M14=Visual Scripting（Phase 3）；RC-P1-03：docs/M31_M6_BOUNDARY.md
- M1 地形 VERIFIED：场景格式 v2 分块地形、笔刷/河流开挖/道路整平/湖盆命令、LOD 分块网格+splat 着色、Rapier 高度场、PNG/JSON 导入导出、散布事务；TER 15/15、TER-P 2/2、e2e-terrain、IT-01、docs/evidence/m1/
- M3 世界构建 VERIFIED：Road/River/Bridge/Building/WaterBody 组件；world-plan（道路剖面/河流水位/桥墩/城镇规划）；world-audit 空间质量检测器（对象ID/类型/严重度/坐标/关联对象/依据/修复建议）；命令 world.buildRoad/buildRiver/buildLake/buildBridge/placeBuilding/generateTown；渲染器 world-mesh（道路带/河流水面/湖面/桥面+桥墩/建筑地基+墙+屋顶+门窗）；桥面静态碰撞；编辑器「世界」面板（路径工具/城镇生成/审计+一键修复）；WB-T01..T10、WB-P01、e2e-world PASS、docs/evidence/m3/ 三视角
- RC-P1-01 整改：fencing 前后双检+回滚、WAL 外部写入检测（WAL_EXTERNAL_CHANGE→Host exit 4 清洁重启）、LOCK-T13 flock 语义证据、LOCK-T14 提交竞态、短写全量写循环（4 处）、后端/Host 独立 session、同时重启单权威；论证见 docs/RC-P1-01_FENCING_CHAIN.md
- 全量回归（2026-12-03 22:15）：engine-core 84、terrain 15、asset-pipeline 19、physics 8、runtime 11、renderer 12、core-host 22、backend 5；e2e-editor/assets/materials/terrain/world + IT-01 全 PASS

## 未完成 / 待办

- 桥接 #3：RC-P1-01 复审（L11 证据+提交调用链）+ M3 报告
- M6 游戏运行时：玩家控制器/相机/交互/存档/独立 Player 外壳；IT-03、IT-04 垂直切片
- P2 报告（停点，等所有者批准）
- M1 非阻塞债务（桥接 #2）：混合 LOD 接缝、四分块交汇、边界编辑双侧同步、碰撞失效、跨分块角色移动、站立角色下地形变更、大世界性能、257×257 实测规模文档（见 TECHNICAL_DEBT.md）
- 外部条件（未到索取阶段）：Provider 凭据（M4/M5）、用户 PC 配对（未授权）、Blender（未装）、Windows LockFileEx（[WIN]）

## 关键决策（详见 ARCHITECTURE_DECISIONS.md）

ADR-001 pnpm monorepo + TS 引擎 + FastAPI/SQLite；ADR-002 自研 ECS 与规范场景格式；ADR-003 Command 管线统一人机操作；ADR-004 Three.js 仅渲染后端；ADR-005 Rapier 物理；ADR-010 后端 Core Host 单写者权威；ADR-011 导出优先级 Windows→Web→Linux→macOS→移动；ADR-012 提交原子性（WAL+fsync）；ADR-013 权威所有权（锁+fencing epoch）；ADR-014 权限耐久性与 IPC 安全。

诚实修正：DLSS 在 Web 不可用（原生槽位预留）；M31 PARTIALLY VERIFIED（无 WebGPU/硬件光追/真实音频播放验证）。

## 环境事实

Ubuntu 24.04.5 x86_64；CPU 配额约 1.5 核；内存约 6GB；持久盘 150G；无 GPU；WebGL2=SwiftShader（Chrome 需 --enable-unsafe-swiftshader --use-angle=swiftshader）；WebGPU 不可用。pnpm 曾于 VM 替换时丢失，构建前先 `pnpm --version`（现 12.25.1）。单 Agent 串行；所有等待带超时。
