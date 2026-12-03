# HANDOFF.md — 交接文件

更新：2026-12-03（P0 报告已出，待用户审查）

## A. 项目身份

- 项目：Project Aether 2.0（AI 原生 3D 游戏开发平台）
- 仓库：~/workspace/project-aether（git）
- 当前阶段：P0 — Architecture & Development Readiness
- 当前 P 检查点：P0（待批准）
- 当前 M 模块：无（P0 批准后从 M0 开始）

## B. 已验证进度

- 计划全文 4431 行已读完并归档（docs/MASTER_PLAN_SOURCE.md）
- 环境探针通过：pnpm 装 three+rapier 7.2s；Rapier WASM 物理正确；Three.js WebGL2 headless 渲染成功（证据 docs/evidence/p0/，记录 TEST_RESULTS.md）
- 主文档集 22 份 + 连续性文件集完成；追溯矩阵含去重结论与 8 项新识别任务（R-N1…R-N8）

## C. 当前工作

- P0 报告（docs/P0_REPORT.md）已交付用户审查；无半成品代码（尚未开始实现，符合计划「P0 批准前不大规模编码」）

## D. 技术上下文

- 栈：pnpm monorepo；TS（React/Vite/Zustand、Three.js 0.187、Rapier 0.21）；Python FastAPI+SQLite（M0 装）
- 环境：Ubuntu 24.04.5、CPU 配额约 1.5 核、内存约 6GB、无 GPU、WebGPU 不可用、持久盘 126G 空闲
- Chrome：~/workspace/voxel-jam-2026/chrome-linux64/chrome（headless 渲染需 --enable-unsafe-swiftshader --use-angle=swiftshader）
- 密钥：无（Provider 凭据待 M4 前向用户索取；永不写入仓库）

## E. 已知问题

见 KNOWN_ISSUES.md（环境限制 5 项、外部条件 4 项、风险 2 项）。

## F. 精确下一步

1. 等用户 P0 审查决定（批准/修改意见）
2. 批准后按 NEXT_ACTIONS.md 的 M0 起步顺序执行：pnpm workspace → engine-core（ECS/序列化/Command+测试）→ backend（FastAPI/SQLite/API）→ editor 骨架 → 接口预留 → M0 验收（创建→保存→关闭→重开一致）

## G. 限制与铁律

- 所有等待带超时、卡住杀掉诊断、不许沉默、阶段汇报（用户 2026-12-03 预防针）
- 不假完成：VERIFIED 必须有证据；本机不可验标 PARTIALLY VERIFIED
- P 检查点必须停等批准；M 之间连续推进
- 单 Agent 串行；项目数据只存持久盘
- 不改 M0–M38 编号；不缩水产品愿景
