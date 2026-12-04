# M32 QA Lab 验收报告

- 模块：M32 QA Lab（Phase 5）
- 授权：审查 #20（`docs/reviews/FEATURES_REVIEW_BRIDGE_020.md`）正式批准，基于 `docs/M32_ENTRY_PREP.md` + 增补验收标准
- 起点 HEAD：`aebfeea`；完成 HEAD：见文末提交清单
- 状态：IMPLEMENTED，待桥接 #21 裁决（未自批、未进入 M8/M17）

## 1. 实现与变更清单

| 单元 | 内容 | 提交 |
|---|---|---|
| 1 | LOCK-T03 专项调查与修复 | `67479f1` |
| 2 | M14-T35 隔离裁决与修复 | `cdb9ca2` |
| 3 | 六类 QA 检测器（`packages/engine-core/src/qa-detectors.ts`）+ 修复合并扩展 | `4588056` |
| 4–5 | TD-011 极端地形夹具、TD-012 合法接触与规模测量；3 处真实缺陷修复 | `279f745` |
| 6–9 | TD-014/016/017 运行时边界测试与修复；`@aether/qa-lab` 基础设施；故障注入套件 | `6bb0e4d` |
| 10 | 编辑器诊断面板扩展六类 + E2E | `1b31ab3` |
| 11 | 矩阵回归、报告与状态同步 | （本提交） |

新增文件：`packages/engine-core/src/qa-detectors.ts`、`packages/qa-lab/`（fingerprint / evidence / failure-record / budgets / matrix）、`packages/engine-core/test/qa-detectors.test.ts`、`packages/engine-core/test/world-extreme.test.ts`、`packages/runtime/test/boundaries.test.ts`、`packages/qa-lab/test/qa-lab.test.ts`、`tests/m32-lock-t03-stress.mts`、`tests/m32-lock-t03-probe.mts`、`tests/m32-audit-scale.mts`、`tests/m32-fault-injection.mts`、`tests/m32-infra-selftest.mts`、`tests/m32-matrix.mts`、`tests/e2e-m32-qa.mts`。

修改文件：`diagnostics.ts`（13 个新 DiagnosticType、检测器类/版本字段、支撑查找空间哈希）、`diagnostics-fix.ts`（QA 全目标位置修复合并）、`world-audit.ts`（湖岸河道豁免、散布基底改世界 AABB）、`character.ts`（天花板钳制、KCC 胶囊扫掠）、`npc-agent.ts`/`npc.ts`（不可达目标处理、最近可达追逐）、`game-runtime.ts`（patchScene 导航重建）、`DiagnosticsPanel.tsx`（六类分组与合并修复流）。

## 2. 六类检测器独立验收

共同契约（审查 #20 第 1–3 条）：只读（架构断言：无 store/executor 引用 + 场景字节不变，M32-T01）；结构化问题含稳定 ID、measured/threshold 证据、severity、fix suggestion；报告绑定 sceneRevision + objectVersion + detectorVersion（`m32-qa-v1`）+ rulesVersion（`m32-rules-v1`）+ environmentFingerprint + sceneHash + reportHash，同输入同哈希、阈值变更可归因（M32-T02）；修复只经既有 `planBatchFix` + M0 原子事务：未授权检测零场景/修订/WAL 变更、过期诊断拒绝、锁定对象拒绝、批量失败整批回滚、Undo 恢复（M32-T70/T71，编辑器 E2E 再次验证）。

| 类 | 负样本（零问题） | 正样本（植入缺陷） | 边界 | 不完整输入 | FP/FN 分析 |
|---|---|---|---|---|---|
| 碰撞 collision | 分离/静置接触/父子对零问题（T10） | 穿插 0.6m 检出+分离修复（T11） | 穿透恰=阈值合法、超 0.01 检出（T12） | 无包围盒实体跳过、checked=0（T13） | 静置接触（垂直重叠≤0.12）与祖先对豁免防 FP；FN 边界：AABB 近似，旋转体以世界 AABB 计（与 M13 同口径，已声明） |
| 导航 navigation | 墙缺口可达零问题（T20） | 封墙后物品 NAV_UNREACHABLE+距离+迁移修复（T21） | 可达半径内合法、巡逻点不可达检出（T22） | 无 PlayerStart 显式 skipped（T23） | 检测器侧 1m 步行 BFS（engine-core 不能依赖 runtime NavGrid，已声明为近似）；桥面解阻、水域阻挡、步高 0.9m 与运行时同参数 |
| 资产 asset | 可解析商用资产零问题（T30） | 缺失引用 + 商用模式隔离资产 error（T31） | 非商用资产非商用模式不报、空 assetId 忽略（T32） | 无资产索引显式 skipped（T33） | 许可三态沿 M16 判定；索引缺失时不编造结论 |
| 流程 flow | 可满足任务链+合法切换零问题（T40） | 供给不足/自奖励循环/空切换/未知任务引用（T41） | 供给恰等需求合法；未知切换目标仅在有场景清单时判（T42） | 无场景清单时该项 skipped 并记录（T42） | 供给=Item+pickup 型 Interactable；自奖励循环为确定性判定 |
| 运行时 runtime | 安全地面出生零问题（T50） | 出生被堵/高坠 30m/水下出生（T51） | 坠落恰=上限合法；多出生点警告（T52） | 无 PlayerStart 显式 skipped（T53） | 胶囊（r0.35×h1.7）与运行时一致；修复移至最近可达安全地面 |
| 界面 ui | 短标签+唯一 ID 零问题（T60） | 文本溢出/空 prompt/重复 questId/悬空绑定（T61） | 文本恰=预算合法；同 itemId 同名合法（T62） | 无 settings.ui 绑定时不检该项 | 宽度为确定性估算（CJK 14px/拉丁 7px），溢出置信度 0.8 已标注 |

检测器测试：`qa-detectors.test.ts` 26 项全绿；M13 回归 `diagnostics.test.ts` 同跑 43/43。

## 3. 五项技术债处置

| TD | 处置 | 证据 |
|---|---|---|
| TD-011 极端地形未测 | **关闭**。新增陡坡路/发卡弯/窄路/跨图长路/河入湖/桥跨河/桥端高差+坡面桥墩/极端旋转建筑夹具（T80–T84）；发现并修复真实 FP：湖泊溢出检查把入湖河道误判堤岸缺口（豁免河道开挖走廊 width×1.7，与 `carveChannel` 影响半径一致），阳性对照（真缺口）仍检出 | `world-extreme.test.ts` 8 项；`world-audit.ts` |
| TD-012 合法接触 FP + 大规模审计复杂度 | **关闭**。合法接触夹具零 FP（T85）；发现并修复 FP：audit 散布检查按「原点=底座」约定误报中心原点静置物体 OBJECT_FLOATING（改用世界 AABB 底面，T86b 阳性对照保留）；规模测量 1k/5k/20k：auditWorld 17/74/261ms、QA 205/508/1750ms、M13 diagnoseScene 原 55.8s@20k（支撑查找 O(n²)）→ 空间哈希后 1.1s，语义不变 | `docs/evidence/m32/audit-scale.json`（VALID） |
| TD-014 运行时生命周期边界 | **关闭**。切换风暴 10 次一致（T90）；损坏场景加载不半切换（T91 实测分支：NaN 碰撞体被容忍加载、运行时保持一致且位置有限；非有限碰撞尺寸已在建体时消毒回退为单位尺寸——NaN 长方体在 Rapier 中会静默永不碰撞）；重启清理与脚本生命周期平衡（T92）；暂停全冻结断言——玩家/NPC/计时器/事件零变化（T93） | `boundaries.test.ts`、`world.ts` |
| TD-016 玩家物理边界 | **关闭**。发现并修复真实缺陷：跳跃穿天花板（无向上钳制→加向上射线钳制）；水平移动原射线扇近似在凸角处误判卡死（M5-T07 回归暴露）→ 改 Rapier KinematicCharacterController 精确胶囊扫掠（滑动+autostep 0.55m，0.5m 窄缝由胶囊半径真实阻挡），凸角滑动回归 T105。斜坡攀登/台阶/窄门/低天花板/悬崖坠落/地形抬升托举（patchScene）全部断言通过（T100–T105）。附带修复：世界生成植被散布给 POI 留 3.5m 通路（散布曾把水晶围成不可达口袋）。移动平台：运行时无移动平台机制，**未实现**（非本 TD 的验证对象，已声明） | `character.ts`、`world.ts`、`generate.ts`、`boundaries.test.ts` |
| TD-017 NPC 边界 | **关闭**。发现并修复 3 个真实缺陷：不可达目标回退直走穿墙（`setPathTo` 的 `path ?? [target]`）、patchScene 新增墙体不重建导航（navDirty 仅 NPC 变更触发）、不可达目标每帧全图 A*（加不可达冷却记忆）。追逐目标落入阻挡格改寻最近可达格（RT-T07 回归）。不可达巡逻/动态阻挡重规划/追逐暂停存读档/切换清 NPC 全部通过（T110–T112） | `npc-agent.ts`、`npc.ts`、`game-runtime.ts` |

## 4. M14-T35 结论

**根因**：`ScriptExecutor` 时间预算读 `host.now()`（默认 maxTimeMs=50）；`m0-sink.test.ts` 的测试宿主用 `performance.now()` 墙钟，并行负载下误报 TIMEOUT。生产运行时本就使用确定性模拟时钟（`playTimeSec*1000`）。**裁决**：测试宿主缺陷，非生产缺陷。修复：m0-sink 宿主改虚拟时钟（与 executor.test.ts 同模式）；新增确定性超时覆盖 M32-T35a（虚拟时钟下 TIMEOUT 仍被真实触发）。scripting 50/50，负载下复跑通过。提交 `cdb9ca2`。

## 5. LOCK-T03 复现与分类报告

- **复现**：压力 harness `tests/m32-lock-t03-stress.mts` 修复前 9/9 PASS（parallel 3，未复现抖动）；机制探针 `tests/m32-lock-t03-probe.mts` 确定性复现：holder 为 `flock -n -x lockPath -c 'echo locked; while host-alive; sleep 0.2; done'`，测试先杀 watchdog 子进程再 `kill(flockPid)`——**flock(1) 在其 -c shell 死亡时自退，kill 抛 ESRCH**；探针同时验证后继者正常取得锁（`docs/evidence/m32/lock-t03-probe.json`）。
- **分类：test/process-exit race（测试进程退出竞态），非锁实现缺陷**。两种顺序下内核锁均已释放，后继接管（epoch+1、AUTHORITY_LOCK_LOST）断言始终成立。
- **修复**：`lock.test.ts`、`lock-supplement.test.ts`、`main.ts` 的 `killFlockTree`——ESRCH 仅当 holder 经 `kill(pid,0)` 确认已消失时容忍；holder 存活则抛错；接管断言不变（锁状态仍由断言证明，不把 ESRCH 一律当成功）。
- **修复后**：压力 18/18 @ parallel 6（`docs/evidence/m32/lock-t03-stress.json`）；core-host 30/30。提交 `67479f1`。

## 6. 统一测试基础设施（`@aether/qa-lab`）

- **环境指纹**：稳定事实（node/platform/arch/CPU/内存/renderer/repoHead/extra）哈希绑定，挥发读数单独记录；`diffFingerprints` 字段级变更检测（T120–T122）。
- **证据四类**：REAL-RUNTIME / SIMULATED / SOFTWARE-RENDERING / REAL-HARDWARE；`isEvidenceUpgrade`/`assertEvidenceClass` 禁止跨类升级（SwiftShader 字符串优先于 realHardware 声明）（T125）。
- **失败记录标准**：命令/退出码/超时/环境哈希/证据类/产物/输出尾，内容哈希防篡改，append-only 存储（重跑追加不改旧记录，JSONL 往返一致）（T130）。
- **性能预算**：`evaluateRun` 四路裁决——infra（超时/无退出码）→ contamination（环境非 VALID 时失败只算污染嫌疑、超时不算性能回归）→ correctness（VALID 下非零退出）→ performance（VALID 下超预算）；预算变更须 basis + ≥3 数据点，裸抬升被拒（T135/T136）。与 M26 `classifyRun` 污染控制集成。
- **集成矩阵**：7 套件串行真实子进程执行，硬超时、指纹绑定、失败记录落盘（`tests/m32-matrix.mts`）。

## 7. 故障注入与恢复证据（真实进程/文件）

`docs/evidence/m32/fault-injection.json`：10/10 PASS（环境指纹 `a40777773f6d…`）。

| ID | 故障 | 结果 |
|---|---|---|
| FI-01 | WAL 提交后 SIGKILL 宿主 | 重启恢复，已提交实体在 |
| FI-02 | 提交中途杀宿主（ACK 前） | 恢复一致：修订与实体存在性严格对应，无撕裂 |
| FI-03 | SIGSTOP 宿主致 IPC 超时 | 超时被观测；SIGCONT 后宿主健康 |
| FI-04 | 重复 commandId | 只应用一次，修订稳定 |
| FI-05 | 权限撤销后提交 | PERMISSION_REVOKED，修订不变 |
| FI-06 | 篡改诊断报告 | STALE_OBJECT / STALE_DIAGNOSIS / 未知 ID 全拒 |
| FI-07 | 资产引用缺失 | QA 检出 + 商用导出门阻断 |
| FI-08 | 存档损坏 | tmp 损坏无害；主槽损坏在状态变更前拒绝 |
| FI-09 | 预览 Worker 崩溃 | 状态 crashed；recover() 恢复运行 |
| FI-10 | WAL 尾部垃圾字节 | 截断撕裂尾恢复，旧提交完好、新提交可用 |

## 8. 测试基础设施自测

`docs/evidence/m32/infra-selftest.json`：5/5 PASS。

- IS-01/02 变异抽查：M13 floatGap 0.35→5、QA collisionPenetration 0.15→5 两处变异均被对应套件杀死（套件非盲）。
- IS-03 并行负载：scripting 套件空闲 PASS（8s）；3 个 CPU 燃烧器下 exit=0 但裁决 contamination（env CONTAMINATED，18s）——未误判为 correctness/performance。
- IS-04 超时审计：103 处显式超时全列（`timeout-audit.json`），最大 180s，无超限（防死锁掩盖）。
- IS-05 顺序无关：qa-lab 与 scripting 两序皆绿。

## 9. 跨包集成与回归

- **集成矩阵**（`matrix-report.json`，环境指纹 `12ed56ff…` 起、当前 HEAD 重跑）：7 套件（engine-core/runtime/scripting/preview/perf-lab/qa-lab/core-host）全部 exit 0；环境分类 CONTAMINATED（共享 VM 外部 CPU 42–48%，主 Agent 并行工作），计时裁决按设计记 contamination、不作性能结论；正确性以退出码 + 独立 VALID 运行（audit-scale、IS-03 空闲）为准。
- **全量回归**：runtime 52/52、world-builder 35/35、preview 24/24、qa-lab 7/7、physics 10/10、terrain 15/15、asset-pipeline 19/19（AETHER_CHROME）、renderer 12/12、asset-library 35/35（3 skipped 既有）、providers 17/17、modeling 54/54、external-tools 38/38、core-host 30/30、scripting 50/50、engine-core 全绿；typecheck 全包 + editor/player/core-host 绿；backend pytest 5 passed；E2E e2e-m32-qa PASS、e2e-m13-diagnostics PASS（async 适配，断言不变）；editor/player 构建成功。
- **回归中发现并修复**：M5-T07 玩法通关被 TD-016 墙射线扇加宽破坏（凸角卡死+水晶口袋）→ KCC 精确扫掠 + POI 散布通路 + T105 回归测试（提交 `58d716d`）；qa-lab exactOptionalPropertyTypes 类型错误一处修复。失败记录保留（matrix-failures.jsonl 为空——无失败套件）。

## 10. 编辑器集成

诊断面板扩展：六类分组标题、QA 已检/跳过行（含报告哈希、检测器/规则版本）、M13+QA 合并报告走既有授权修复流（确认框→单事务→前后对比）、资产索引来自受治理资产库（menu→许可状态，拉取失败时资产类显式跳过不编造）。E2E `tests/e2e-m32-qa.mts` PASS：六类植入缺陷全检出、检测零写入、碰撞修复单事务解决且其余类仍报告（不掩盖）。截图 `m32-01-qa-panel.png` / `m32-02-qa-fixed.png`（**SOFTWARE-RENDERING**，SwiftShader；GPU 未验证）。

## 11. 性能回归数据

- 审计规模（VALID，`audit-scale.json`）：20k 实体 auditWorld 261ms、diagnoseQa 1750ms、diagnoseScene 1140ms（优化前 55.8s）。
- 套件预算（qa-lab DEFAULT_BUDGETS）：engine-core 240s、runtime 300s、scripting 120s、qa-lab 60s，basis 为 M32 VALID 实测 + 3–4 倍余量；预算变更纪律由 T136 强制。
- 矩阵运行环境分类见 `matrix-report.json`（共享 VM 外部负载下为 CONTAMINATED 时，计时证据按规则不作性能裁决，正确性以退出码与独立 VALID 运行为准）。

## 12. 已知限制与开放债务

- 导航检测器为检测器侧近似（1m BFS、步高/阻挡参数与运行时对齐），与运行时 NavGrid（2m A*）存在粒度差异；极端窄通道可能两边结论不同——已在报告与代码声明，运行时行为以 TD-017 测试为准。
- UI 文本溢出为确定性宽度估算，非真实渲染测量（置信度 0.8）。
- 碰撞检测用世界 AABB（旋转体近似），与 M13 同口径。
- 移动平台机制不存在（TD-016 范围外声明）。
- GPU 性能仍 NOT VERIFIED（SwiftShader）；TD-007/010/019 状态不变。
- 矩阵在共享 VM 高外部负载时产出 CONTAMINATED 裁决：按设计需在安静环境重跑取 VALID 计时证据；正确性结论不受影响（退出码全 0 + 独立 VALID 运行）。
- p2-remediation 证据日志为原地重写式（重跑改时间戳）；M32 失败记录为 append-only，新旧标准并存已记录。

## 13. 证据清单

`docs/evidence/m32/`：lock-t03-probe.json、lock-t03-stress.json、audit-scale.json、fault-injection.json、infra-selftest.json、timeout-audit.json、matrix-report.json、e2e-qa.json、m32-01-qa-panel.png、m32-02-qa-fixed.png。

## 14. 提交清单

`67479f1` LOCK-T03 · `cdb9ca2` M14-T35 · `4588056` 六类检测器 · `279f745` TD-011/012 · `6bb0e4d` TD-014/016/017+qa-lab+FI · `1b31ab3` 编辑器+E2E · `58d716d` M5-T07 回归修复（KCC+POI 通路+T105）· 本提交 报告与状态同步。

**停点**：M32 完成，等待桥接 #21 裁决。未启动 M8/M17，未自批。
