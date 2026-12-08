# G6 U4 — VOX E2E 失败记录（全保留，不删）

套件：`tests/e2e-g6-voxel.mts`（VOX-01…15；VOX-16 浏览器归 U5，VOX-17 回归在本文件末尾登记）。
原则：禁止弱化断言、禁止改测试口径迁就实现；真缺陷最小修复 + 回归测试。

## Run 1（2026-12-08，`.tmp/g6-e2e-run1.log`，约 44 分钟，高并行负载）

结果：10/15 节通过（VOX-01、03、06、07、08、10、11、12、14、15），16 条断言失败，分布在 5 节。原文：

```
  ✗ FAIL: VOX-02: different seed differs on every sampled chunk (5/6)
  ✗ FAIL: VOX-04: edit at lx=15 stales +x neighbor chunk
  ✗ FAIL: VOX-04: edit at lx=0 stales -x neighbor chunk
  ✗ FAIL: VOX-04 baseline: streamed unit-face set == independent reference (2304 faces)
  ✗ FAIL: VOX-04 after-border-place: streamed unit-face set == independent reference (2308 faces)
  ✗ FAIL: VOX-04 after-twin-place: streamed unit-face set == independent reference (2310 faces)
  ✗ FAIL: VOX-04 after-twin-mine: streamed unit-face set == independent reference (2308 faces)
  ✗ FAIL: VOX-04 after-glass-border: streamed unit-face set == independent reference (2316 faces)
  ✗ FAIL: VOX-05 setup: chunk (1,0,1) unedited
  ✗ FAIL: VOX-05: unedited chunk still has no edited record after reload
  ✗ FAIL: VOX-05: unedited chunk blocks == fresh seed generation
  ✗ FAIL: VOX-09: VoxelSession refuses duplicate authority
  ✗ FAIL: VOX-13 ember: tracker settledStep matches bot result
  ✗ FAIL: VOX-13 ember-rerun: tracker settledStep matches bot result
  ✗ FAIL: VOX-13 frost: tracker settledStep matches bot result
  ✗ FAIL: VOX-13 frost-rerun: tracker settledStep matches bot result
```

### 根因与修复

1. **VOX-02（测试 bug）**：抽样含纯天空区块 (0,4,0)（y 64–79），两颗种子下均为全空气——种子无关是正确行为。修复：抽样改为地形相交区块 (5,0,5)，并显式断言纯天空区块全空气且种子无关（不计入种子证据），防止抽样悄悄退化成天空覆盖。
2. **VOX-04 stale 键（测试 bug）**：z=0 同时落在 cz 边界（lz=0），期望串漏了 -z 邻居。实际 `meshStaleChunkKeys(15,11,0)` = `0,0,0|1,0,0|0,0,-1`。修复期望串（实现正确，邻居集合完整）。
3. **VOX-04 参考区域（测试 bug）**：参考区域 z1=16 排除了 cz=1（z 16–31），而流式并集包含它（2304 vs 1536 面）。逐区块 `meshHash == buildChunkMesh` 全程通过佐证实现无误。修复：区域 z1=32。
4. **VOX-05（测试 bug）**：「未编辑区块」误用 (1,0,1)，而 setup 的 `queuePlace(17,12,17,3)` 正落在该区块。修复：未编辑见证区块改 (1,0,-1)（同驻留、无编辑）。
5. **VOX-09（真缺陷，产品）**：`VoxelSession` 构造器捕获 `voxelAnchorOfScene` 的 `VoxelError(VOX_DUPLICATE_WORLD)` 后以纯 `new Error(message)` 重抛，丢失具名错误码——其余构造器拒绝路径都带码前缀，调用方/测试按码匹配。修复（最小）：`packages/runtime/src/voxel-session.ts` 构造器 catch 对 `VoxelError` 重抛 `` `${err.code}: ${err.message}` ``，非 VoxelError 原样上抛。回归测试：`packages/runtime/test/voxel-session.test.ts` GameRuntime 集成用例新增双 VoxelWorld 锚点场景断言（`isVoxelScene` false + 构造器抛 `VOX_DUPLICATE_WORLD`）；修复后该文件 18/18 通过（vitest-worker 出现 1 次 RPC onTaskUpdate 超时，为高负载基础设施噪声，非用例失败；VOX-17 抽查复跑确认）。
6. **VOX-13（测试 bug）**：独立 tracker 在 bot 跑完后一次性喂全部事件 + 终局观察者位置；reach 目标完成步依赖观察者轨迹，只能增量喂食复现（bot 内部 tracker 即逐步喂食）。修复：tracker 在 bot 前创建，经 `onStep` 钩子按 bot 内部同款模式增量喂食（初始喂食 + 每步新事件 + 实时观察者位置/stepCount），断言独立 tracker 状态与 bot 结果逐字相等（强于原 settledStep 单字段断言）；其后全量重喂断言恰好一次结算不变。

### VOX-14 run 1 基线（功能断言全过，三档 CONTAMINATED）

VM 负载（23:24 CST）：load average 7.59/11.55/8.96（约 1.5 核配额，多聊并行超订）。

| 档位 | 驻留 | 冷加载 | 网格 mean/p95/max (ms) | 步 avg/p95 (ms) | 内存 | 分类 |
|---|---|---|---|---|---|---|
| r=2 | 125 | 1384ms/1 步 | 11.750 / 69.211 / 83.597 | 11.06 / 9.21 | 4.97MiB | CONTAMINATED（availability 0.21，external 52.1%，pause 6.25%） |
| r=4 | 729 | 81164ms/3 步 | 9.835 / 65.125 / 86.170 | 530.17 / 77.06 | 9.37MiB | CONTAMINATED（0.16，46.6%，16.25%） |
| r=6 | 2197 | 464815ms/9 步 | 15.476 / 75.153 / 195.895 | 1173.06 / 90.58 | 21.44MiB | CONTAMINATED（0.17，44.0%，12.50%） |

方法学修正（run 2 起，非改口径迁就实现，而是让被测量对象与会话真实路径一致）：

- 网格耗时改测 `meshChunkBlocks` + 预解码驻留/面邻居区块（解码在计时区外，计数器断言计时区内零解码）。run 1 测的 `buildChunkMesh` 每次新建世界采样器、在计时区内重生邻居区块，单区块成本虚高约 7 倍且主导总时长。
- 有界尝试：每档至多 3 次测量尝试，全部保留进 `perf-baseline.json`；档位摘要 = 首个 VALID 尝试，否则末次（标注 CONTAMINATED）。功能不变量每次尝试都断言（M26-ACTION-02：污染不豁免功能失败）。
- 每档/每次尝试记录会话预算（meshBudgetMsPerStep 60000 = 全成本步，非预算切片帧）。

## Run 2（2026-12-08 23:53 CST 启动，`.tmp/g6-e2e-run2.log`，VM 重启中断）

- 启动负载较低（0.69/4.43/6.65）。进程于 VOX-14 r=4 第 2 次尝试稳态段被 VM 重启 SIGTERM 杀死（重启后 uptime 1 分钟），未写出证据 JSON。中断前 632 条断言通过、仅 1 条失败（VOX-07，见下）；VOX-02/04/05/09/13 的 run-1 修复全部转绿。
- VOX-14 局部数据：r=4 a1 mesh mean 7.785ms（run 1 同档 9.835ms，预解码计时口径生效），仍 CONTAMINATED（availability 0.20）——并行负载在运行中回升。

### VOX-07 失败（测试 harness 缺陷，产品行为正确）

```
  ✗ FAIL: VOX-07 threw: WAL changed during recovery (size 40457 != scanned 40457, tail 267bf5… != 8a0341…)
```

根因：`node_modules/.bin/tsx` 是 shell shim，node 脚本进程是其孙进程。`child.kill('SIGKILL')` 只杀 shim，真正的 WAL 写者成孤儿存活并继续每 40ms 追加；父进程恢复扫描期间孤儿写入一帧，`SceneStore` 的 `WAL_EXTERNAL_CHANGE` 守卫按设计 fail-closed 拒绝（同 size、尾哈希变 = 扫描间隙有完整帧落盘）。run 1 通过是时序侥幸（孤儿在恢复前已写完 24 次编辑转入空转）。已用探针实证：shim 被 kill -9 后脚本 pid 仍存活。

修复（场景保真，非弱化断言——VOX-07 的主张是「进程被强杀后重启恢复」，写者必须真的死透）：子进程 `detached: true` 独立进程组，`process.kill(-pid, 'SIGKILL')` 整组强杀，等待退出后断言存储目录字节数静默（200ms 双采样相等，10s 上限）才允许恢复。子 A、子 B 同改。孤儿写者接管（zombie takeover）是 M27/M28 既有套件的场景，不属 VOX-07。

## Run 3（2026-12-09 00:09 CST 启动，`.tmp/g6-e2e-run3.log`，约 48 分钟）

结果：**ALL G6 E2E CHECKS PASSED**（exit 0），715 条断言全过，VOX-01…15 全绿，证据 `e2e-g6-voxel.json` failures=0。VOX-07 进程组强杀 + 静默断言后一次通过。

VOX-14 三档 × 3 次尝试全部 CONTAMINATED（availability 0.18–0.33，external 42–62%，pause 3.75–14.58%）——VM 全程被并行任务超订，无 VALID 样本。摘要（末次尝试，全部尝试保留于 `perf-baseline.json`）：

| 档位 | 驻留 | 冷加载 | 网格 mean/p95/max (ms) | 步 avg/p95 (ms) | 内存 | 分类 |
|---|---|---|---|---|---|---|
| r=2 | 125 | 1773ms/1 步 | 13.413 / 66.353 / 97.180 | 11.98 / 3.69 | 4.97MiB | CONTAMINATED |
| r=4 | 729 | 60217ms/3 步 | 5.865 / 58.989 / 71.724 | 296.48 / 64.04 | 9.37MiB | CONTAMINATED |
| r=6 | 2197 | 254500ms/9 步 | 6.671 / 62.007 / 90.026 | 530.96 / 81.30 | 21.44MiB | CONTAMINATED |

注：r=2 网格均值高于 r=4/6——小样本（125）下地表/悬崖区块占比更高、且该档测量时段 availability 最低（0.18）；三档 p95 同量级。步 p95 远低于 avg：240 步漂移中仅跨区块边界步做重网格，分布右偏（分布全量见 baseline JSON）。所有计时数字均为污染环境样本，不作干净性能宣称；功能不变量（驻留、双跑确定性、网格参考一致）在每次尝试均成立。

TD-007 证据自评（G6_PLAN §10）：流式基线三档（驻留数/网格分布/帧时/内存）已采集并标注污染；数据完整性证据 VOX-05/06/07 全过；SwiftShader/GPU NOT VERIFIED 标注显式。缺口：无 VALID 计时样本——TD-007 关闭裁决归 U6，建议 U6 在安静负载或用户 PC 复跑基线取得 VALID 档，或保持 TD-007 OPEN 并登记此缺口。U4 不宣称关闭。

## VOX-17 回归（2026-12-09 01:xx CST，日志 `.tmp/vox17/`）

| 套件 | 结果 |
|---|---|
| e2e-g1-rpg | EXIT=0，`G1 E2E: ALL PASS` |
| e2e-g2-twod | EXIT=0，`G2 E2E: ALL PASS` |
| e2e-g3-animation | EXIT=0，`G3 E2E: ALL PASS` |
| e2e-g4-cards | EXIT=0，`ALL G4 E2E CHECKS PASSED` |
| e2e-g5-racing | EXIT=0，`ALL G5 E2E CHECKS PASSED` |
| e2e-g8-rts | EXIT=0，`ALL G8 E2E CHECKS PASSED` |
| e2e-m34-multiplayer | EXIT=0，`[m34-e2e] PASS` |
| e2e-vn-galgame | 首跑 EXIT=1（前置缺失，非用例失败）：`Error: player dist missing — run pnpm --filter @aether/player build first`。补 `pnpm --filter @aether/player build` 后复跑 EXIT=0，`E2E PASS`（含浏览器语音解码、三结局通关、存读档、CG 解锁）。无既有 VN 失败需要登记——首跑失败纯属本 worktree 未构建 player dist。 |
| 单测 engine-core voxel（voxel.test + voxel-commands.test） | 71/71 通过 |
| 单测 @aether/voxel（bot/objectives/save/view） | 21/21 通过 |
| 单测 runtime voxel（mesh/objectives/session，含本次 VOX_DUPLICATE_WORLD 回归用例） | 31/31 通过 |

结论：VOX-17 全绿，无回归；G6 改动（会话构造器具名码修复）未影响既有模块。

## U6 复跑与收尾记录（2026-12-08）

### 基线复跑（TD-007 证据，tests/g6-baseline-rerun.mts）

- 全成本档（U4 口径逐字复用：meshBudgetMsPerStep 60000、loadPerStep 256、同漂移、同 classifyRun 阈值）：r2 新增尝试 4–7、r4 新增 4–6、r6 新增 4–6，全部 CONTAMINATED（availability 0.25–0.37、external 38.8–62.5%、pause 3.75–13.75%）；功能不变量每次全过，双跑确定性复检全过。注：尝试 4 由一次误启动的语法探针产生（import 即执行），其落盘尝试真实有效、保留并在此说明来源。
- 预算切片档（会话默认预算 meshBudgetMsPerStep 8、loadPerStep 16；冷加载步数上限 5000，档位与预算逐尝试记录）：r2 尝试 8–10、r4 尝试 7–10、r6 尝试 7–9，全部 CONTAMINATED（availability 0.23–0.31；r4/r6 多次尝试 pause 判据通过，但 availability/external 仍失败）。
- 切片档功能失败 5 条（断言保留、未弱化）：r4 a8/a9/a10 与 r6 a7/a8 的 steady step p95（349.52/408.67/412.20/383.87/483.18ms）超过 VOX-14 松弛界 250ms。根因：切片档把区块生成成本摊到每个漂移步（loadPerStep 16 个生成/步持续），且争抢下单区块网格可达 70–98ms，步 p95 因此高于全成本档（全成本档生成爆发于少数边界步、多数步空转）；r6 a9 p95 225.69ms 通过。驻留/确定性/网格等价断言在切片档全部通过——失败限于步时松弛界，非数据完整性。结论：默认预算在持续漂移+争抢下步时偏重，预算需随半径/漂移速度定容（TD-046(3) 增补）。
- 中断记录：切片档首跑于 r4 a8 中途被 VM 重启 SIGTERM（a8 未落盘、无部分数据）；重启后以 --tiers=4,6 续跑，尝试编号续排（r4 a8 起），全部已落盘尝试保留。
- 结构性分析（为何无 VALID）：(1) availability=本进程 CPU/墙钟，VOX-14 测量跨度含异步让出（stepOnce await、setImmediate），空载下亦只有 0.25–0.37，M26 校准的 0.83–0.88 来自忙循环帧采集器，口径前提不同；(2) 全成本档边界步单步网格化整片新区块（25–169 块），pause 帧（>max(10×p50,5ms)）结构性达 3.75–14.58%；(3) 并行负载真实存在（external 38.8–62.5%）。三因素并存，本 VM 类别下 VALID 不可达。TD-007 按「无 VALID 不宣称关闭」保持 OPEN，缺口收窄为计时证据（安静负载/所有者 PC 复跑）。

### U6 E2E 复跑

- VOX-15 收紧为显式登记断言（清单 voxel 段+6 验证区、指南 24 章同口径、竞技正则守卫不变）；VOX-14 改为追加式基线（旧尝试保留、编号续排，G6_VOX14_ATTEMPTS=1 复跑新增每档 1 次全成本尝试：r2 a11、r4 a11、r6 a10，均 CONTAMINATED）。U6 E2E 复跑结果：668 项检查 0 失败、exit 0（ALL G6 E2E CHECKS PASSED）；最终基线 32 次尝试（r2 11/r4 11/r6 10）全部 CONTAMINATED。
- mcp-server 两项基线失败修复：protocol.test 命令数改读清单动态值（111）；MCP 目录经 generate-mcp-tools.mts 重生（AI-12 哈希随清单更新 f1e2a887…）；mcp-server 23/23 通过。
- 指南验证首跑 39 项 SCREAMING_SNAKE 未知 token（校验器未登记 voxel 段）：校验器补 voxel errorCodes 与真实导出名（同 G8 schema+校验器同步先例），指南中 VOXEL_SAVE_*/VOXEL_OBJECTIVE_* 前缀改写为真实错误码；复跑 guide verification OK（26 files）。
