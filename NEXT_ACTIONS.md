# NEXT_ACTIONS.md — 下一步动作（精确）

更新：2026-12-03 22:20（M3 VERIFIED；RC-P1-01 整改待复审）

## 立即

1. 桥接 #3：提交 RC-P1-01 复审材料（LOCK-T13 /proc/locks 证据、docs/RC-P1-01_FENCING_CHAIN.md 提交调用链、LOCK-T14 竞态、短写 ACK 前缀、同时重启）+ M3 实施报告（WB-T01..T10、WB-P01、IT-02、e2e-world、截图）。收到回复存 docs/reviews/P1_REVIEW_BRIDGE_003.md 并执行非阻塞修正；RC-P1-01 在裁决前保持 BLOCKED 标注。
2. M6 游戏运行时：玩家控制器（第一/三人称、移动/跳跃/疾跑）、相机、物理碰撞（复用 M31 Rapier）、触发器、交互（拾取/使用）、物品、基础任务、NPC 组装（复用 M31 FSM/导航原语）、游戏存档（与编辑器场景状态隔离）、输入映射、游戏 UI、场景切换、启停；独立 Player 外壳（apps/player，不依赖编辑器进程/Vite/开发路径）。
3. IT-03（M3+M6：玩家在生成世界移动/碰撞/交互）、IT-04 垂直切片（生成地形→构建世界→游玩→存档→重启验证）。
4. P2 报告 → 停等所有者批准（不得自批、不得越过）。

## 悬而未决（不阻塞 Phase 2）

- M1 非阻塞债务 TD-004..TD-007（桥接 #2）；地形调色 TD-008。
- A3 Provider 凭据（M4 时）、A4 规划 LLM、A5 PC 配对（未授权）、A6 Blender、A7 资产源顺序、A8 发布分期。
- WebGPU/光追/Windows 导出真机验证（待用户 PC）；Windows LockFileEx（TD-010）。
