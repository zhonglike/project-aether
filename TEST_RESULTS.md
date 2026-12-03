# TEST_RESULTS.md — 测试证据记录

只记真实执行过的测试。格式：日期 / 阶段 / 命令 / 结果 / 证据路径。

## 2026-12-03 — P0 环境探针

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| 1 | `node --version; pnpm --version; python3 --version; git --version; ffmpeg -version` | Node v24.22.1、pnpm 12.25.1、Python 3.12.3、git 2.43.0、ffmpeg 8.1.2；blender 未装 | docs/evidence/p0/env-probe.txt |
| 2 | `curl -sI https://registry.npmjs.org/three` / `curl -sI https://pypi.org/simple/fastapi/` | 均 HTTP 200 | env-probe.txt |
| 3 | `pnpm add three @dimforge/rapier3d-compat`（/tmp/aether-probe） | 成功，7.2s；three 0.187.0、rapier 0.21.0 | env-probe.txt |
| 4 | `node probe-rapier.mjs`（WASM init + 120 步物理） | 通过：204ms，小球静止 y=1.000 | docs/evidence/p0/probe-rapier.mjs |
| 5 | headless Chrome 渲染 Three.js 场景截图 | 通过：PBR 立方体+阴影+地面正确渲染（--enable-unsafe-swiftshader --use-angle=swiftshader；--use-gl=swiftshader 出空白帧） | docs/evidence/p0/three-webgl2-render.png、probe.html |
| 6 | `python3 -c "import sqlite3"` | 3.45.1 可用；fastapi 未安装（M0 装） | env-probe.txt |

未测（P0 不测，留待各 M）：Vite 构建时长、编辑器交互、后端 API、资产管线、导出。
