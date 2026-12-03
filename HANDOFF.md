# HANDOFF.md — 交接文件

更新：2026-12-03 22:20 CST（Phase 2：M1+M3 VERIFIED，RC-P1-01 整改待桥接 #3 复审，M6 下一步）

## A. 项目身份

- 项目：Project Aether 2.0（AI 原生 3D 游戏开发平台，localhost 网页运行，AI 能做出完整游戏并打包导出）
- 仓库：~/workspace/project-aether（git，pnpm monorepo）
- 当前阶段：Phase 2（M1→M3→M6→P2 停）
- P 检查点状态：P0 APPROVED；P1 CONDITIONALLY APPROVED（2026-12-03 21:09，RC-P1-01/02/03）；P2 未到
- 治理：PART 13 自主持续开发 + Chrome ChatGPT 审查桥（对话「AI游戏引擎功能规划 (3)」，https://chatgpt.com/c/6b1169c0-fcf0-83ec-a2d4-a0c70574b7b0）；P 检查点必须停等所有者批准，永不自批；ChatGPT 审查不等于所有者批准

## B. 已验证进度

- M0 COMPLETE（CP-T01…T78）；Phase 1（M30/M2/M31/M33）COMPLETE，M31 PARTIALLY VERIFIED
- M1 地形 VERIFIED（TER 15/15、TER-P 2/2、e2e-terrain、IT-01、docs/evidence/m1/）；桥接 #2 PASS WITH ACTIONS（债务 TD-004..007）
- M3 世界构建 VERIFIED（WB-T01..T10、WB-P01、IT-02=WB-T09、e2e-world、docs/evidence/m3/）
- RC-P1-01：桥接 #2 BLOCKED → 整改完成（LOCK-T13/T14、fencing 双检+回滚、WAL_EXTERNAL_CHANGE、同时重启单权威；core-host 22/22、backend 5/5；docs/RC-P1-01_FENCING_CHAIN.md）→ **待桥接 #3 裁决，不得自称 VERIFIED**
- 全量回归 2026-12-03 22:15：engine-core 84、terrain 15、asset-pipeline 19、physics 8、runtime 11、renderer 12、core-host 22、backend 5；e2e-editor/assets/materials/terrain/world + IT-01 全 PASS

## C. 当前工作

1. 桥接 #3 报告（RC-P1-01 复审 + M3 报告）——材料已备：LOCK-T13/T14 证据、提交调用链文档、M3 测试与截图清单
2. M6 游戏运行时（玩家控制器/相机/交互/存档/独立 Player 外壳）→ IT-03/IT-04 → P2 报告停

## D. 恢复协议

新会话先读：AGENTS.md → PROJECT_STATE.md → TASK_LEDGER.md → NEXT_ACTIONS.md → DEVELOPMENT_LOG.md 最新条目 → KNOWN_ISSUES.md → TEST_RESULTS.md 最新证据；查 git status 与代码对齐后再动手。

## E. 环境与命令

- Node v24.22.1；pnpm 12.25.1（VM 替换会丢，构建前 `pnpm --version`，丢了 `npm i -g pnpm`）；Python 3.12.3；无 GPU，WebGL2=SwiftShader
- 后端：`AETHER_DEV=1 AETHER_DATA_DIR=<dir> services/backend/.venv/bin/uvicorn app.main:app --app-dir services/backend --host 127.0.0.1 --port 8000`
- 编辑器：`cd apps/editor && npx vite --port 5173`，深链 `?project=<id>&scene=<id>&cam=x,y,z&target=x,y,z`
- 截图：`~/workspace/voxel-jam-2026/chrome-linux64/chrome --headless --no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader --window-size=1600,1000 --virtual-time-budget=30000 --screenshot=<out> <url>`
- 测试：`pnpm --filter @aether/<pkg> test`；backend `cd services/backend && .venv/bin/python -m pytest tests/ -q`；E2E `npx tsx tests/e2e-*.mts`（IT-01 需 AETHER_DATA_DIR 与后端一致）
- Core Host 退出码：3=LOCK_HELD，4=WAL_EXTERNAL_CHANGE 清洁重启

## F. 铁律（摘要，详见 AGENTS.md）

所有等待带超时；不许沉默；不许假完成（IMPLEMENTED≠VERIFIED）；不许伪造；做不到直说并给真实原因；保护用户数据；安全边界不可绕过；不改产品愿景。失败测试不得靠弱化断言转绿。
