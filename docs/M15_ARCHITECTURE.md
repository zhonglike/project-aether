# M15 Live Preview & Hot Reload — 架构定版（实施前）

日期：2026-12-04。依据：审查 #9 五方面 + M15-T01（docs/reviews/M14_REVIEW_BRIDGE_009.md）、PHASE3_KICKOFF M15 验收门。M15 已批准开工；完成送桥接审查裁决，不自批。

## 隔离边界（真实 Worker，非 try/catch）

- 预览运行时（GameRuntime + Rapier + 脚本执行器）只在 Worker 内运行：浏览器侧 Web Worker（编辑器），Node 侧 worker_threads（测试/工具）。同一套宿主核心 `@aether/preview` host-core，传输层分离（browser entry / node entry）。
- 编辑器主线程只做：发送场景快照（按值 structured clone）、发送输入帧、接收状态帧并渲染。脚本执行代码路径不在主线程（架构断言：编辑器预览客户端不 import GameRuntime/ScriptExecutor 执行路径，只 import 协议与客户端状态机）。
- 预览无权威写通道：宿主收到的场景是沙箱副本；宿主消息协议无任何回写 Core Host/后端命令；预览存档用 Worker 内独立 MemorySaveStorage，不写正式存档。编辑资产 hash 由客户端在预览全程断言不变。

## 协议（版本化，PREVIEW_PROTOCOL_VERSION=1）

Client→Host：init(scene) / step(dt,input) / scenePatch(scene,changedIds,removedIds) / hotReload(graphs,requestId) / pause / resume / stepOnce / restart / dispatchEvent / checkpointRequest / stop / injectCrash(mode，仅测试与 E2E 钩子)。
Host→Client：ready(planVersion,planHashes,scriptDiagnostics) / frame(tick,player,entities,objective,events,scriptReports,phase) / patchApplied(changedIds,removedIds) / hotReloadResult(report) / checkpoint(saveJson,stepCount,planVersion) / error(code,message,nodeId?) / crashed 信号由传输层 exit/error 事件产生（宿主崩溃时无消息可发）。

## 热重载原子切换（M15-T01）

Compile → Validate → Prepare（新执行器实例 + 状态迁移校验）→ Quiesce（在途派发在旧实例完成；切换窗口新事件入队）→ Atomic Swap（单点替换实例表 = 线性化点，planVersion+1）→ Dispose Old（先 fence 再 dispose；dispose 失败旧实例仍不可达）→ 入队事件按序派发到新实例。
- Prepare 失败（编译/迁移拒绝）：旧实例不受影响，planVersion 不变，诊断定位到节点。
- 状态迁移：同 id 同类型变量迁移值；新增变量取 initial；删除变量丢弃并报告；类型变化 → 拒绝整个切换（旧实例继续运行）并报告；seenEvents（瞬时+持久）与持久幂等键、RNG 状态随迁移；halted 不迁移（新实例可运行，报告注明）。
- 未确认切换（ack 前宿主崩溃）：客户端以最后确认的 lastGood 为准重启，未确认切换视为未提交（不产生重复副作用：重启从切换前检查点恢复）。

## 场景增量（实时预览）

客户端按实体 JSON diff 计算 changedIds/removedIds 并随快照发送；宿主 GameRuntime.patchScene 增量应用（替换实体、重建碰撞体、增删交互/触发/NPC 条目、重应用脚本覆写、玩家位置与游戏状态保留）；地形变更走状态保留重载回退。材质/组件变更经同一路径即时反映到预览渲染。

## 崩溃与恢复

崩溃注入为真实终止：Node worker process.exit、浏览器 worker 抛错+close、客户端 terminate。注入点：启动期、执行中、热重载提交前、提交后、连续崩溃。客户端检测 exit/error → crashed 状态（编辑器存活）；restart 用 lastGood 场景+图重启新 Worker 并恢复最近检查点（宿主每 300 步与每次热重载确认后发检查点）。每场景断言：编辑器/客户端存活、正式 Runtime 不受影响（预览与正式运行时无共享状态）、资产 hash 不变、恢复到最后有效版本。

## 资源释放

宿主计数：脚本实例 created/disposed、当前实例数、待派发队列长度；客户端计数：Worker 创建/终止、消息监听器。重复热重载 50 次断言计数不增长、事件效果恰好一次；取消/超时路径 dispose 同样计数。

## M14 行动项（段 0 先行）

- M14-T42：事件幂等两层——持久事件（questComplete/pickup 等进度事件 + 产生持久副作用的事件晋升）入持久集合永不淘汰；瞬时事件 FIFO 有界 10000（插入序淘汰）；适配器持久意图键永不淘汰并随存档持久化。详见 docs/SCRIPT_PERSISTENCE.md。
- M14-ACTION-03：三路持久化语义——临时（setComponentField，运行时覆写不入存档，UI 标注「临时」）/ 持久进度（setPersistentField + 脚本变量/旗标/背包/任务，随存档）/ 资产（编辑器 M0 component.set，权威场景）。
- 外部副作用：audio/net/ui.showMessage/physics.applyImpulse/npc.talk/game.switchScene 为不可回滚外部副作用，禁止进入 flow.atomic（编译期 EXTERNAL_IN_ATOMIC 定位报错 + 适配器组内运行时守卫）；提交点 = 节点执行时刻，应置于原子块 committed 之后。
