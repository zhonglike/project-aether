# P2 检查点报告 — 世界与运行时（Phase 2：M1 → M3 → M6）

日期：2026-12-03 22:40 CST
状态：**停等所有者审查批准**（Agent 不得自批；批准前不启动 Phase 3）

## 1. 阶段目标与完成情况

Phase 2 授权范围（P1 有条件批准 2026-12-03 21:09）：M1 地形 → M3 世界构建 → M6 游戏运行时 → P2 停；含 RC-P1-01 单写者整改、RC-P1-02 模块映射修正、RC-P1-03 M31/M6 边界。

| 单元 | 状态 | 证据 |
|---|---|---|
| RC-P1-01 单写者锁 | **BLOCKED→整改完成，待桥接复审裁决** | LOCK-T01..T14、docs/RC-P1-01_FENCING_CHAIN.md、桥接 #2/#3 报告 |
| RC-P1-02 模块映射 | VERIFIED | M3=World Builder、M14=Visual Scripting（Phase 3）已修正入账 |
| RC-P1-03 M31/M6 边界 | VERIFIED | docs/M31_M6_BOUNDARY.md；M6 只组合 M31 原语 |
| M1 地形系统 | **VERIFIED** | TER 15/15、TER-P 2/2、e2e-terrain、IT-01、docs/evidence/m1/ |
| M3 世界构建 | **VERIFIED** | WB-T01..T10、WB-P01、e2e-world、docs/evidence/m3/ |
| M6 游戏运行时 | **VERIFIED** | RT-T01..T12、CC-T01/T02、docs/evidence/m6/ |
| IT-01 M1+M0 | VERIFIED | tests/it01-terrain-recovery.mts IT01_PASS |
| IT-02 M1+M3 | VERIFIED | WB-T09 |
| IT-03 M3+M6 | VERIFIED | tests/it03-it04-game.mts IT03_PASS |
| IT-04 垂直切片 | VERIFIED | IT04_PASS |

## 2. 各模块交付摘要

### M1 地形系统
场景格式 v2 分块地形（129×129 实测、257×257 上限测试）；6 预设程序化生成+热侵蚀+splat 多层材质；笔刷/涂抹/河道开挖/道路整平/湖盆全部走 M0 命令管线（Undo/恢复/冲突检测）；分块网格（共享边界顶点+裙边+LOD 1/2/4/8）；Rapier 高度场碰撞；散布事务；高度图 PNG16/JSON 导入导出；编辑器地形面板+视口笔刷。桥接 #2 裁决 PASS WITH ACTIONS（非阻塞债务 TD-004..007）。

### M3 世界构建
Road/River/Bridge/Building/WaterBody 组件；道路坡度限制剖面、河流水位计算、桥墩与引道、城镇规划；空间质量检测器（16 类问题，含对象ID/严重度/坐标/依据/修复建议）；命令 world.buildRoad/buildRiver/buildLake/buildBridge/placeBuilding/generateTown；渲染（道路带/水面/桥面+桥墩/建筑）；桥面碰撞；编辑器「世界」面板+视口路径工具+一键修复。地形原语三处修复（flattenPath/carveChannel/flattenRect）。

### M6 游戏运行时
输入映射（键盘/鼠标/脚本源）；玩家控制器（一/三人称、移动/疾跑/跳跃、相机墙体回收、动画状态机）；交互（拾取/对话）；物品与背包；任务系统（collect/reach/talk）；触发器与场景切换；NPC 组装（A* 导航+感知+FSM 巡逻/追击/返回/对话）；游戏存档（版本化 JSON，与编辑器状态隔离）；暂停/重启；程序化音效路由；**独立 Player 外壳**（Vite 构建、静态托管可玩、双场景、HUD、localStorage 存档）。

### RC-P1-01 单写者整改
内核 flock（watchdog 持有）+ fencing epoch 双层校验；提交边界前后双检+帧回滚+外部写入检测（WAL_EXTERNAL_CHANGE 清洁重启）；LOCK-T13 以 /proc/locks 证明 SIGSTOP 不释放 flock（纠正审查 #2 指出的叙述错误）；LOCK-T14 竞态注入恰好一次提交；短写全量写循环（4 处）+ ACK 前缀哈希一致；后端/Host 独立 session+同时重启单权威。**桥接 #2 判定 BLOCKED，整改已完成并本地全绿；自动桥接已按所有者 2026-12-03 21:56 决定关闭，复审报告存 docs/reviews/BRIDGE_REPORT_003_PENDING.md 待所有者手动转交。在复审裁决前，本报告不宣称 RC-P1-01 VERIFIED。**

## 3. 测试证据（真实命令与结果）

全量回归（2026-12-03 22:15–22:35，VM 1.5 核/6GB/SwiftShader）：

| 套件 | 命令 | 结果 |
|---|---|---|
| engine-core | `pnpm --filter @aether/engine-core test` | 84/84 |
| terrain | `pnpm --filter @aether/terrain test` | 15/15 |
| asset-pipeline | `pnpm --filter @aether/asset-pipeline test` | 19/19 |
| physics | `pnpm --filter @aether/physics test` | 10/10 |
| runtime | `pnpm --filter @aether/runtime test` | 23/23 |
| renderer | `pnpm --filter @aether/renderer test` | 12/12 |
| core-host | `pnpm --filter @aether/core-host test` | 22/22（LOCK-T14 全套并行时偶发失败 1 次，单独重跑通过） |
| backend | `pytest tests/ -q` | 5/5 |
| E2E | e2e-editor/assets/materials/terrain/world | 全 PASS |
| 集成 | IT-01 / IT-03 / IT-04 | IT01_PASS / IT03_PASS / IT04_PASS |
| 类型 | editor/player/engine-core/physics/runtime/renderer tsc | 全通过 |
| 构建 | `pnpm --filter @aether/player build` | 成功（dist 静态托管 HTTP 200） |

视觉证据：docs/evidence/m1/（地形三视角）、docs/evidence/m3/（世界三视角，318 entities）、docs/evidence/m6/player-auto.png（独立外壳实玩：拾取水晶、任务 1/3、60fps SwiftShader）。

可复现状态：演示场景由 tests/game-demo-builder.mts 以真实命令确定性构建；tests/seed-game-demo.mts 生成 Player 内置 JSON；tests/seed-world-demo.mts 生成编辑器演示场景。

## 4. 性能（环境标注）

- 环境：VM Ubuntu 24.04.5、CPU 配额约 1.5 核、6GB 内存、无 GPU、WebGL2=SwiftShader 软件渲染。
- 编辑器世界演示：318 entities，52–58 fps（SwiftShader）；Player 外壳：60 fps、27–56 draws（SwiftShader）。
- 257×257 地形生成+分块构建：TER-T15 实测（见 TEST_RESULTS）。
- M0 基线（Phase 1）：提交延迟 p50 3.45ms/p95 6.08ms；1000 条 WAL 恢复 77ms；1000 实体序列化 8ms。
- 真机（用户 PC）GPU 性能未测——WebGPU/光追/DLSS 仍为 NOT IMPLEMENTED（DLSS 在 Web 不可用，原生槽位预留）。

## 5. 失败与缺陷记录（诚实清单）

本阶段故障注入/集成发现并修复的真实缺陷：
1. flock 目标文件被 rename 替换 inode → 锁失效（Phase 2 前置期修复）。
2. WAL writeSync 部分写未检查 → 已 ACK 提交恢复丢失 → writeAllSync 全量写（4 处）。
3. 后端死亡连带杀死权威 Host → 独立 session。
4. fencing TOCTOU 窗口 → 前后双检+回滚+外部写入检测（审查 #2 指出）。
5. L11 叙述错误（SIGSTOP≠释放 flock）→ LOCK-T13 证据纠正。
6. flattenRect 分数边界静默无效 → 修复。
7. 大世界雾效/阴影相机固定尺度 → 按地形尺度缩放。
8. Rapier 高度场射线顶点线漏检 → 扇形射线+扫掠钳制（CC-T01/T02）。
9. 桥面碰撞体缺 entityId → 射线识别失败 → 补齐注册。
10. store.ts exactOptionalPropertyTypes 类型错误 → 修复。

未关闭项：
- LOCK-T14 时序偶发失败（KI-2026-12-03-D）：竞态测试在高负载下偶发，单独重跑稳定通过；未弱化断言。
- M1 非阻塞债务 TD-004..007（混合 LOD 接缝、四分块交汇、边界编辑同步、碰撞失效、跨分块移动、站立角色下地形变更、大世界性能）。
- 地形色彩偏淡（TD-008）；M3 建筑程序化盒体/道路纯色（TD-009）；Windows 单写者 O_EXCL 降级（TD-010，LockFileEx 待 PC 配对）。
- M6 限制：胶囊化身（骨骼动画待 GLTF 资产）、程序化提示音、2D 网格导航。
- M31 仍 PARTIALLY VERIFIED（WebGPU/光追/真实音频/骨骼混合未验）。

## 6. M0/M2 回归

- M0 命令管线：e2e-editor PASS（创建→编辑→Undo/Redo→保存→重开一致）；IT-01 崩溃恢复哈希一致；core-host 22/22（锁/权限/IPC）。
- M2 资产管线：asset-pipeline 19/19、e2e-assets PASS（导入→放置→重开持久化）。
- 序列化：WB-T08 往返审计一致；M1 v1→v2 迁移测试通过；存档往返 RT-T09/IT-04 通过。

## 7. 请求批准事项

1. **批准 P2 关闭、进入 Phase 3**（M9 定制编辑器 → M14 可视化脚本 → M15 插件系统 → M13 计算机视觉，按主计划顺序）。
2. RC-P1-01 复审方式：桥接已关闭，复审报告在 docs/reviews/BRIDGE_REPORT_003_PENDING.md——请决定：(a) 手动转交 ChatGPT 复审；(b) 由所有者直接审查整改证据后裁决；(c) 接受本地证据关闭（不推荐跳过独立复审）。
3. A 类待决事项（不阻塞 Phase 3 启动，但影响后续）：A3 Provider 凭据（M4 前）、A4 规划 LLM、A5 PC 配对、A6 Blender、A7 资产源顺序、A8 发布分期。

## 8. 停止声明

本报告提交后，Agent 停在 P2：不启动 Phase 3 模块、不越过检查点。等待所有者显式批准。
