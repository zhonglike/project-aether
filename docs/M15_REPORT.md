# M15 Live Preview & Hot Reload — 完成报告（桥接审查待发稿）

- 日期：2026-12-04
- 状态：**IMPLEMENTED（待 GPT 桥接审查裁决）**。本报告不自批 VERIFIED；裁决后按结论更新。
- 前置：审查 #9（docs/reviews/M14_REVIEW_BRIDGE_009.md）批准 M15 开工并给出五方面 + M15-T01 验收口径；段 0 先闭环 M14 行动项。
- 架构定版：docs/M15_ARCHITECTURE.md（实施前固定）；语义正典：docs/SCRIPT_PERSISTENCE.md。
- 提交链：39215f9（架构定版）→ 068aa4e（M14-T42）→ be95b79（ACTION-03）→ 5c91627（外部副作用规则）→ d01d4c3（预览核心）→ b0a30b6（编辑器集成+E2E）。

## 段 0：M14 行动项闭环

### M14-T42 持久化幂等（两层去重）

- 事件层：durable 事件（questComplete/pickup 派发标记 + 显式 durability）与「提交了持久效果的事件」（promotion 规则，如 interact→发奖）进入 durableSeenEvents，永不淘汰；瞬时事件 FIFO 有界缓存（10000，插入序淘汰，测试明示重放语义）。
- 意图层：DURABLE_INTENT_TYPES（发奖/任务/标志/切场景/变换/可见性/持久字段/npc.talk）的幂等键进 durableResults 永不淘汰；瞬时键 FIFO 10000。
- 持久化：durableSeenEvents + durableEffectKeys + rngStates 随脚本存档保存（SaveData 向后兼容可选字段）；旧存档单层 seenEvents 按 durable 恢复（保守不重放）。存档加载/Runtime 重启/事件重放去重行为定义于 docs/SCRIPT_PERSISTENCE.md §一。
- 测试：M14-T42（>10000 瞬时洪泛后旧 durable 事件仍 duplicate 且不重复发奖；瞬时事件按淘汰语义重放并在测试中明示区分）、M14-T42b（promotion：interact→giveItem 后淘汰不重发）、适配器/运行时三层覆盖。旧原子测试改号 M14-T45（断言不变）。

### M14-ACTION-03 setComponentField 持久化边界（三分语义）

- 临时运行时修改：scene.setComponentField 改名「Set Component Field (Temporary)」，注册表 persistence:'transient'，不入存档，节点卡片与选中面板显示「临时 · 不入存档」。
- 随存档进度修改：新增 scene.setPersistentField（能力 scene.persistent，persistence:'persistent'）与脚本变量存档通道；运行时 scriptPersistentFields 随存档保存并在读档时重放，原子事务快照覆盖。
- 编辑器场景资产修改：经既有 M0 命令（component.set），与脚本路径明确区分。
- 全部效果节点标注 persistence（测试断言无静默默认，debug/emitCustom 除外）；注册表节点数 55→56。测试 M14-ACTION-03：持久路径存档→重载保留、临时路径重载不保留、UI 标注存在（注册表 persistenceLabel + 编辑器节点 UI）。

### 外部副作用原子块规则

- 定版：audio.playSfx/net.sendLocal/ui.showMessage/physics.applyImpulse/npc.talk/game.switchScene 为不可回滚外部副作用（注册表 external:true），**禁止进入 flow.atomic**，提交点=节点执行时刻，应置于 committed 之后。
- 实现：编译期可达集检查（含 func.call 函数图）报 EXTERNAL_IN_ATOMIC 并定位节点；嵌套原子报 NESTED_ATOMIC；适配器组内守卫 + 运行时事务守卫兜底；原子回滚截断 body 内排队自定义事件。测试 M14-T46..T49。预览中同样生效（同一编译/执行路径）。

## 段 1：M15 五方面 + M15-T01

### 方面 1：真实 Worker 隔离

- 预览 GameRuntime（物理+脚本执行器）只运行在 Worker 内：浏览器 Web Worker（apps/editor/src/preview-worker.ts）、Node 测试 worker_threads（packages/preview/src/node-worker-entry.ts）。编辑器主线程只有 PreviewClient，经版本化结构化协议（PREVIEW_PROTOCOL_VERSION=1）交换场景快照（按值）与输入帧/状态帧。
- 预览无权威写通道：宿主只收快照，预览存档用 Worker 本地 MemorySaveStorage（slot 'preview'），不写正式存档；客户端全程断言编辑资产 hash 不变（sceneAssetHash）。
- 架构断言（M15-T15/T15b）：客户端源码无 GameRuntime/ScriptExecutor 实例化；PreviewPanel 不 import @aether/runtime；PreviewHostCore 只在 Worker 入口实例化。拒绝 try/catch 伪隔离——崩溃即真实线程终止（见方面 5）。

### 方面 2：实时预览

- 编辑器场景变更经实体级 diff（changedIds/removedIds）增量 patch 进沙箱：GameRuntime.patchScene 替换实体、重建碰撞体与派生条目（交互/触发/NPC 保状态重建）、重应用脚本覆盖与持久字段，玩家位姿与游戏状态保留；地形变更走保状态全量重载（checkpoint→load→restore）。材质/组件编辑经同一路径反映。
- 预览内可玩：键盘 WASD/E/空格/Shift/C + 鼠标拖拽视角转发至 Worker，物理与脚本在预览侧运行；游戏视角/总览视角切换。
- 测试：M15-T12（移动拉杆+材质变更、位姿与脚本开门覆盖保留、删除实体、地形 fullReload 信号）、M15-T13（资产 hash 不变、输入场景对象逐字节未动、checkpoint 为预览本地存档）、E2E 实时 patch（M0 移拉杆→预览内拉杆 x=3 且仍可开门）。

### 方面 3：M15-T01 原子切换

流程：Compile → Validate → Prepare（新执行器+迁移校验）→ Quiesce（在途派发在旧实例完成，窗口内新事件排队）→ **Atomic Swap（实例表单点替换=线性化点，planVersion+1）** → Dispose Old（先 fence 再 dispose，dispose 失败旧实例仍不可达）→ 排队事件按序派发到新实例。

- Prepare 失败（编译错误或迁移拒绝）旧实例完全不受影响（M15-T02：计划版本不变、旧行为继续）。
- 线性化点单点提交新计划版本；切换窗口事件排队到新实例恰好一次（M15-T04：pendingEventsFlushed=1，新计划处理、旧计划零效果）。
- Dispose fence：旧实例 fence 后 dispatch 返回 disposed，永不复活（M15-T05 + 生命周期计数）；dispose 抛错被记录进报告 disposeErrors 且不影响已完成切换。
- 未 ack 切换（提交后崩溃）视为未提交：客户端 last-good 不更新，恢复回旧计划（M15-T10）。

### 方面 4：运行状态迁移

- 变量：同 id 同类型迁移值；新增变量取初始值；删除变量丢弃并报告；**类型变化或值类型不符整单拒绝**（MIGRATION_TYPE_MISMATCH / MIGRATION_VALUE_INVALID，旧实例继续运行，禁止静默清空，M15-T03）。
- 去重与随机状态：transient+durable seen 事件、durable 效果键、RNG 状态随迁移（M15-T05：切换后重放旧 questComplete 不重复发奖，新事件按新计划发奖）。
- halted 不迁移：新实例以未 halted 启动并在迁移报告中标 haltedReset。
- 在途事件：quiesce 期在旧实例完成；窗口期事件排队到新实例（定版语义，M15-T04）；迁移结果（migrated/added/dropped/haltedReset）进 ScriptSwapReport 并在面板展示。

### 方面 5：资源释放与泄漏（计数断言）

- 50 次热重载（运行时层 M15-T06 + 宿主层 M15-T06b）：脚本生命周期计数 created=51、disposed=50、active=1；50 个事件效果恰好 50 次（coin=50，无重复订阅）；pending 队列归零；计划版本单调 51。
- 取消/超时路径：客户端热重载超时终止 Worker 并按崩溃处理（计数 workersTerminated）；disposeTransport 清理全部订阅与定时器；prepare 被拒/丢弃的实例全部 dispose（discardPreparedSwap 与拒绝路径计数覆盖）。
- 客户端计数器：workersCreated/workersTerminated/messagesReceived/crashes/restarts 全程可断言（连续崩溃测试断言 crashes=3、workersCreated=4）。

### 方面 6：崩溃注入矩阵（真实终止，非模拟标志）

Node worker_threads（process.exit(43)）+ 浏览器 Worker（未捕获抛错+close）双路真实终止。每场景断言：客户端/编辑器存活、正式 Runtime 不受影响、资产 hash 不变、恢复到 last-good、奖励不重复。

| 场景 | 测试 | 注入点 | 结果 |
|---|---|---|---|
| 启动期崩溃 | M15-T07 | init 前/启动后 injectCrash('startup')，exit code 43 | 客户端 crashed → recover → running，计划 v1，hash 不变 |
| 节点执行中崩溃 | M15-T08 | 开门+拾取后 injectCrash('execution') | checkpoint 恢复门开+背包，正式 Runtime coin 不变，hash 不变 |
| 热重载提交前崩溃 | M15-T09 | prepare 后 commit 前 crashAt='preCommit' | 切换未提交，恢复后旧计划行为（门 4.5） |
| 热重载提交后崩溃 | M15-T10 | 线性化点后 ack 前 crashAt='postCommit' | 未 ack 视为未提交，恢复 v1，durable 奖励不重复（star=1、moon=0） |
| 连续崩溃重启 ×3 | M15-T11 | 三轮 execution 崩溃+恢复 | 每轮落 last-good v1，hash 稳定，crashes=3 |
| 浏览器真实崩溃 | E2E m15-03 | 面板 injectCrash('execution') | 编辑器存活+崩溃横幅+恢复按钮，权威修订不变，恢复 v3 门开 |

恢复机制：宿主每 300 步与每次 ack 热重载后发 checkpoint（预览本地存档 JSON）；客户端 recover 新建 Worker，以 last-good 场景+图 init 后恢复 checkpoint。客户端计划版本跨恢复单调（版本偏移，宿主版本每 incarnation 从 1 起）。

### 方面 7：编辑器集成与实玩验收

- 「实时预览」面板：启动/停止/暂停/单步/重启/检查点恢复、计划版本与 planHash、切换报告（迁移明细）、脚本错误点选定位到节点（跳脚本图页签并选中节点）、崩溃横幅、背包/目标/玩家位姿状态行、深链 ?tab=preview&preview=auto。
- 脚本编辑→保存→预览热切换：ScriptPanel 保存成功（M0 graph.save）自动热重载已保存图；「热重载草稿到预览」按钮把未保存草稿热切进沙箱（不落 M0，权威修订不变，E2E 断言）。
- 实玩 E2E（tests/e2e-m15-preview.mts，真实浏览器）：走拉杆开门 v1（4.5）→草稿热重载 v2（门 9、奖励 moon）→穿门拾水晶任务奖励 moon×1 无 star→M0 保存恰一修订、预览自动 v3→Worker 崩溃恢复 v3→M0 移拉杆实时 patch。截图 docs/evidence/m15/m15-01..04（开门/热重载行为/崩溃横幅/实时 patch）。

## 测试与回归（2026-12-04 实测）

- 包测试：engine-core 144/144、scripting 43/43、runtime 39/39、preview 17/17、physics 10/10、terrain 15/15、asset-pipeline 19/19、renderer 12/12、core-host 30/30；backend pytest 5/5。`pnpm -r run typecheck` 全绿。
- E2E：editor、editor-m9、editor-m14、m14-gameplay、m9-crossmodule、terrain、world、materials、assets、m15-preview 全 PASS；unit 三件 PASS；IT-01/03/04 PASS；editor 与 player 生产构建成功（preview-worker 独立 chunk 4.4MB，含 Rapier WASM）。
- M14 脚本语义回归不破：预算/幂等/诊断测试全绿（scripting 43 含 T42/T45–T49 新增）。

## 已知限制（如实标注）

- 预览帧每帧发送全实体变换列表（小场景足够；大场景需增量帧，TD-020）。
- 地形变更走保状态全量重载而非地形增量 patch（TD-021）；PlayerStart 变更不移动已出生玩家（重启预览生效）。
- 预览内 sceneSwitch 只上报 pendingSceneSwitch，不跨场景加载（单场景预览；多场景预览待后续）。
- 预览音频：宿主不初始化 AudioEngine，脚本音效在预览中静默（正式 Player 不受影响）。
- 浏览器崩溃检测依赖 Worker error 事件：Worker 内部死循环（无错误事件）靠请求超时终止兜底（30s），非即时。
- SwiftShader 下双画布渲染帧率低（VM 实测个位数 fps 为软件渲染上限，非预览逻辑性能结论）；真机 GPU 帧率未测（需所有者 PC）。
- React StrictMode 开发模式双挂载会多 spawn 一个 Worker 后立即终止（生产构建无此行为）。

## 失败记录保留声明

本模块全部失败与修复记录保留于 DEVELOPMENT_LOG.md（2026-12-04 M15 条目）与 TEST_RESULTS.md，未删除任何失败断言：含帧序号竞态（T10/T14 初版失败）、syncScene 每帧重建帧超时、浏览器崩溃注入被宿主 catch 吞、恢复计划版本回退、VM 算力帧延迟超时五项根因与修复。旧原子测试改号 T45 的原因与断言不变声明见段 0。审查 #9 行动项闭环证据见段 0 与 docs/SCRIPT_PERSISTENCE.md。

## 待裁决

请 GPT 按审查 #9 五方面 + M15-T01 口径裁决 M15（PASS / PASS WITH ACTIONS / BLOCKED）。裁决前不启动 M13；P3 未达。

## 增补（2026-12-04，审查 #10 行动项 M15-T50 闭环）

审查 #10 裁定 M15 PASS WITH ACTIONS 并追加 M15-T50：Swap-ACK 崩溃窗口须以 generation/commit record 判定实际状态，不得靠 ACK 是否送达推断。已闭环：宿主在原子替换前发送 swapCommitRecord（generation/planHashes/graphsHash/窗口事件），客户端持久化并确认后宿主才执行替换（提交点=记录持久化）；ACK 降为通知。恢复以记录判定 generation 并重放窗口事件（eventId 去重恰一次，重放后落新 checkpoint）；记录拒绝/超时则 abort、旧集继续。原「未 ack 视为未提交」语义（M15-T10 初版）已被取代，T10 按新语义重写，变更原因与旧语义保留于 DEVELOPMENT_LOG 与 docs/M15_ARCHITECTURE.md。新增证据：M15-T50/T50b（真实 Worker 双恢复）、T50a/T50b-host（记录顺序与拒绝 abort）、T50c/T50d（运行时三阶段语义）；preview 测试 17→23 全过。
