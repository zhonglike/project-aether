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

## 2026-12-03 — P0 联合审查：monorepo 脚手架实测

| # | 命令 | 结果 |
|---|---|---|
| 7 | `pnpm --version`（VM 替换后） | pnpm 丢失（与 AGENTS.md 记录一致）；`npm i -g pnpm` 13s 重装恢复 12.26.0——恢复路径实证有效 |
| 8 | `pnpm install`（11 包 workspace，115 个依赖包） | 首次 56s；node_modules 138M；esbuild 构建脚本被 pnpm 12 默认拦截，pnpm-workspace.yaml 加 `allowBuilds: {esbuild: true}` 后通过 |
| 9 | `pnpm --filter @aether/engine-core run typecheck` | tsc --noEmit 通过（严格模式含 noUncheckedIndexedAccess） |
| 10 | `vite --version` / `esbuild --version` | vite 6.4.6、esbuild 0.28.2 均可运行 |
| 11 | `python3 -m venv .venv && pip install fastapi uvicorn pydantic pytest httpx` | 26s；fastapi 0.165.0、pydantic 2.14.4；.venv 49M |
| 12 | `pnpm list -r --depth -1` | 11 个 workspace 包全部正确解析（含 workspace:* 内部依赖） |

## M0（2026-12-03）

- `pnpm --filter @aether/engine-core test`：74/74 通过（foundation 9、executor 33、store 22、cp-supplement 10）。CP-T01…T78 全部覆盖并通过。
- `pnpm --filter @aether/core-host test`：8/8 通过（真实进程锁/IPC 测试）。
- `services/backend/.venv/bin/python -m pytest tests/`：3/3 通过。
- `npx tsx tests/e2e-editor.mts`：12 断言全过（编辑器 store→后端→Core Host 全链路，含关闭重开）。
- 性能基线（docs/evidence/m0/perf-baseline.txt）：提交 p50 3.45ms / p95 6.08ms / max 26.7ms；1000 WAL 记录恢复 77ms；检查点后恢复 15ms；1000 实体序列化 8ms/反序列化 4ms/哈希 18ms。
- 截图：docs/evidence/m0/editor-skeleton.png。
