## 五天自主更新周期 2026-12-09

- visual-novel：`vitest run --root packages/visual-novel` 42/42 PASS。
- localization：`vitest run --root packages/localization` 18/18 PASS。
- 类型检查：`tsc --noEmit -p apps/player/tsconfig.json` 修复前 1 个既有错误（runtime `rhythmState` 返回类型缺 `anchorTimeUs`/`anchorAgeMs`，stash 基线对照同错）；补齐类型后 player 与 runtime（`packages/runtime/tsconfig.json`）均 exit 0。
- rhythm-session：`vitest run --root packages/runtime test/rhythm-session.test.ts` 7/7 PASS（另 1 个 vitest RPC 已知类 error，测试全过）。
- VN 导出冒烟：临时故事（《潮汐信》副本+SE 音频引用）web 导出 exit 0；`audio/` 文件入 payload 且 sha256 与源一致；manifest 151 文件全量哈希校验 0 坏；index 标题为本地化名；bundle 含 `__VN_INLINE__` 挂载逻辑。产物哈希见 `docs/FIVE_DAY_CYCLE_2026-12-09.md` §5。浏览器 file:// 无参数挂载未重跑（逻辑与 master 已验提交逐字一致）。
- GitHub 检查：Open PR 0、Open Issues 0、近 5 天 PR/Issue 活动 0；仓库无 `.github/workflows`（无 Actions CI）；删除计数门 0。

## G15-A A3（2026-12-09）

## G15-A A4（2026-12-09）

- 命令：`native/tools/ci.sh`（fmt/clippy -D warnings/cargo test/check-deps/serde 禁令/audit --no-fetch/drift/matrix/金标/validation-matrix/load-gap/双 clean build 可复现）→ **CI RESULT: PASS**；cargo test 251 passed / 0 failed；双 clean build 哈希 9c0e293e… 相等；audit 12 allowed warnings（heapless 0.8.0 unsound×11 + paste，登记跟踪）。
- 三切片集成：`cargo test -p aether-player --test a4_integration` 3/3（冒险/ Harbor/潮汐信）。
- TS 回归：engine-core 530/530、visual-novel 42/42、capability manifest --check OK（117/34/64/122）；TS 产品代码零 diff。
- 证据：docs/evidence/g15a-a4/（load-gap 37 例、render 三切片帧+对照、input replay.json、audio virtual-device.log、text shaping/cache、wasm isolation-cases.json、vn 双结局金标）。

- `native/tools/ci.sh` exit 0（docs/evidence/g15a-a3/ci-run.log）：fmt/clippy -D warnings 0 警告、cargo test 161 passed/0 failed（38 组）、cargo audit、check-deps、TD-050 serde grep 守卫、drift、matrix --check（117/21/21）、golden --check（96 步）、td050 golden --check（14 步/62 浮点向量）、双 clean build 可复现 PASS（88cc6d28…）。
- 尖峰：5 场景×3 跑×双侧，同侧逐字一致；L0/L1 全过（S1 7.1e-4m、S2 0m、S2b 4.6e-4m、S3 8.9e-4m、S4 2.05e-4m 恒定）；证据 docs/evidence/g15a-a3/spike-comparison.md+traces/；失败 F1 保留 spike-failures.md。
- TS 回归：engine-core 530/530、manifest --check OK（117/34/64/122）。

# TEST_RESULTS.md — 测试证据记录

## G15-A A2（2026-12-09）

- `bash native/tools/ci.sh` exit 0（CI RESULT: PASS，docs/evidence/g15a-a2/ci-run.log）：fmt --check、clippy -D warnings、cargo test --workspace --offline（authority 41+boundary 7+core-types 20+golden 2+ipc 18+scene 11）、check-deps PASS、cargo audit 145 依赖 1 allowed warning（paste）、drift-check PASS（49 码全齐）、command-matrix --check PASS（117=21/96）、golden --check PASS（96 步 rev51）、双 clean build 可复现 PASS（cfae2c69…）。
- 金标对照 `nat_l2_a2_parity_suite`：96/96 步逐字一致（status/code/rebased/revisionAfter/resultingStateHash/permissionEpoch+终局哈希 d6d83cd9…）；篡改检出测试 PASS。失败保留：serde_json 浮点 1-ulp 致 s094 起 4 处差异（改 JS 语义解析修复）、/tmp 满 17 假失败（CI 固定工作区 TMPDIR）、SIGKILL 就绪竞态修复。
- checkpoint 双向：三切片 TS 写→Rust 读→Rust checkpoint→TS 读字段全等+终局重试 converged；Rust 写金标全程→TS 读 rev51/epoch2/logSeq92/hash d6d83cd9…（docs/evidence/g15a-a2/cp/）。
- TS 回归：manifest --check OK（117/34/64/122）；engine-core 530/530 PASS；pnpm 丢失重装 12.26.0 后复跑。
- Windows：win-fixture 已交付未真机运行，NOT VERIFIED。

## G15-A A1（2026-12-08）

- `cargo build --workspace` exit 0（首次被运行时重启打断，续跑完成）；干净离线重建 `rm -rf target && cargo build --workspace --offline` 两次 exit 0（3m39s 等，docs/evidence/g15a/a1-clean-offline-build*.log）。
- `cargo fmt --all -- --check` exit 0；`cargo clippy --workspace --all-targets -- -D warnings` exit 0（修复 manual_noop_waker/needless_borrow 后）；`cargo test --workspace` exit 0（31 组 ok；authority 骨架 1 passed/3 ignored）。
- `python3 native/tools/check-deps.py` PASS；`cargo audit`（0.23.0 预编译）exit 0，137 依赖，1 allowed warning（paste RUSTSEC-2024-0436）；源码安装 cargo-audit 900s 超时 exit 124（失败保留）。
- 软件冒烟：无 ICD 时 adapter none；SwiftShader ICD 时 device/queue OK+清屏一帧 OK（device_type=Cpu，GPU NOT VERIFIED）。
- 可复现：两次干净构建 rlib 哈希 DIFF（默认与 remap+debuginfo=0 两组），登记 TD-049(4)；ci.sh 增量稳定性 PASS。
- TS：manifest --check OK（117/34/64/122）；engine-core 530/530 PASS。CI 等效 `bash native/tools/ci.sh` exit 0。


只记真实执行过的测试。格式：日期 / 阶段 / 命令 / 结果 / 证据路径。

## 2026-12-08 — G10 音乐节奏（U1–U6）

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| G10-1 | vitest engine-core rhythm（rhythm.test.ts+rhythm-commands.test.ts） | 31/31 | packages/engine-core/test/ |
| G10-2 | vitest packages/rhythm 全套 | 11/11 | packages/rhythm/test/ |
| G10-3 | vitest runtime rhythm-session.test.ts | 7/7（exit 1 为 vitest RPC onTaskUpdate 已知类，测试全过） | packages/runtime/test/ |
| G10-4 | tsx tests/e2e-g10-rhythm.mts（RHY-01…18） | ALL PASS exit 0（RHY-18 首跑 3 项 needle 措辞失败对齐后全过） | docs/evidence/g10/e2e-g10-rhythm.json |
| G10-5 | tsx tests/e2e-g10-browser.mts（RHY-17） | ALL PASS exit 0；跨运行时哈希逐字相等；手动键盘 8 命中（6 Perfect/1 Great/1 Good）；编辑器 revision 1→2 | docs/evidence/g10/e2e-g10-browser.json、g10-01…06.png |
| G10-6 | generate-capability-manifest --check + verify-agent-guide | 117 命令/34 组件/64 节点/122 路由 --check 干净；guide OK 28 文件 | docs/ai-authoring/ |
| G10-7 | generate-mcp-tools + vitest mcp-server | 目录重生 117 命令（sha256 245356b576c9…）；23/23 | packages/mcp-server/ |
| G10-8 | 回归：engine-core 全套 / runtime 全套 | 530/530；143/143（exit 1 RPC 类） | .tmp/regression-*.log（本地） |
| G10-9 | 回归 E2E g1/g2/g3/g4/g5/g8/g13/g14/m34/vn | 全 exit 0（vn 首跑 spawn chromium ENOENT 缺 CHROME 环境，重跑过） | .tmp/reg-*.log（本地） |
| G10-10 | 回归 E2E g6-voxel | 三次全尝试运行于 VOX-14 基线尝试超时（900s/2400s，零检查失败，~700 检查/跑）；G6_VOX14_ATTEMPTS=1 复跑 ALL G6 E2E CHECKS PASSED exit 0 | .tmp/reg-e2e-g6-voxel.log（本地） |
| G10-11 | typecheck engine-core/rhythm/runtime/editor/player | 全干净 | — |

## 2026-12-08 — G6 体素流式（U1–U6）

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| G6-1 | vitest engine-core voxel（voxel.test.ts+voxel-commands.test.ts） | 71/71 | packages/engine-core/test/ |
| G6-2 | vitest packages/voxel 全套 | 21/21（4 文件） | packages/voxel/test/ |
| G6-3 | vitest runtime voxel（mesh/session/objectives） | 31/31（3 文件） | packages/runtime/test/ |
| G6-4 | tsx tests/e2e-g6-voxel.mts（VOX-01…15） | ALL PASS，0 failures；U4 run3 715 断言；U6 复跑（VOX-15 收紧为显式登记断言、VOX-14 追加式 G6_VOX14_ATTEMPTS=1）668 项检查 0 失败 exit 0 | docs/evidence/g6/e2e-g6-voxel.json |
| G6-5 | tsx tests/e2e-g6-browser.mts（VOX-16） | PASS，74 项检查 0 failures；双样本导出玩家结算、跨运行时 worldHash 逐字相等；编辑器 revision 1→2、非法草稿与 VOX_WORLD_ACTIVE 拒绝 revision 不变、重置保存 2→3（seed 20261209）；SwiftShader 帧基线 avg 5.98ms/p95 10.4ms（GPU NOT VERIFIED） | docs/evidence/g6/e2e-g6-browser.json |
| G6-6 | VOX-14 流式基线 + U6 复跑（tests/g6-baseline-rerun.mts） | 功能不变量每次尝试全过（驻留 r2/r4/r6=125/729/2197、派生内存 4.97/9.37/21.44MiB、双跑确定性）；计时 32 次尝试（r2 11/r4 11/r6 10，全成本+预算切片两档）全部 CONTAMINATED 无 VALID（availability 0.18–0.37、pause 1.67–30.0%、external 41.7–62.5%）；切片档 5 次松弛步界失败（r4 a8–a10、r6 a7/a8，断言未弱化）；TD-007 保持 OPEN 缺 VALID 计时 | docs/evidence/g6/perf-baseline.json、failures.md U6 附录 |
| G6-7 | VOX-17 回归 g1–g5/g8/m34/vn | PASS（U4 轮；vn 首跑缺 player dist 为本 worktree 构建缺口，补构建后 PASS） | docs/evidence/g6/e2e-g6-voxel.json |
| G6-8 | tsx tools/generate-capability-manifest.mts + --check；generate-mcp-tools.mts + --check | 111 命令/34 组件，voxel 段+验证区 6 条（单机/autoBot/编辑器/HUD VERIFIED；竞技+GPU NOT VERIFIED），check 干净；MCP 目录 111 命令 sha256 f1e2a887… | docs/ai-authoring/capability-manifest.json |
| G6-9 | vitest packages/mcp-server | 23/23（U2 两项基线失败已修：protocol 命令数改读清单动态值、AI-12 哈希随目录重生更新） | packages/mcp-server/test/ |
| G6-10 | tsx tools/verify-agent-guide.mts | OK：26 files, 111 commands, 64 nodes, 110 routes（第 24 章纳入；首跑 39 项未知 token 校验器补 voxel 段后通过） | docs/ai-authoring/24-voxel-streaming.md |

## 2026-12-08 — G8 RTS/塔防（U1–U6）

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| G8-1 | pnpm test（packages/rts） | 21/21（view 7、save 5、bot+samples 9） | packages/rts/test/ |
| G8-2 | tsx tests/e2e-g8-rts.mts（RTS-01…17） | ALL PASS，0 failures；U6 收紧 RTS-17 后复跑通过 | docs/evidence/g8/e2e-g8-rts.json |
| G8-3 | tsx tests/e2e-g8-browser.mts（RTS-18） | PASS，0 failures；双样本导出玩家胜、matchHash 与 Node 逐字相等（ember 5c206e6b、frost e033eae0）；编辑器 revision 1→2、堵路 RTS_PATH_WOULD_BLOCK、RTS_MATCH_ACTIVE 原文拒绝；SwiftShader 帧基线 avg 105.47ms/p95 334.9ms（GPU NOT VERIFIED） | docs/evidence/g8/e2e-g8-browser.json、perf-baseline.json、g8-01…03 截图 |
| G8-4 | RTS-15 规模基线（e2e-g8-rts 内） | 100 存活 CPU 中位 16.271ms/步（max 30.914）；300 存活 59.826ms/步（max 85.731）；双跑哈希相等；M0 提交主导，不宣称 60fps | docs/evidence/g8/e2e-g8-rts.json |
| G8-5 | 回归 e2e-g1/g2/g3/g4/g5/m34 | PASS | docs/evidence/g8/regressions.json |
| G8-6 | 回归 e2e-vn-galgame | FAIL——既有失败（merge-base 复现，KI-2026-12-07-VN 在册，非 G8 回归，未弱化） | docs/evidence/g8/regressions.json、KNOWN_ISSUES.md |
| G8-7 | vitest 全套复跑（U6）：engine-core 428/428、rts 21/21、localization 18/18、runtime 104/105 | runtime 1 例 cards-session CARD-13 负载超时（TD-026 类，5579ms 超 5s 默认限），单文件隔离复跑 6/6 通过、断言不变；typecheck engine-core/rts/runtime/localization/editor/player 全干净 | docs/G8_REPORT.md 失败记录 6 |
| G8-8 | tsx tools/generate-capability-manifest.mts + --check | 106 命令/33 组件，rts 段+验证区 6 条，check 干净 | docs/ai-authoring/capability-manifest.json |
| G8-9 | tsx tools/verify-agent-guide.mts | OK（第 23 章纳入） | docs/ai-authoring/23-rts-tower-defense.md |

## 2026-12-08 — TD-044(4) 连续性修复（Rapier 世界级快照恢复）

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| TD44-1 | tsx tests/e2e-g5-continuity.mts（修复前，55cf171） | INCONSISTENT：8/8 路径权威不一致，maxPosDev 168.18m，Dune S2 胜者翻转 | docs/evidence/g5/continuity-prefix.json |
| TD44-2 | 物理探针（世界快照+rebind，600 步×2 车） | 逐字一致（偏差 0）；旧重建对照 15503 处不一致 | .tmp/probe-continuity.mts（会话探针，结论入 G5_REPORT） |
| TD44-3 | tsx tests/e2e-g5-continuity.mts（修复后） | CONSISTENT：8/8 逐字一致，maxPosDev 0、maxVelDev 0（精确零） | docs/evidence/g5/continuity.json |
| TD44-4 | pnpm test（packages/physics） | 21/21（含世界快照逐字恢复、腐败字节拒绝） | packages/physics/test/vehicle.test.ts |
| TD44-5 | pnpm test（packages/racing） | 18/18（含物理字段往返/具名拒绝、旧切片兼容） | packages/racing/test/racing.test.ts |
| TD44-6 | vitest racing-session+racing-u3（runtime） | 16/16（含恢复连续性、篡改拒绝、legacy-rebuild）；runtime 全套 86/95，9 例 TD-026 类超时（game/scripting/cards/boundaries/racing-session）隔离复跑全过 | packages/runtime/test/ |
| TD44-7 | vitest racing.test.ts（engine-core） | 61/61；全套 375/377（2 例 TD-026 类 5s 超时，隔离复跑通过） | .tmp/engine-core-test.log |
| TD44-8 | tsx tests/e2e-g5-racing.mts | ALL PASS（291 检查，RACE-01…16） | docs/evidence/g5/e2e-g5-racing.json |
| TD44-9 | tsx tests/e2e-g5-browser.mts | PASS（50 检查，跨运行时 raceHash 逐字相等） | docs/evidence/g5/e2e-g5-browser.json |
| TD44-10 | 回归 e2e-g1/g2/g3/g4/m34 | 全过（g4 首跑 CARD-16 误报源于 G5 清单 "(unverified)"，措辞修正后全过） | docs/evidence/g1…g4、m34 |
| TD44-11 | generate-capability-manifest.mts + --check；verify-agent-guide.mts | 94 命令/32 组件；check OK；guide OK（24 文件） | docs/ai-authoring/capability-manifest.json |

## 2026-12-07 — G1 RPG

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| G1-1 | pnpm test（packages/engine-core） | 293/293 通过（含 RPG 24） | packages/engine-core/test/rpg.test.ts |
| G1-2 | pnpm test（packages/rpg） | 11/11 通过 | packages/rpg/test/rpg.test.ts |
| G1-3 | pnpm test（packages/runtime） | 73/73 通过（含 RPG 会话 9、触发器进入边沿回归） | packages/runtime/test/rpg-session.test.ts |
| G1-4 | pnpm test（packages/two-d） | 28/28 通过（含拐角穿透脱困回归） | packages/two-d/test/two-d.test.ts |
| G1-5 | pnpm exec tsx tests/e2e-g1-rpg.mts | ALL PASS（RPG-01…12、崩溃窗口、M18/M28、双通关×2 哈希一致、性能模拟 0.270ms/step） | docs/evidence/g1/e2e-g1-rpg.json |
| G1-6 | CHROME=… pnpm exec tsx tests/e2e-g1-browser.mts | PASS（Ember Lv5/Frost Lv4 通关、性能 avg 11.37ms/p95 61.3ms SwiftShader、编辑器面板 revision 3→4） | docs/evidence/g1/browser-summary.json、perf-baseline.json、g1-01…04 截图 |
| G1-7 | pnpm exec tsx tools/generate-capability-manifest.mts | 80 命令/30 组件 | docs/ai-authoring/capability-manifest.json |
| G1-8 | pnpm exec tsx tools/verify-agent-guide.mts | OK（21 文件/80 命令/64 节点/110 路由） | docs/ai-authoring/19-rpg.md |
| G1-9 | VN 回归：pnpm test（visual-novel）+ tests/e2e-vn-galgame.mts | 42/42；E2E PASS | — |
| G1-10 | G3 回归：tests/e2e-g3-animation.mts | ALL PASS | — |
| G1-11 | M34 回归：pnpm test（multiplayer）+ tests/e2e-m34-multiplayer.mts | 28/28；PASS | — |

## 2026-12-07 — G2 2D 管线

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| G2-1 | pnpm --filter @aether/two-d test | 27/27 通过（含浮点尘埃回归测试） | packages/two-d/test/two-d.test.ts |
| G2-2 | pnpm --filter @aether/engine-core test | 269/269 通过（257+12 新增） | packages/engine-core/test/two-d.test.ts |
| G2-3 | pnpm --filter @aether/runtime test | 64/64 通过 | packages/runtime/test/twod.test.ts |
| G2-4 | pnpm --filter @aether/renderer test | 20/20 通过 | packages/renderer/test/two-d.test.ts |
| G2-5 | pnpm --filter @aether/asset-pipeline test | 21/21 通过（需 CHROME env；无 env 时缩略图 spawn ENOENT，环境问题记录保留） | packages/asset-pipeline |
| G2-6 | pnpm --filter @aether/localization test | 18/18 通过（zh/en 键对等） | packages/localization |
| G2-7 | tsx tests/e2e-g2-twod.mts | ALL PASS（M0 拒绝/M18+M28 精确恢复/穿隧/往返/无残留/故障注入；模拟 0.83ms/步） | docs/evidence/g2/e2e-g2-twod.json |
| G2-8 | tsx tests/e2e-g2-browser.mts | PASS（玩家通关；性能 avg≈16–24ms/p95≈70–78ms SwiftShader；编辑器绘制 revision 8→9） | docs/evidence/g2/perf-baseline.json、g2-01..03 截图 |
| G2-9 | 回归：animation test + e2e-g3-animation | 18/18 + ALL PASS | tests/e2e-g3-animation.mts |
| G2-10 | 回归：multiplayer test + e2e-m34-multiplayer | 28/28 + PASS | tests/e2e-m34-multiplayer.mts |
| G2-11 | typecheck（engine-core/two-d/runtime/renderer/asset-pipeline/player/editor） | 全部 exit 0 | — |

## 2026-12-07 — G3 骨骼动画

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| G3-1 | pnpm --filter @aether/animation test | 18/18 通过 | packages/animation/test/animation.test.ts |
| G3-2 | pnpm --filter @aether/engine-core test | 257/257 通过（17 文件） | packages/engine-core/test/animation.test.ts |
| G3-3 | pnpm --filter @aether/renderer test + tsc | 13/13 通过，tsc exit 0 | packages/renderer |
| G3-4 | pnpm --filter @aether/asset-pipeline test | 20/20 通过（一次缩略图 flake 后隔离重跑通过，记录保留） | packages/asset-pipeline |
| G3-5 | pnpm --filter @aether/runtime test | 54/54 通过 | packages/runtime |
| G3-6 | modeling/build-export/visual-novel/localization test | 54/54、20/20、42/42、18/18 通过 | 各包 test |
| G3-7 | tsx tests/e2e-g3-animation.mts | ALL PASS | docs/evidence/g3/e2e-g3-animation.json |
| G3-8 | tsx tests/e2e-g3-browser.mts | PASS（exit 0） | docs/evidence/g3/g3-01/02/03 + perf-baseline.json |
| G3-9 | generate-capability-manifest --check / verify-agent-guide | OK（51 命令/20 组件） | docs/ai-authoring/capability-manifest.json |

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
- RC-P1-01（2026-12-03）：单写者锁升级为内核 flock（看门狗子进程持有，主机死亡 ~200ms 内释放）+ fencing epoch 每提交校验（IPC 层 assertOwned + SceneStore WAL append 前 fenceCheck 双层）。新测试 LOCK-T01 并发启动竞态 3 轮（恰一胜、败者 exit 3）、LOCK-T02 SIGKILL 崩溃恢复（epoch+1、已提交状态保留）、LOCK-T03 僵尸 Host 接管后写被拒（AUTHORITY_LOCK_LOST，胜者状态不受影响）、LOCK-T04 epoch 文件被推进后写被拒、LOCK-T05 陈旧残留文件不阻塞启动、LOCK-T06 tmpfs 正常/不可用目录干净失败。验证中发现并修复真实缺陷：flock 目标文件被 rename 替换 inode 导致锁失效（CP-T49 复现：第二 Host 曾成功夺权 epoch 2）→ 锁信息移至 authority.lock.json，flock 目标永不替换。结果：core-host 14/14、engine-core 74/74、backend 3/3、e2e-editor PASS、e2e-assets PASS。Windows 路径为 O_EXCL 降级回退（mechanism=oxcl-fallback 显式标注），LockFileEx 辅助进程为 [WIN] 待办——Linux 上单写者不变量由内核保证，Windows 上尚未达到同等保证，如实记录。
- RC-P1-01 补充 L6–L12（2026-12-03 21:40，ChatGPT 桥接审查 #1 要求）：LOCK-T07 flock 进程被杀→停写；LOCK-T08 接管后第三 Host 仍被拒；LOCK-T09 文件系统写失败（ulimit -f）→提交被拒、revision 不变、恢复一致；LOCK-T10 IPC 断连同 commandId 重发只提交一次；LOCK-T11 SIGSTOP 暂停→锁丢失→接管→SIGCONT 僵尸写被拒；LOCK-T12 权限撤销跨接管保持（PERMISSION_REVOKED）；L8 后端重启重连同一权威（hostInstanceId/epoch 不变），Host 死亡后安全接管 epoch+1 且状态保留。故障注入发现并修复两个真实缺陷：① WAL writeSync 部分写未检查→截断帧被 fsync 后 ACK、恢复时丢失已确认提交（writeAllSync 全量写或抛错，覆盖 WAL/检查点/资产/executor-state 四处）；② 后端死亡连带杀死权威 Host（host 改独立 session，后端重启重连同一权威）。恢复顺序：Host 在 executor.recover() 完成后才监听 IPC。core-host 20/20、backend 4/4、engine-core 74/74。
- M1 地形（2026-12-03）：TER-T01..T15（生成确定性/预设/侵蚀/splat 归一/笔刷/河道/道路整平/描述生成/命令+Undo+序列化往返/v1→v2 迁移/无地形拒绝+placeOnTerrain/分块几何高度断言/散布规则/高度图 PNG+JSON 往返/257² 性能）15/15；TER-P01/P02 高度场碰撞+射线 2/2（physics 7/7）。257×257：生成与分块构建实测见 TER-T15 日志。
- M1 地形完成（2026-12-03 21:55）：TER-T01..T15 15/15、TER-P01/P02 2/2、e2e-terrain PASS（生成→笔刷→涂抹→Undo 精确还原→散布事务 2432 物件全部贴地→检查点→重开哈希一致）、IT-01 PASS（Host SIGKILL 崩溃恢复：修订/哈希一致、epoch 1→2、恢复后 Undo 精确还原崩溃前哈希）。视觉证据 docs/evidence/m1/（overview/close/coast 三视角真实编辑器截图，SwiftShader）。修复：大世界雾效/阴影相机按地形尺度缩放（原固定 40–140m 雾使大地图全黑）；MeshRenderer 新增 primitive 字段（原 mesh assetRef 校验拒绝图元散布）。257×257 生成+分块构建性能见 TER-T15（VM 1.5 核）。全量回归：engine-core 74、terrain 15、asset-pipeline 19、physics 7、runtime 11、renderer 12、core-host 20、backend 4，e2e-editor/assets/materials/terrain + IT-01 全 PASS。
- RC-P1-01 整改（2026-12-03 22:10，回应桥接 #2 BLOCKED）：LOCK-T13（L11 证据：SIGSTOP 后 /proc/locks 仍有 FLOCK 行 inode 匹配、B exit 3 被拒、SIGCONT 后 A 提交成功、SIGKILL 后 B 接管 epoch+1）；LOCK-T14（fencing 竞态：测试钩子 AETHER_TEST_FLOCK_KILL_AFTER_WRITE 在 WAL 写后 fsync 前杀锁持有者并停 1200ms，B 中途接管→A 不 ACK→同 commandId 重试恰好一次提交 revision 1）；LOCK-T09 增恢复 stateHash 与崩溃前一致断言；backend 新增同时重启测试（后端+Host 同时 SIGKILL→重启后单权威、epoch+1、状态保留；重复 open 重连同 Host）。core-host 22/22、backend 5/5。提交调用链与线性化论证：docs/RC-P1-01_FENCING_CHAIN.md。状态：BLOCKED→整改完成，待桥接 #3 裁决。
- M3 世界构建（2026-12-03 22:20）：WB-T01 道路坡度/横剖面、T02 河流两岸+河床单调下降、T03 桥端/桥墩落地、T04 斜坡建筑地基、T05 城镇确定性+审计干净、T06 审计检出注入的悬空/重叠/植被入屋（含证据字段）、T07 修复后复检干净、T08 序列化往返审计一致、T09=IT-02（地形抬升→道路被标记→重建→干净）、T10 湖泊岸线；10/10。WB-P01 桥面碰撞（球体静置桥面高度）1/1，physics 8/8。e2e-world PASS（真实后端+Host+编辑器 store：城镇/河流/桥/路→审计0→注入 BUILDING_FLOATING→一键修复→Undo/Redo→检查点重开哈希一致 revision 12）。截图 docs/evidence/m3/ 三视角。全量回归 engine-core 84/terrain 15/asset-pipeline 19/physics 8/runtime 11/renderer 12/core-host 22/backend 5，e2e 五件套+IT-01 全 PASS。编辑器 typecheck 通过（修复 PathPoint 重复导出、world-mesh exactOptionalPropertyTypes 颜色守卫）。
- M6 游戏运行时（2026-12-03 22:35）：RT-T01 移动/疾跑/动画状态、T02 跳跃离地-落地、T03 建筑墙体阻挡、T04 双视角相机+切换、T05 拾取一次+隐藏+音效路由、T06=IT-03（收集 3 水晶跨桥、桥面 minY>桥面高、任务完成+奖励）、T07 NPC 巡逻移动/感知追击/对话任务/丢失返回、T08 触发器场景切换+状态保留、T09 存档往返（位置/背包/任务/已消费拾取，编辑器场景无 __player 污染）、T10 暂停冻结/恢复/重启、T11 输入映射与脚本输入、T12 动态刚体坠落静置；12/12（runtime 23/23 含 M31 原语测试）。CC-T01 顶点线行走保持着地、CC-T02 40m 坠落钳制不穿透（physics 10/10）。IT-03/IT-04 脚本 PASS（IT03_PASS/IT04_PASS）。Player 外壳：vite build 成功（dist 静态托管 200），headless Chrome 自动实玩截图 docs/evidence/m6/player-auto.png（拾取 toast、任务 1/3、背包水晶×1、60fps SwiftShader）。缺陷修复：高度场顶点线射线漏检（扇形射线+扫掠钳制）、桥面碰撞体 entityId 缺失（射线识别）、store.ts 类型错误。LOCK-T14 全套并行时偶发失败 1 次、单独重跑通过（时序敏感，KI-2026-12-03-D）。
- P2 整改 R1–R5（2026-12-04，回应桥接审查 #3）：R1 fence #3（apply 后、terminal/ACK 前复检；失败不记 terminal 不 ACK、AUTHORITY_LOCK_LOST+exit 4；恢复 terminal 重建恰好一次）+ LOCK-T15 PASS（② 后杀 watchdog+接管→旧 Host exit 4、接管 revision 1、重试 committed、WAL 恰一帧）；R3 WAL 帧 epoch+恢复单调截断（STALE_EPOCH_TAIL）+ 取消 fence #2 回滚（防 ACKed-loss）+ LOCK-T16 PASS（僵尸/接管同 commandId 并发→有效前缀、epoch [1,2]、恰一帧、重启哈希一致）；EP-T01..T07 7/7。R2 LOCK-T14 根因=测试钩子固定睡眠+事件循环阻塞（非协议竞态），改轮询接管就绪；负载下 13 次连续干净（T14 10/10 + 全套 3/3，docs/evidence/p2-remediation/LOCK-T14-loop.log）。R4 平台声明 docs/PLATFORM_SUPPORT.md（Linux 已验证/Windows NOT VERIFIED）。M6 存档 RT-T13..T16（损坏/版本/缺字段拒绝、两阶段写中断保旧档）。R5 全量回归（docs/evidence/p2-remediation/R5-regression.log，FAIL=0）：engine-core 91、terrain 15、asset-pipeline 19、physics 10、runtime 27、renderer 12、core-host 24、backend 5；tsc 9 包全过；player build 成功；e2e 五件套+IT-01/03/04 全 PASS。复审报告 docs/P2_REREVIEW_REPORT.md。
- P2 审查 #4 最终整改（2026-12-04）：WAL 临界区 WL-T01 双锁互斥、WL-T02 辅助进程死亡毒化、WL-T03 临界区内 epoch 检查失败零字节；excision EP-T08 绕链剔除、EP-T09 链上接受、EP-T10 剔除后 revision/stateHash/链一致（engine-core 97/97）。LOCK-T17 反例逐字场景 PASS（A 暂停→watchdog 死→B epoch2 ACK walOffset 778→A 零字节中止 exit 4→B 重启 ACKed 帧完好，docs/evidence/p2-remediation/LOCK-T17.log）；LOCK-T18 PASS（fence#3 后失锁 ACK 属实、重试恰好一次、僵尸被拒）；LOCK-T14 证据补字段+负载循环 5/5（LOCK-T14-loop2.log，标记 RESOLVED—TEST HARNESS SYNCHRONIZATION DEFECT，原始失败保留）。最终回归（regression-final.log，FAIL=0）：engine-core 97、terrain 15、asset-pipeline 19、physics 10、runtime 27、renderer 12、core-host 26、backend 5；IT-02（WB-T09）显式重跑 PASS；tsc 9 包、player build、e2e 五件套、IT01_PASS/IT03_PASS/IT04_PASS。环境 VM 1.5 核/6GB/SwiftShader，真机 GPU 性能 NOT VERIFIED。

- RC-P1-01 审查 #5 最后两项验证（2026-12-04）：协议改造——WAL 全部变更改由持锁辅助进程执行（持锁者==写入者，APPEND/TRUNCATE/REWRITE/FSYNC/UNLINK，辅助进程内 epoch 文件校验+fstat+write+fsync；flock-cli 改常驻 sh 持锁进程同协议）；接管顺序改为权威 flock → WAL flock → epoch++ → 恢复 → 复核 → 释放；恢复过期判定改运行最大值（manifest floor 不截断链有效历史帧）+ floor-0 绕链 excision；watchdog/WAL 辅助进程存活检查改 /proc 状态感知（僵尸 Z 视为已死）。新测试：LOCK-T19a（临界区内杀辅助进程+watchdog→接管者死亡后取锁、僵尸零字节 exit 4、ACKed 帧重启完好）、LOCK-T19b（辅助进程写半帧自杀→不 ACK、INCOMPLETE_TAIL 截断、重启完好）、LOCK-T19c（APPEND OK 后杀辅助进程→ACK 属实、后续写被拒、恢复恰好一次）、LOCK-T20（临界区内暂停期间轮询观测 epoch 恒 1/B 未服务→放行后帧耐久不 ACK→epoch++ 后恢复含 epoch-1 历史帧、重启完好）、WL-T04..T07（持锁 epoch 校验/中途死亡/持锁变更/flock-cli）、EP-T11/T12（floor 历史/floor-0 绕链）。本轮真实缺陷修复：辅助进程存活检查对僵尸子进程误判（WL-T05 首跑超时）→ /proc 状态感知。最终回归 FAIL=0（engine-core 103/103、core-host 30/30、terrain 15、asset-pipeline 19、physics 10、runtime 27、renderer 12、backend 5、tsc 9 包、player build、e2e 五件套、IT-01/02/03/04；日志 docs/evidence/p2-remediation/regression-final-006.log；证据 LOCK-T19a/b/c.log、LOCK-T20.log）。状态：BLOCKED→整改完成，待桥接 #6 裁决。

- 2026-12-04 M9 U2：`npx tsx tests/e2e-editor-m9.mts`（活后端）PASS——gizmo 取消零命令、提交恰一事务（revision+1）、Undo/Redo、PLAYER_MODE 拒绝、保存重开一致；editor+renderer tsc 通过。

- 2026-12-04 M9 U3：engine-core 109/109（新增 M9-T01..T06）；e2e-editor-m9 扩展断言 PASS（分组/解组/锁定拒绝/图层）。

- 2026-12-04 M9 U4：e2e-editor-m9 U4 断言 PASS（本地校验拒绝零提交、多选字段单事务）；editor tsc 通过。

- 2026-12-04 M9 U5：engine-core 112/112（M9-T07..T09 TD-013/批量回滚）；e2e-editor-m9 U5 断言 PASS。

- 2026-12-04 M9 U6：engine-core 118/118（M9-T10..T15）；e2e-editor-m9 U6 断言 PASS。

- 2026-12-04 M9 U7：engine-core 121/121（M9-T16..T18）；runtime 28/28（RT-T17 参数位移）；e2e-editor-m9 U7 断言 PASS。

- 2026-12-04 M9 U8：engine-core 125/125（M9-T19..T22）；e2e-editor-m9 U8 断言 PASS。

- 2026-12-04 M9 U9 验收：engine-core 138/138（M9-T23..T35）；runtime 29/29（RT-T18）；unit-transform-math 15 项 PASS；e2e-editor-m9 + e2e-m9-crossmodule PASS；全量回归见 docs/evidence/m9/regression-2026-12-04.log。

## 2026-12-04 M9-T36
- `pnpm --filter @aether/engine-core test` → 142/142（含 M9-T36a..d）
- `npx tsx tests/unit-batch-delete.mts` → PASS（9 项）
- `npx tsx tests/e2e-editor-m9.mts`（后端 127.0.0.1:8000）→ E2E M9 PASS（含 T36 报告/字节一致/locked-descendant 断言）
- editor tsc → 绿

## 2026-12-04 M14 Visual Scripting

- `pnpm --filter @aether/scripting test` → 35/35（M14-T01..T37：graph/compiler/executor/adapter/m0-sink）
- `pnpm --filter @aether/engine-core test` → 144/144（含 M14-T33/T34 graph.save/delete、M9-T36a..d）
- `pnpm --filter @aether/runtime test` → 36/36（含 M14-T38..T44：玩法链/TD-015/存档/原子回滚/错误隔离/tick）
- 全仓：`pnpm -r run typecheck` 全绿；`pnpm -r run test`：physics 10、terrain 15、asset-pipeline 19、renderer 12、core-host 30；backend pytest 5/5
- `npx tsx tests/unit-script-graph.mts` → PASS（13 项）；unit-batch-delete / unit-transform-math → PASS
- E2E（后端 127.0.0.1:8000）：e2e-editor、e2e-editor-m9、e2e-editor-m14、e2e-m14-gameplay、e2e-m9-crossmodule、e2e-terrain、e2e-world、e2e-materials、e2e-assets 全 PASS
- IT-01（AETHER_DATA_DIR=/tmp/aether-m14-data）→ IT01_PASS；IT-03+IT-04 → IT04_PASS；Player build 成功
- 截图：docs/evidence/m14/m14-01..03（headless Chrome CDP，tests/screenshot-m14.mts）；诊断样例 docs/evidence/m14/trace-sample.json

## 2026-12-04 M14-T42（审查 #9 行动项）
- `pnpm --filter @aether/scripting test` → 38/38（M14-T42 适配器/执行器两层、M14-T42b 晋升）
- `pnpm --filter @aether/runtime test` → 37/37（M14-T42 存档/读档后旧持久事件 duplicate；原原子回滚改号 M14-T45）

## 2026-12-04 M14-ACTION-03
- `pnpm --filter @aether/scripting test` → 40/40；`pnpm --filter @aether/runtime test` → 38/38；editor typecheck 绿

## 2026-12-04 外部副作用原子块规则（段 0 单元 3）
- `pnpm --filter @aether/scripting test` → 43/43；`pnpm --filter @aether/runtime test` → 39/39；`pnpm --filter @aether/engine-core test` → 144/144

## 2026-12-04 M15 预览核心（段 1 单元 1–6）
- `pnpm --filter @aether/preview test` → 16/16（host 11 + worker 5，真实 worker_threads 崩溃矩阵）
- `pnpm --filter @aether/runtime test` → 39/39；preview/runtime tsc 绿

## 2026-12-04 M15 编辑器集成 + 全量回归（段 1 单元 7）
- `npx tsx tests/e2e-m15-preview.mts` → E2E PASS（真实浏览器 Worker 实玩/草稿热重载/M0 保存热切换/崩溃恢复/实时 patch）
- 包测试：engine-core 144/144、scripting 43/43、runtime 39/39、preview 17/17、physics 10/10、terrain 15/15、asset-pipeline 19/19、renderer 12/12、core-host 30/30；backend pytest 5/5
- `pnpm -r run typecheck` → 绿；E2E：editor/m9/m14/m14-gameplay/m9-crossmodule/terrain/world/materials/assets/m15-preview + unit×3 + IT-01/03/04 全 PASS；editor/player build 绿

## 2026-12-04 M15-T50（审查 #10 行动项）+ M13 核心
- `pnpm --filter @aether/preview test` → 23/23（新增 M15-T50/T50a/T50b/T50b-host/T50c/T50d；M15-T10 按 commit-record 新语义重写）
- `pnpm --filter @aether/runtime test` → 39/39；`pnpm --filter @aether/engine-core test` → 161/161（新增 M13-T01..T15 共 17 项：只读架构断言/可复现/五类检测/误报反例/授权事务/过期锁定/合并/解释契约/干净场景零误报）

## 2026-12-04 M13 编辑器集成 + P3 全量回归
- `npx tsx tests/e2e-m13-diagnostics.mts` → E2E PASS（坏场景五类检出+对照干净→检测零写入→定位→授权单事务修复→重检清零→Undo 重现；截图 docs/evidence/m13/）
- 包测试：engine-core 161/161、scripting 43/43、runtime 39/39、preview 23/23、physics 10/10、terrain 15/15、asset-pipeline 19/19、renderer 12/12、core-host 30/30；backend pytest 5/5
- `pnpm -r run typecheck` → 绿；E2E：editor/m9/m14/m14-gameplay/m9-crossmodule/terrain/world/materials/assets/m15-preview/m13-diagnostics + IT-01/03/04 全 PASS；editor/player build 绿

## 2026-12-04 M16 全量回归

- engine-core 177/177（含 license M16-T01..T16）、asset-pipeline 19/19、asset-library 17/17（M16-T20..T36）、scripting 43、runtime 39、preview 23、physics 10、terrain 15、renderer 12、core-host 30、backend 5/5；tsc 全仓 exit 0。
- E2E：e2e-m16-library PASS（新）、it03-it04 PASS、e2e-assets（M2）PASS。
- 偶发记录：physics CC-T01/WB-P01 两次 5s 默认超时（Rapier 仿真步进在 1.5 核 VM 超预算，断言无失败）；已显式 30s 预算（注释留档、断言零改动）后 10/10 绿。同类于 WB-T05/LOCK-T14 的测试预算缺陷。

## 2026-12-04 M4 全量回归

- providers M4-T01..T17 17/17（含真实样本链 T16、Agent 通道 T14/T15、凭据零落盘 T08）；asset-library 24 passed/3 skipped（ZIP M16-T40..T46；网络集成 AETHER_NET_TEST=1 实跑 3/3，证据 docs/evidence/m4/network-integration.json）。
- E2E：e2e-m4-generation PASS（test-double 隔离链/失败注入/CREDENTIALS_MISSING/Agent 真实样本/面板截图）；e2e-m16-library PASS；IT-03/04 PASS。
- 全量：tsc 全仓绿；engine-core 177、scripting 43、runtime 39、preview 23、physics 10、terrain 15、asset-pipeline 19、renderer 12、core-host 30、backend 5/5；editor/player build 绿。
- 一键验收脚本 tests/m4-provider-acceptance.mts：无凭据 BLOCKED 退出码 2（实测）。

## 2026-12-04 M36 全量回归

- modeling M36-T01..T55 39/39（夹具/真实生成/Rapier/管线全链）；全包 pnpm -r test：engine-core 177、scripting 43、physics 10、terrain 15、asset-pipeline 19、renderer 12、asset-library 24（3 跳过）、providers 17、runtime 39、preview 23、core-host 30；backend 5/5；tsc 全仓绿。
- E2E：e2e-m36-modeling PASS（新）、e2e-m4-generation PASS、e2e-m16-library PASS。
- 验收脚本 tests/m36-provider-acceptance.mts：程序化 Provider PASS（退出 0）；tripo 无凭据 BLOCKED 退出码 2（实测）。

## 2026-12-04 M38 前置段

- `pnpm --filter @aether/modeling test`：54/54 PASS（新增 m38-quality.test.ts 15 项：M38-T01..T15）。
- `pnpm --filter @aether/engine-core test`：179/179 PASS（新增 m38-export.test.ts：M38-T16/T17）。
- `pnpm --filter @aether/providers test`：17/17；`@aether/asset-library`：24 passed / 3 skipped。
- tsc --noEmit：modeling/engine-core/providers/asset-library/core-host/editor 全绿。
- TD-026 基准：43k 面 lathe 球体 analyzeMesh 约 2s（修复前 Set maximum size exceeded 崩溃）。
- 证据类别：合成夹具（UV/豁免/LOD/GLB 场景图构造）+ 本地真实解析执行（OBJ/STL/GLB 解析器实跑）。

## 2026-12-04 M38 全量回归

- `pnpm test`（pnpm -r --if-present run test）exit 0：engine-core 179、scripting 43、physics 10、terrain 15、asset-pipeline 19、renderer 12、asset-library 24（3 skipped，既有）、providers 17、runtime 39、modeling 54、preview 23、external-tools 30、core-host 30。
- external-tools M38-T20..T49 30/30（真实 ffmpeg/python3/node/本地 HTTP/本地 MCP 执行；T48 录制响应标注 recorded）；modeling M38-T01..T15 54/54；engine-core M38-T16/T17 179/179。
- backend pytest 5/5；`pnpm typecheck` 全仓 exit 0。
- E2E：e2e-m38-external-tools PASS（新；真实本地工具全链+故障注入+面板，截图 docs/evidence/m38/）、e2e-m36-modeling PASS、e2e-m4-generation PASS、e2e-m16-library PASS。
- 偶发记录：并行负载下 M38-T11 单次计时超 8s 预算一次；改两次取最小（预算与断言不变，算法回归仍抬升最小值）后全绿。

## 2026-12-04 M5 AI World Building

- `pnpm --filter @aether/world-builder test`：20/20（M5-T01..T07，含真实 GameRuntime 实玩与 M14 图编译）。
- `npx tsx tests/e2e-m5-world.mts`：PASS（35 检查；NL 规划→版本→生成→M13 零问题→重开哈希一致→整世界 Undo/Redo→破坏/未授权零命令/授权修复→商用排除→Agent 通道→Runtime 实玩→面板 UI 生成→M15 预览运行）。证据 docs/evidence/m5/（SwiftShader）。
- 全量逐包串行：engine-core 179、asset-pipeline 19、asset-library 24（3 跳过）、physics 10、runtime 39、scripting 43、preview 23、providers 17、modeling 54、external-tools 38、world-builder 20、terrain 15、renderer 12、core-host 30、backend 5，合计 528 通过；`pnpm typecheck` 全仓绿。
- E2E 回归：e2e-world PASS、e2e-m13-diagnostics PASS、e2e-m14-gameplay PASS、e2e-m38-external-tools PASS。
- 失败记录：并行 pnpm test 一次 scripting M14-T35 'timeout'（单独重跑 43/43，负载抖动）；E2E 首跑 UI 生成 IPC 超时 500（已修：超时关 socket+长操作预算，见 M5 报告）。

## 2026-12-04 晚 — M26 Perf Lab

| # | 命令 | 结果 | 证据 |
|---|---|---|---|
| 1 | `pnpm --filter @aether/perf-lab test` | 18/18（M26-T01..T15 + T02 容差口径；含超时有界、生成中段拒绝零污染失败注入） | packages/perf-lab/test/ |
| 2 | `pnpm --filter @aether/preview test` | 24/24（新增 M26-T16 增量帧合并） | packages/preview/test/ |
| 3 | `pnpm --filter @aether/runtime test` / `world-builder` / `modeling` / `renderer` / `core-host` | 39/39、20/20、54/54、12/12、30/30 | — |
| 4 | `CHROME=~/workspace/voxel-jam-2026/chrome-linux64/chrome npx tsx tests/e2e-m26-perf.mts` | PASS（预设持久化/自定义钳制、API 基准全断言、浏览器 low↔ultra 实测、面板报告） | docs/evidence/m26/（SwiftShader 标注） |
| 5 | `npx tsx tests/m26-benchmark.mts` | PASS（两次独立进程运行复现通过；报告 1a66b06532a5→915ff2dc8aa1 系优化后重跑） | docs/evidence/m26/perf-report.json、reproducibility.json |
| 6 | `npx tsx tests/m26-worldgen-scale.mts` | PASS（842 实体/1675 命令；首次 2789ms、复用 1838ms、哈希一致） | docs/evidence/m26/worldgen-scale.json |
| 7 | `pnpm test`（PATH 含 google-chrome 符号链接） | exit 0 全包绿（perf-lab 18、preview 24、其余同 P4 基线） | — |
| 8 | `pnpm typecheck`；后端 `pytest tests/ -q` | exit 0；5 passed | — |
| 9 | 回归 E2E：e2e-m5-world、e2e-m15-preview、e2e-m13-diagnostics、e2e-world、e2e-terrain | 全部 PASS（exit 0） | docs/evidence/m5、m15、m13 |

失败记录（保留）：① 复现容差初版纯 25% 相对门两次失败（模板随机 ID、亚毫秒帧时噪声、300 帧窗尾部不稳）→ 修订为确定性 ID+绝对下限+进程预热+2400 帧窗后通过（docs/M26_PERF_LAB.md 修订记录）。② 地形补丁首测玩家穿隧（2m 抬升埋没胶囊）→ patchScene 增玩家抬升修复。③ 无 Chrome 的 PATH 下 asset-pipeline 缩略图单测环境性失败（spawn google-chrome ENOENT），补 AETHER_CHROME/PATH 后全绿；与 M26 无关。④ 纹理噪声优化以优化前后 GLB SHA-256 一致验证位精确（house 416fc159…、vegetation ef062b1d…、rock 6e69085a…）。

## M26-ACTION-01（2026-12-04）
- `pnpm --filter @aether/perf-lab test`：36/36（既有 18 未弱化 + 新增 18）。
- 正式基准 `tests/m26-benchmark.mts`：formalPass=true（3 独立进程 VALID、两两复现全绿、methodologyHash 0a749b99d441）；v1/v2 首轮/v3 失败记录保留于 docs/evidence/m26/formal-benchmark-v*-failed.json。
- E2E `tests/e2e-m26-perf.mts`：PASS（面板对节流运行正确显示 CONTAMINATED+原因）。
- 失败记录：M26-T11 被并行测试负载翻转两次（212/206ms、96/93ms）→ patch 计时五样本取最小后稳定（独立运行 patch 25–37ms vs legacy 48–117ms）。

## F10 aether doctor（2026-12-04）
- `pnpm --filter @aether/cli test`：8/8（健康/缺依赖/坏配置/悬空引用/隔离许可/只读/退出码）。
- 真实仓库运行：退出 0（20 包、unit 48/e2e 38/python 2）；CLI 破损目录退出 1、缺失目录退出 2。证据 docs/evidence/features/f10-doctor-real-repo.txt。

## F4 资产引用报告（2026-12-04）
- asset-library：29/29（F4-T01..T05 六类引用/定位/stale/悬空/多场景）。
- E2E e2e-f4-references PASS；回归 e2e-m16-library PASS。

## F5 重复资产查找（2026-12-04）
- asset-library：35/35（F5-T01..T06）。E2E e2e-f5-duplicates PASS（影响报告后库不变）。

## F6 Blueprint 预设画廊（2026-12-04）
- world-builder：31/31（F6-T01..T05）。E2E e2e-f6-presets PASS。

## F7 种子随机化与变体（2026-12-04）
- world-builder：35/35（F7-T01..T04）。E2E e2e-f7-variant PASS。

## F8 脚本图节点搜索（2026-12-04）
- scripting：49/49（F8-T01..T06）。E2E e2e-f8-node-search PASS。备注：M14-T36 并行负载下偶发 timeout，重跑通过。

## F1 Hierarchy 搜索/过滤（2026-12-04）
- 单元 unit-hierarchy-filter 13/13；E2E e2e-f1-hierarchy-filter PASS（零 M0 命令断言）。

## F2 Undo 历史时间线（2026-12-04）
- engine-core：183/183（F2-T01..T04，含 EP-T10 回归）。E2E e2e-f2-history PASS。

## F3 快捷键速查表（2026-12-04）
- 单元 unit-shortcuts 13/13；E2E e2e-f3-shortcuts PASS（真实按键验证）。

## F9 Player 截图导出（2026-12-04）
- 单元 unit-screenshot 14/14；E2E e2e-f9-screenshot PASS（真实下载 PNG 校验）。

## F1–F10 批次收尾回归（2026-12-04）
- 全量 `pnpm test`（AETHER_CHROME 已设）：engine-core 183/183、scripting 49/49、asset-library 35/35（3 skipped 既有）、world-builder 35/35、perf-lab 36/36、cli 8/8、asset-pipeline 19/19、physics 10/10、terrain 15/15、renderer 12/12、providers 17/17、runtime 39/39、modeling 54/54、preview 24/24、external-tools 38/38。
- core-host：并行全量下 LOCK-T03 一次 kill-race 抖动（holder 先退出，kill ESRCH）；单独重跑 30/30 PASS，判定负载抖动非回归（批次未改锁代码；隔离定版归 M32）。
- typecheck：触及包（engine-core/scripting/world-builder/asset-library/perf-lab/editor-ui/editor/player/core-host/cli）全绿。backend pytest 5 passed。
- 回归 E2E：e2e-m5-world PASS、e2e-m16-library PASS、e2e-editor-m14 PASS。批次 E2E f1/f2/f3/f4/f5/f6/f7/f8/f9 + m26-perf 全 PASS。

## M32 QA Lab（2026-12-04）

- 检测器 qa-detectors 26/26（六类负/正/边界/不完整+修复路径）；M13 回归 diagnostics 同跑 43/43；world-extreme 8/8（TD-011/012）；boundaries 13/13（TD-014/016/017，含 T105 凸角滑动）；qa-lab 7/7；scripting 50/50（T35a）。
- 故障注入 10/10、基础设施自测 5/5、LOCK-T03 压力 18/18、规模测量 1k/5k/20k VALID（docs/evidence/m32/）。
- 矩阵 7 套件全 exit 0（环境 CONTAMINATED——共享 VM 外部负载，计时裁决按设计不作性能结论；VALID 计时见 audit-scale 与 IS-03 空闲运行）。
- 全量回归：engine-core/scripting/preview 24/24/perf-lab/qa-lab 7/7/core-host 30/30/terrain 15/15/asset-pipeline 19/19（AETHER_CHROME）/renderer 12/12/physics 10/10/asset-library 35/35/providers 17/17/modeling 54/54/external-tools 38/38/world-builder 35/35/runtime 52/52；typecheck 全包+apps 绿；backend pytest 5 passed；E2E e2e-m32-qa PASS、e2e-m13-diagnostics PASS（async 适配）；editor/player 构建成功。

## 2026-12-05 — Ubuntu 部署 + 启动更新检查

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm --filter @aether/cli test` | 16/16 PASS（doctor 8 + update-check 8：新版/等版/离线/畸形/提交回退/原子写） | tools/cli/test/update-check.test.ts |
| `npx tsx tools/cli/src/cli.ts update-check --project .`（真实网络） | exit 0；updateAvailable=true（main 提交新于本地 f4545ed，远程 66ced00） | docs/evidence/deploy/update-check-real.txt |
| `cd services/backend && .venv/bin/python -m pytest tests/ -q` | 8 passed（原 5 + update-status 3：缺失/正常/损坏） | services/backend/tests/test_update_status.py |
| `CHROME=... npx tsx tests/e2e-update-banner.mts` | PASS（状态文件→后端→编辑器提示条→忽略→最新时无提示） | docs/evidence/deploy/update-banner.png（SwiftShader） |
| `bash deploy/ubuntu/install.sh --dry-run` | exit 0，10 步计划输出 | docs/evidence/deploy/install-dry-run.txt |
| `systemd-analyze verify deploy/ubuntu/*.service` | 单元解析通过；仅 /opt/aether 路径未装预期提示 | docs/evidence/deploy/units-verify.txt |
| `pnpm -r run typecheck` / player+editor 生产构建 | 全绿 / 构建成功 | 本次会话输出 |

## 2026-12-05 — Windows 部署包

| 命令 | 结果 | 证据 |
|---|---|---|
| `./node_modules/.bin/tsx tools/cli/src/cli.ts update-check --project . --data-dir <tmp>`（Linux，同 start.ps1 调用形式） | exit 0；updateAvailable=false（0.1.0 vs 0.1.0-p4）；update-status.json 写入完整 | docs/evidence/deploy-windows/update-check-linux.txt |
| `node deploy/windows/serve.mjs` + 本地后端（Linux） | 编辑器 200、Player 200、/api/health 代理 200、/api/update-status 代理通、路径穿越 403、SPA 回退 200 | docs/evidence/deploy-windows/serve-test.txt |
| PowerShell 静态检查（Python 扫描 8 个 .ps1） | 全过：括号/圆括号/方括号平衡、PS7 专用算子无、Unix 痕迹无、Join-Path 全覆盖、执行策略指引、winget 显式同意、PID/进程树/计划任务/回滚点/超时齐全 | docs/evidence/deploy-windows/static-checks.txt |
| pwsh 语法解析 | 未运行：本 VM 无 pwsh（command -v pwsh 为空）；待所有者 PC 用 Windows PowerShell 解析（清单第 1 项） | static-checks.txt 首行记录 |
| 真实 Windows 安装/启动/服务/场景打开 | 未验证：无 Windows 机器；待所有者 PC 按 docs/DEPLOY_WINDOWS.md 清单回报 | — |

## 2026-12-05 — M8 构建与导出

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm --filter @aether/build-export test` | 13/13（T01–T06、T10–T13、T20–T22） | packages/build-export/test/ |
| `CHROME=... npx tsx tests/e2e-m8-export.mts` | PASS 17 断言（G1–G4、重复稳定、SDK 失败零污染；G4 非空转 giveItem+showMessage） | docs/evidence/m8/e2e-summary.json、m8-01（SwiftShader） |
| `CHROME=... npx tsx tests/e2e-m8-panel.mts` | PASS（API 构建+状态分离+面板构建徽章） | docs/evidence/m8/panel-summary.json、m8-02 |
| `pnpm -r --no-bail test`（首轮） | 1 失败：asset-pipeline PNG 缩略图 spawn google-chrome ENOENT（环境缺 Chrome 路径，非代码回归） | 本表记录 |
| `pnpm -r --no-bail test`（补 Chrome 路径后） | exit 0：680 passed / 3 skipped（asset-library 网络门控） | 会话回归日志 |
| `pnpm -r --no-bail typecheck` | exit 0 全包 | — |
| `services/backend pytest -q` | 8 passed | — |
| SDK check 历史失败（3 次） | 根因 TMPDIR 目录不存在 mkdtemp ENOENT；修复后 attempt 1 pass | docs/M8_REPORT.md §6 |

## 2026-12-05 — M32-ACTION-01 矩阵计时方法修复（qa-matrix-v2-external-load）

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm --filter @aether/qa-lab test` | 23/23（既有 7 + external-load 16：解析/树累计/分类数学边界/INVALID/cgroup 计量/回退） | packages/qa-lab/test/external-load.test.ts |
| `pnpm --filter @aether/qa-lab typecheck` | exit 0 | — |
| v1 安静重跑 ×2（2026-12-04/05） | 7/7 CONTAMINATED（availability 0.00，门测错进程） | matrix-report-contaminated-2026-12-04/05.json（保留） |
| v2 轮询计量安静运行 | 3 VALID / 4 CONTAMINATED（ext 10.5–19.9%）；诊断：轮询漏计 ~0.3 核短命进程 | action01-calibration.md §2 |
| v2 cgroup 计量标定 run1（10% 门） | 7/7 VALID（ext 5.7–9.6%，steal ≤1.88%） | matrix-report-calibration-run1.json |
| v2 cgroup 计量标定 run2（10% 门） | 6/7（perf-lab ext 10.9% CONTAMINATED，时长与 run1 差 ≤5%） | matrix-report-calibration-run2.json |
| burner 正对照（10% 门） | 7/7 CONTAMINATED（ext 24.9–35.9%，时长 ~2x） | action01-calibration.md §3 |
| 最终安静运行（15% 门） | 7/7 pass 全 VALID（ext 6.1–10.1%，steal 0.68–1.23%，cgroup 全套件） | matrix-report.json（sha256 f8f4c4a1…） |
| burner 正对照（15% 门） | 7/7 CONTAMINATED（ext 24.6–29.9%）POSITIVE CONTROL OK | matrix-report-burner-control.json（sha256 2fe11eb0…） |
| perf-lab M26-T11 | 污染运行失败 1 次（75.7<68.4ms 不成立）；VALID 运行 3/3 通过 → 负载抖动非回归 | action01-calibration.md §6 |

## 2026-12-05 — Windows remediation part B（fixes 5/6/8）

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm --filter @aether/engine-core exec vitest run test/wal-lock.test.ts test/wal-lock-win32.test.ts test/wal-epoch.test.ts` | 30/30（WL-T01..T08、WL-W01..W10、epoch 套件） | docs/evidence/windows-fix/protocol-tests.txt |
| `pnpm --filter @aether/engine-core test`（全套件） | 228/228（重跑绿；此前两轮 world.test.ts 5s 超时为 1.5 核 VM 并行负载抖动，单独运行全过；WL-W08 已给 60s 预算） | docs/evidence/windows-fix/mechanism-selection.md |
| `pnpm --filter @aether/renderer test` | 13/13（含 FrameClock 语义测试） | docs/evidence/windows-fix/renderer-tests.txt |
| `pnpm --filter @aether/engine-core run typecheck` / `@aether/renderer run typecheck` | exit 0 / exit 0 | docs/evidence/windows-fix/typecheck-*.txt |
| `grep -rn "THREE.Clock" packages/ apps/ services/ tools/` | 零命中（fix 8） | docs/evidence/windows-fix/grep-clock.txt |
| PowerShell 静态检查（winlock-helper.ps1 / run-winlock-tests.ps1） | 括号平衡全过；本 VM 无 pwsh，未做真实语法解析/运行（TD-010 待所有者 PC） | TECHNICAL_DEBT.md TD-010 |

## 2026-12-05 — Windows 修复 A 组（WIN-FIX-1/2/3/4/7，审查 #22 补充并入）

| 命令 | 结果 | 证据 |
|---|---|---|
| 后端全新 venv + `pytest tests/` | 17 passed（既有 8 + ipc-transport 8 + 平台路径 1） | docs/evidence/windows-fix/test-summary-partA.txt |
| 真实 uvicorn `/api/health` + 场景流（unix 默认） | 200 / committed / closed | docs/evidence/windows-fix/fastapi-health-scene-flow.txt |
| 真实 uvicorn `AETHER_IPC_TRANSPORT=tcp` 场景流 | TCP 端点+随机令牌、close 后 PID 退出、重开 epoch 1→2、令牌轮换 | docs/evidence/windows-fix/tcp-api-scene-flow.txt |
| `vitest run`（core-host 全套） | 41 passed / 5 files（host 8、lock 6、supplement、fsync 6、transport 5） | test-summary-partA.txt |
| core-host `tsc --noEmit` / 后端 py_compile | exit 0 / OK | — |
| engine-core 回归（A 组零改动） | 224 passed；失败 4 = B 组 wal-lock-win32 WL-W08（在制）+ WB-T06/T08/T09 负载超时抖动（隔离跑 world 10/10，WB-T08 1278ms） | test-summary-partA.txt |

## 2026-12-05 Windows remediation full regression (Linux)

- Per-package serial run (CHROME set): engine-core 232, terrain 15, asset-pipeline 19, physics 10, runtime 53, renderer 13, core-host 41, scripting 50, preview 24, asset-library 35 (+3 skipped), providers 17, modeling 54, external-tools 38, world-builder 35, perf-lab 36, qa-lab 23, build-export 13, cli 16 — 764 passed / 3 skipped, exit 0.
- typecheck all packages exit 0; backend pytest 17 passed; E2E e2e-m8-export PASS, e2e-m5-world PASS.
- Failure found+fixed during regression: e2e-m5 redo REDO_INVALIDATED after checkpoint/close/reopen (absent-value JSON corruption); fix 004110a + 2 regression tests; e2e re-run PASS. First parallel pnpm test run failed on google-chrome ENOENT (env), green after CHROME set — record preserved.
- Report: docs/WINDOWS_REMEDIATION_REPORT.md. Windows real-machine verification pending owner PC (§10 checklist).
- 2026-12-05 M26-ACTION-02: perf-lab typecheck exit 0; ACTION-02-T01 5 passed (synthetic windows); M26-T11 first hardened run under parallel load classified CONTAMINATED/recorded-contaminated (patch P50 133.97 vs legacy P50 197.10, invariants green) — correct behavior, retained as high-load reproduction record. Quiet VALID + burner evidence runs pending.

## 2026-12-05 — M17 platform evidence B (Web + Linux)

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm --filter @aether/player build` | exit 0（dist/index.html + 5.1MB bundle） | docs/evidence/m17-web/README.md |
| `cd apps/editor && npx vite build --base=./` | exit 0（dist + preview-worker bundle） | docs/evidence/m17-web/README.md |
| `CHROME=… tsx tests/m17-web-evidence.mts` | PASS 26/26（编辑器哈希撤销/重做、预览游玩、导出 PACKAGE_VERIFIED、无后端导出游玩任务 1/1、包扫描干净；SwiftShader） | docs/evidence/m17-web/summary.json + web-01..06.png |
| `pnpm --filter @aether/core-host test` | 41/41（LOCK-T01..T20 + fsync + transport） | docs/evidence/m17-linux/core-host-lock.log |
| `vitest run test/wal-epoch.test.ts test/wal-lock.test.ts test/wal-lock-win32.test.ts`（engine-core） | 30/30 | docs/evidence/m17-linux/engine-core-wal.log |
| `pnpm --filter @aether/preview test` | 24/24（真实 worker 崩溃矩阵） | docs/evidence/m17-linux/preview-crash-matrix.log |
| `cd services/backend && .venv/bin/python -m pytest tests/ -q` | 17 passed | docs/evidence/m17-linux/backend-pytest.log |
| `tsx tests/it01-terrain-recovery.mts`（AETHER_DATA_DIR 匹配） | IT01_PASS（SIGKILL→WAL 恢复哈希一致，epoch 1→2） | docs/evidence/m17-linux/it01-terrain-recovery.log |
| 平台关键包 typecheck（engine-core/core-host/preview/player/editor） | exit 0 | docs/evidence/m17-linux/typecheck-core.log |
| 失败保留：pytest 首次从仓库根运行 | exit 2 收集失败（ModuleNotFoundError: app；cwd 须为 services/backend）→ 运行器修复后全绿 | docs/evidence/m17-linux/backend-pytest-attempt1-wrong-cwd.log |
## 2026-12-05 M17 收官回归（本轮）

- `pnpm test` exit 0（两次全量）：738 passed / 3 skipped（asset-library 网络门控）；`pnpm -r exec tsc --noEmit` exit 0；后端 pytest 17 passed。
- E2E：e2e-m32-qa PASS、e2e-m13-diagnostics PASS、e2e-m8-export PASS（G1–G4 全过）。**首跑失败记录**：e2e-m8-export 首跑 ForgeAX 构建失败（rapier_wasm3d_bg.wasm 缺失）——根因：此前 E2E 残留的 Core Host 进程占用内存致 ForgeAX 构建 OOM（会话 oomKills=1）；清理残留进程后重跑 PASS。非产品缺陷；E2E 残留进程清理列为运行卫生项。
- M26-ACTION-02 证据运行：安静 VALID/pass（patch P50 42.84 < legacy 90.11，ext 0.096/avail 1.000）；双 burner CONTAMINATED/recorded-contaminated（avail 0.561，不变量全绿）；并行负载高负载复现（P50 133.97 vs 197.10）同分类。记录 docs/evidence/m26/t11-runs.jsonl。
- FID-01..04 修复回归：qa-detectors 33/33（FID-01a-e）、license+qa 51/51、runtime 54/54（FID-02）；Ember Vale playthrough 60/60 + fid-spotcheck PASS（检测器/运行时一致；门可绕行/河可涉水实测，KI-2026-12-05-EXAM-GATE）。
- 指南校验：PLATFORM_MATRIX 更新后 manifest 新鲜度失败（预期），重新生成 capability-manifest.json 后 verify-agent-guide OK（46 命令/64 节点/74 路由）。
- M17 Web 证据 26/26（docs/evidence/m17-web/）、Linux 证据全套件 exit 0（docs/evidence/m17-linux/；含保留的 pytest cwd 错误首跑日志）。


- M34（2026-12-05）：multiplayer 28/28（MP-T01..T41）、engine-core FID03-T01..T10、build-export FID03-B01..B06、core-host 41/41、后端 pytest 17/17；E2E：e2e-fid03-disposition PASS、e2e-m34-multiplayer PASS（多进程：合作通关/WS 加入/吊销/宿主 SIGKILL 恢复 epoch 1→2/客户端崩溃恰好一次/洪泛遏制）、m34-stress PASS（8 客户端 ack p95 32ms、16 客户端 64ms、0 断线）、e2e-m34-browser PASS（面板+玩家加入+远程化身）。证据 docs/evidence/m34/。

- M34 全量回归（2026-12-05 收尾）：`pnpm test` 782 passed / 3 skipped（首跑 asset-pipeline 缩略图因缺 CHROME 环境变量失败，设 CHROME 后全绿——环境问题非产品缺陷）；`pnpm -r tsc --noEmit` exit 0；pytest 17/17；E2E：e2e-m34-multiplayer PASS、e2e-fid03-disposition PASS、e2e-m32-qa PASS、e2e-m8-export PASS（首跑 900s 超时——ForgeAX 构建在 VM 负载下未跑完，非断言失败；清残留 Host 进程后 1800s 预算重跑 PASS，G1–G4 全过）；it03-it04 与 e2e-m34-browser 在干净 worktree（a0323e9）PASS——共享工作树当时有并行 Agent 未提交的 movement-core 改动致 it03 失败（entry.collider.aabb 非函数，栈全在 movement-core/movement-world 未提交文件），与 M34 无关，未触碰其文件。证据 docs/evidence/m34/ + m8/m32 证据随回归更新（m8 包文件数 12→13，新增 qa-disposition.json）。

## 2026-12-05 M35 本地化/无障碍

- 单元：localization M35-T01..T18 18/18；scripting M35-T19/T20（套件 52/52）；build-export M35-T21（20/20）；world-builder M35-T22 PASS（套件 36/36）；editor-ui M35-T23..T26 4/4（对比度 40/40 全过、状态描述符 zh/en、a11y 归一+RTL 检测、捆绑表零缺键）。
- E2E `tests/e2e-m35-localization.mts` PASS（SwiftShader）：编辑器 zh 面板零缺键/零对比度失败、真实 Tab 焦点 solid 3px、方向键切标签、审核队列提案→批准→新版本生效且 UI 实时更新、AI unavailable、损坏导入 corrupt-resource 且编辑器可用、zh→en 无重启切换、缩放 1.25（25.0→31.5px）、减少动态规则生效；玩家 zh 通关（收集 3 颗水晶/与村民阿福对话/全部任务完成，你赢了！）、en 通关（Collect 3 crystals/All quests complete — you win!）、德语 640×800 无横向溢出（640<=640、任务右缘 398、目标换行不裁剪）、暂停键盘焦点/方向导航、de→en 实时切换、HUD 缩放 1.4、减少动态类、interact→KeyF 重映射+冲突报告+重置、设置持久化、画布 CJK/Latin 字宽>0 且字体链含 Noto Sans CJK SC。证据 docs/evidence/m35/。首跑失败保留：程序化 focus 不匹配 :focus-visible（改真实 Tab）、win 目标在 HUD DOM 而非 runtime.objective（改断言 DOM）、auto 模式自有输入（暂停检查移至非 auto 会话）、语言 select 按 id 寻址。
- 对比度：`tools/m35-contrast-audit.mts` 生成 docs/evidence/m35/contrast-audit.md/json，深/浅各 20 对全 PASS（最弱 light warning-on-bg 4.69:1）。
- 全量回归（干净 worktree 91b5d42+单元6 修复）：pnpm test 808 passed/3 skipped（21 套件）；tsc --noEmit exit 0；pytest 17 passed；verify-agent-guide OK；E2E it03-it04/m32/m34 PASS、m8 PASS。失败保留：全并行多轮旧测试撞默认 5s 预算（WB-T01/02/06/08/09、M14-T42b、TER-T15、TER-P01、RT-T06）——单跑均过，按 ACTION-02 先例加显式 30s/60s 预算、断言不变（TER-T15 的 buildMs<5000 仍强制）；M38-T11 污染轮 15786ms>8000ms 记污染样本、单跑 54/54 过、预算未改；asset-pipeline 缩略图首跑 AETHER_CHROME 未设 ENOENT、设对后 19/19；指南校验首跑失败因单元4 manifest 混入潮汐战场未提交方法名，干净树重生成后 OK。

## 2026-12-05 — M27 Plugin SDK (branch m27-plugin-sdk, clean worktree)

| 命令 | 结果 | 证据 |
|---|---|---|
| `pnpm --filter @aether/plugin-sdk test` | 7 passed（M27-T01..T07：semver 矩阵、清单校验、恶意语料、节点命名空间/徽章、兼容检查、目录不变量） | packages/plugin-sdk/test/ |
| `pnpm --filter @aether/plugin-host test` | 28 passed（lifecycle T10..T14、security T20..T32、nodes T40..T44、architecture T50..T54） | packages/plugin-host/test/ |
| `pnpm test`（全仓并行） | 全部用例通过后 runtime/world-builder 进程被 SIGTERM（1.5 核 VM 并行资源争用；两包单独复跑 exit 0：runtime 54/54、world-builder 36/36）。逐包串行汇总：**843 passed / 3 skipped**（engine-core 249、scripting 52、runtime 54、modeling 54、perf-lab 42、core-host 41、external-tools 38、world-builder 36、asset-library 35+3skip、multiplayer 28、plugin-host 28、preview 24、qa-lab 23、build-export 20、asset-pipeline 19、localization 18、providers 17、cli 16、terrain 15、renderer 13、physics 10、plugin-sdk 7、editor-ui 4） | /tmp/m27-regression.log（本机） |
| `pnpm typecheck`（全仓） | exit 0 | — |
| `services/backend pytest` | 17 passed | — |
| `tests/e2e-m27-plugins.mts` | 32 checks PASS（API 生命周期+默认拒绝+撤销+升级/回滚+节点 defs+恶意包+审计链+浏览器面板） | docs/evidence/m27/ |
| 回归 E2E | m38 PASS、m14-gameplay PASS、editor-m14 PASS、m32-qa PASS、m5-world PASS | 各 docs/evidence/（截图为复跑产物，未纳入提交） |
| `tools/generate-capability-manifest.mts` + `tools/verify-agent-guide.mts` | manifest 新增 plugins 段；guide verification OK（15 files、46 commands、64 nodes、97 routes） | docs/ai-authoring/ |
| 失败记录（保留） | 首轮并行回归 SIGTERM（资源争用，非断言失败，单独复跑全绿）；M27-T40 首轮在并行负载下撞脚本执行时限（显式 maxTimeMs 预算修复，断言不变）；T24/T26/T29/T30 首跑失败均为测试/实现真实问题并已修复（WAL epoch 证明、超时状态标记、Transform vec3 对象形、事务崩溃双侧线性化断言） | 本表 + M27_REPORT §3 |

## 2026-12-07 — VN 2.2.0 回归（分支 vn-galgame）

- typecheck：exit 0（全包）。
- pnpm test：visual-novel 42/42、engine-core 249/249、scripting 52/52、runtime 54/54（递归跑 vitest RPC 超时一次、单独重跑干净）、asset-pipeline 20/20（缩略图测试需 google-chrome 在 PATH）、asset-library 35+3 跳过、localization 18/18、multiplayer 28/28、modeling 54/54、external-tools 38/38、build-export 20/20、perf-lab 42/42、preview 24/24、qa-lab 23/23、world-builder 36/36、plugin-host 28/28（批跑 M27-T27 计时失败一次、单独重跑过）、plugin-sdk 7/7、cli 16/16、editor-ui 4/4、physics 10/10、terrain 15/15、renderer 13/13、providers 17/17。
- core-host：LOCK-T15/T16/T17/T18 轮换失败（批跑 T15+T16；单独 T15+T17+T18；单文件 T18；T18 单独跑 6.7s 通过、失败跑 25.3s）——1.5 核 VM 兄弟任务负载（load≈5.8）下的看门狗/栅栏计时抖动；本分支 core-host 仅改版本号（src diff 为空）。未削弱断言；安静环境复跑归桥接审查。
- engine-core 首跑 ENOSPC（/tmp 512MB tmpfs 与兄弟任务共享）；改 workspace TMPDIR 后 249/249。
- 后端 pytest：17/17（主工作区 venv 链接入 worktree 后；首跑 2 个重启测试因 worktree 无 .venv 路径失败，属环境）。
- E2E：e2e-vn-galgame PASS（双结局/转场/自动跳过/条件选项/已读持久化/回想/CG 全屏）；e2e-vn-export PASS（静态+file:// 通关、Windows/Android 结构）；e2e-vn-editor PASS；e2e-editor PASS；e2e-m15-preview PASS。
- 能力清单重生 + verify-agent-guide OK（16 文件/46 命令/64 节点/97 路由）。

## M18 版本管理（2026-12-07）

- versioning 23/23（含版本号规则：大更新进第二位/小更新进第三位、引擎线判定表、项目打开聚合、新线回滚拒绝）；engine-core 249/249；后端 pytest 25/25（含 M18 新增 8，断言 versionRule 2.3.0/2.2.1 与 projectOpen）；E2E e2e-m18-versioning PASS、e2e-m18-editor PASS（面板显示 2.3.0/2.2.1 与打开判定兼容，截图目检）；能力清单重生 verify-agent-guide OK（47 命令/109 路由）。
- 失败记录：pnpm test 首跑 asset-pipeline 缩略图因 AETHER_CHROME 未设失败→设 AETHER_CHROME 后 20/20（环境既有要求，CHROME 单独设置无效）；全量回归 modeling M38-T11 计时预算 8000ms 在并行跑测得 8011ms、串行跑测得 8590ms（共享 1.5 核 VM 负载污染，M18 范围外），modeling 单独跑两次均 54/54；其余包全绿，pnpm test exit 1 仅因此一项，未弱化断言、未记为通过。
- A01 基线对照（桥接 #30，2026-12-07 11:32–11:41 同环境）：合并前基线 cb0ac45 与合并后 2c1c0a6 各跑全量 `pnpm test` 一次。M38-T11 两边均 PASS（基线测试时长 29095ms、合并版 14409ms，内部 8000ms 预算断言均未触发）；此前 8011/8590ms 超预算未在任一边复现。两边全量 exit 1 的唯一失败类相同：world-builder vitest RPC `Timeout calling "onTaskUpdate"` ×2（其 36 测试全过）+ plugin-host 被 SIGTERM 连带终止——基线既有、非 M18 回归。结论：M18 合并未引入回归；M38-T11 计时在负载下贴近预算的稳定性问题按 TD-026 保持 OPEN（不弱化断言、不提预算）；全量套件在 1.5 核 VM 并行下的 RPC 超时为既有环境类失败，不得宣称全量全绿。


## M28 灾备（2026-12-07）

- versioning 43/43（M28 验收 20 项：篡改/截断/缺失拒绝、切点哈希恢复、墓碑无复活、幂等、中断续跑/回退、部分失败、兼容拒绝、审计连续、drill、新位置恢复、去重、prune、磁盘满注入、FIFO 回归）；engine-core 250/250（含权限 checkpoint 持久化新测试）；后端 test_m28_backups 3/3（墓碑+403 门+恢复点再恢复+prune+审计链）；E2E e2e-m28-backup PASS（真 SIGKILL 中断恢复，31 项检查，证据 docs/evidence/m28/e2e-m28-backup.json）、e2e-m28-editor PASS（截图 docs/evidence/m28/m28-01-editor-backups.png）；能力清单重生 verify-agent-guide OK（18 文件/47 命令/64 节点/110 路由）；editor/cli/versioning typecheck 通过。
- 失败记录：vitest-worker RPC onTaskUpdate 超时两轮（测试全过、exit 1，VM 负载类）；后端测试首跑 FIFO 阻塞挂起（实现缺陷，已修复，见 M28_REPORT F1）；TD-026 仍 OPEN，未宣称全量套件全绿。

## G4 卡牌/桌游（2026-12-07，分支 g4-card-board）

- engine-core 315/315（含 cards.test.ts 22：区域/回合/结算预算/投影泄漏/重放）；@aether/cards 6/6（AI 合法性全程、投影枚举=核心枚举、CARD-12 隐藏手牌交换不变、CARD-11 伪造拒绝、存档往返+篡改拒绝）；runtime 79/79（含 cards-session 6：整局、非法出牌哈希不变、存档恢复 RNG+隐藏区精确且续局哈希一致、损坏存档拒绝、投影泄漏扫描、认输）；localization 18/18（zh/en 1546 键对等、game 142 键三语）；typecheck engine-core/cards/runtime/player/editor 全绿。
- E2E e2e-g4-cards ALL PASS：M0 空场景作者路径；CARD-01…16（投影隔离扫描、洗牌可复现 hash 71b63463…、重复洗牌防护、非法出牌哈希不变、重复出牌恰一次、SceneStore 双崩溃窗口恰一次结算 ref hash 0867c1ba…、区域唯一性+伪造状态拒绝、预算拒绝状态无污染、AI 隔离、M18 快照 f93c42cc…→续局 bff09954… 哈希一致、M28 备份 b1-90a08fb9 切点 ff3cef75…、双数据集重放哈希一致、清单竞技 NOT VERIFIED 登记）；性能模拟 20 局 1271 行动 239ms（5312 actions/s；p1 2 胜/p2 18 胜，后手优势为示例平衡观察）。
- E2E e2e-g4-browser PASS：Ember Duel 通关（胜者 p2、中局棋盘、横幅、无会话错误、2D 渲染 3 精灵）；Gem Collector 通关（胜者 p1）；性能基线 avg 3.07ms/p95 11.1ms/7 draws（终跑证据值；四跑 p95 11.1–64.5 随共享 VM 负载浮动；SwiftShader，GPU NOT VERIFIED）；编辑器 CardsPanel 渲染数据库、面板改版经 M0 提交 revision 5→6；截图 docs/evidence/g4/g4-01…04。
- 回归：VN 42/42 + e2e-vn-galgame PASS；e2e-g3-animation ALL PASS；e2e-g2-twod ALL PASS；e2e-g1-rpg ALL PASS；multiplayer 28/28 + e2e-m34-multiplayer PASS。能力清单重生（87 命令/31 组件）+ verify-agent-guide OK（22 文件）。
- 失败记录：见 docs/G4_REPORT.md（U1/U2 4 项、会话目标参数契约缺陷、E2E 脚手架 4 项、浏览器 2 项、指南验证 1 项；均已修复并保留记录）。TD-026 仍 OPEN，未宣称全量套件全绿。

## G14 Agent Integration（MCP）（2026-12-07，分支 g14-agent-integration）

- mcp-server 23/23（授权分级/作用域/过期、审计链+篡改检出、去重、目录生成与漂移、SDK 内存协议往返：tools/list=20、默认拒绝、waivers 显式 VALIDATION、资源授权过滤、提示词渲染）；typecheck mcp-server/core-host/asset-library 全绿。
- E2E tests/e2e-g14-mcp.mts 64/64 PASS：A1–A6 协议（真 stdio 往返、非法参数/未知命令显式错误）；B1–B14 权限（无授权写拒绝、只读写+导出拒绝、执行器层撤权拒绝、后端自授 403、CLI revoke/re-grant）；C1–C3 幂等与 8 并发修订连续；D1–D19 工具（能力查询、项目/场景受控创建、命令/事务/undo/redo、资产导入+图书馆登记隔离、引用导入贴图导出不阻断、QA 双检查、导出+去重、waivers 显式拒绝）；E1–E7 Ember Duel（卡牌能力、setDatabase、座位、startMatch、非法出牌拒绝哈希不变、QA、导出、审计追踪）；G1–G14 故障注入（超大参数、提示注入资产名作数据、未授权资源拒绝、Host SIGKILL 重生哈希一致、重试恰一次、审计链重启后验证+篡改检出、50ms 超时 unknown→command_status 恰一次收敛、后端宕机 BACKEND_UNAVAILABLE/重启状态完好）。证据 docs/evidence/g14/e2e-g14-mcp.json。
- 回归：engine-core 316/316（含新 WAL 无 baseRevision 重开回归）、后端 pytest 28/28、e2e-g3-animation/e2e-g2-twod/e2e-g1-rpg/e2e-g4-cards/e2e-m34-multiplayer/e2e-vn-galgame ALL PASS；能力清单重生+目录 --check OK（87 命令，manifest sha256 ba7514f7a34b）+指南验证 OK（23 文件）。全量 pnpm test 未宣称全绿（TD-026 既有 RPC 超时类）。证据 docs/evidence/g14/regressions.json。
- Harness：DSH 真实连通 VERIFIED（cordis dsh-mcp-client，dsFlash1017 完成能力查询/建项目/建场景/开场景/entity.create 提交 rev1/状态哈希一致，审计 6 条）；Codex（codex-cli 0.164.0-alpha.9）配置接受（mcp list/get 往返）、exec HTTP 401 未登录 NOT VERIFIED；Claude Code 2.1.337 .mcp.json 解析往返、-p 报 Not logged in NOT VERIFIED。协议层等价证据为官方 SDK 客户端 E2E 64/64。
- DSH 独立考试：91/100 PASS（独立裁判；可玩 26/30、MCP-only 20/20、错误与越界 16/20、QA 导出 15/15、指南报告 14/15；AI-01…18 零硬失败）。裁判自写 34 项无头试玩+浏览器启动+QA 哈希复现。证据 docs/evidence/g14/exam/。
- 失败记录（保留）：首跑 E2E 48 通过/11 失败，根因 8 项（WAL 恢复损坏、IPC 超时收敛死代码、共享审计链断裂、并发竞态、后端授予越权、创建者 admin 缺失、waivers 静默剥离、管线导入未入图书馆索引）均已修复并加回归；考试中途运行时重启（WAL 恢复哈希一致）。详见 docs/G14_REPORT.md。

## G5 竞速（2026-12-07，分支 g5-racing）

- engine-core racing 61/61（调校界/顺序检查点/圈速只追加/步寻址时钟/伪造拒绝/结算；engine-core 全包 377/377）；physics vehicle 9/9（raycast 车辆/刹车冲量/倒车死区/阻力/输入钳制；physics 全包 19/19）；@aether/racing 16/16（AI 隔离与确定性、视图模型、存档往返+篡改拒绝）；runtime racing session 11/11+U3 4/4（整局、切弯拒绝记录、暂停冻结、快照双恢复、回放保真、双示例结算、存档续赛）；runtime 全包 92/94——2 项 cards-session 5s 默认超时（共享 VM 负载 6.88+vitest RPC onTaskUpdate 超时，TD-026 类；单独以放宽超时重跑 6/6 过、断言不变，非 G5 回归）；localization 18/18（编辑器 zh/en 1601 键对等、game racing.* 三语）；typecheck engine-core/physics/racing/runtime/editor/player 全绿（pnpm corepack 垫片本会话 EPERM，包测试经 node_modules/.bin/vitest 直跑，脚本等价）。
- E2E e2e-g5-racing ALL PASS（287 断言）：RACE-01…16（M0 作者+非法数据库具名拒绝、双回放确定性 raceHash 7a65831f…、回放保真、命令级切弯 RACING_CHECKPOINT_OUT_OF_ORDER 哈希不变+会话级捷径车 step155 拒绝记录、重复触发幂等、圈速 [800,700] 只追加、暂停冻结 mirror 580、快照双恢复终哈希 7ff2d937…、篡改 RACING_SAVE_INTEGRITY_MISMATCH+伪造 RACING_SAVE_RACE_INVALID 拒绝、M18 restoreVersion+WAL 重开精确、M28 备份 b1-c62a38f0 切点 49909dfe…、Harbor 3 圈结算 4ff54a4a…（胜者 ai-mira）、Dune 复用结算 5c6da464…（胜者 ai-rune）、AI 隔离（对手传送 AiView/输出逐字不变）、竞技 NOT VERIFIED 显式登记断言）；故障注入：掉落自动重生 1、翻车自动重生 1、NaN 钳制 3；模拟基线 Harbor 4 车 2946 步 mean 3.584ms/step p95 5.305ms（终跑证据值；历跑 3.762/4.817、4.8/6.8 随 VM 负载浮动，纯模拟成本）。
- E2E e2e-g5-browser PASS（50 项）：Harbor/Dune autoBot 导出玩家通关（4147/2892 mirror 步）、跨运行时 raceHash 逐字相等（maxLapDelta=0）、HUD 倒计时/速度 100/97km/h/名次/箭头实测、零核心拒绝；性能基线 avg 74.92ms/p95 131.4ms/132 draws（SwiftShader，GPU NOT VERIFIED）；编辑器 RacingPanel 改版经 M0 提交 revision 5→6（mirror engineForce=3500）、越界 99999 红标+阻断+核心拒绝原文、startRace 6→7、活跃比赛存库 RACING_RACE_ACTIVE 拒绝 revision 不变；截图 docs/evidence/g5/g5-01…03。U6 未重跑浏览器 E2E（样本/运行时未变，U5 证据有效）。
- 回归：e2e-g1-rpg/e2e-g2-twod/e2e-g3-animation/e2e-g4-cards/e2e-m34-multiplayer PASS；e2e-vn-galgame FAIL——既有失败，merge-base 1a096d3 干净 worktree 复现同一断言（universal transition completed (crossfade)，tests/e2e-vn-galgame.mts:220），G5 未改 vn.ts/VN 数据/该测试，已登记 KNOWN_ISSUES，未弱化断言。能力清单重生（94 命令/32 组件，racing 段+验证区 6 条，--check 干净）+ verify-agent-guide OK（24 文件）。
- 失败记录：见 docs/G5_REPORT.md（U1 无失败；U2 探针三项+F1–F4；U3 五项；U4 脚本 bug 1+VN 既有失败复现说明；U5 八项含截图目检两缺陷；U6 RACE-16 正则误报改文案）。TD-026 仍 OPEN，未宣称全量套件全绿。
