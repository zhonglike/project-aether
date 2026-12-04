# M13 AI Visual Debugger（几何子集）— 完成报告（桥接审查待发稿）

- 日期：2026-12-04
- 状态：**IMPLEMENTED（待 GPT 桥接审查裁决，P3 检查点一并送审）**。本报告不自批 VERIFIED。
- 前置：审查 #10（docs/reviews/M15_REVIEW_BRIDGE_010.md）批准 M13 开工并给出批准范围与硬规则；段 0 先闭环 M15-T50 并补齐 TD-020/021 详情。
- 范围定版：确定性几何检测子集（悬空/穿地/道路断连/桥梁连通/场景越界）+ 结构化诊断 + 受控批量修复。完整 QA（M32，Phase 5）与视觉模型推理不在本期；LLM 解释层无凭据标 PARTIALLY VERIFIED。
- 提交链：8e79035（段 0：M15-T50 + TD 详情 + M13 开工记录）→ e0561d9（M13 核心：检测器+修复规划器+解释契约+测试）→ 827ac0a（编辑器诊断面板+E2E+证据）。

## 段 0：M15-T50 闭环与 TD 详情

### M15-T50 Swap-ACK 崩溃窗口（commit record 判定）

- 语义变更：切换的权威判定从「ACK 是否送达」改为「commit record 是否已由客户端持久化」。宿主在实例表原子替换前先发送 swapCommitRecord（swapId/generation/planHashes/graphsHash/pendingEvents 快照），客户端校验 requestId+graphsHash 后持久化记录、推进 last-good 并回 commitRecordAck；记录被拒或超时则宿主 abortScriptSwap（新实例销毁、窗口事件派发回旧实例），切换不发生。
- 运行时拆分：quiesceScriptSwap（静默+窗口事件快照）→ executeScriptSwap（原子替换=线性化点）/ abortScriptSwap（回滚到旧实例集）。
- 恢复：以 commit record 判定实际 generation（记录在而 ACK 丢失 → 采用新 generation）；恢复时重放记录内窗口事件（宿主快照+客户端窗口期事件）后请求新检查点，防二次崩溃丢效果；重复恢复不重复提交（记录消费后清除）。
- 测试：M15-T50（真实 Worker：postCommit 崩溃后 generation 一致、旧实例 fenced、双恢复不重提交、正式运行时与资产 hash 不变）、M15-T50a（记录先于结果、generation 在记录时推进）、M15-T50b（postRecord 崩溃仍采用已记录 generation）、M15-T50b-host（记录被拒→abort，旧计划继续）、M15-T50c/d（窗口事件恰好一次到新/旧实例集）、M15-T10 按新语义重写（旧「未 ack=未提交」语义与变更理由记录于测试注释与 docs/M15_ARCHITECTURE.md）。preview 23/23、runtime 39/39。
- 失败记录保留：①同步回环下 ack 先于 waiter 注册的竞态（改为先注册 waiter 再发记录）；②恢复重放后无新检查点导致二次恢复丢效果（改为重放后请求检查点）。

### TD-020 / TD-021 详情

已写入 TECHNICAL_DEBT.md 并在 DEVELOPMENT_LOG 的 M13 开工记录中复述：TD-020（预览帧全量变换列表，LOW，仅性能，无数据完整性/权限/安全影响；关闭条件=增量帧+合并经 ≥500 实体预览测试验证帧大小/延迟预算）；TD-021（地形变更保状态全量重载，LOW，仅重载停顿；关闭条件=增量地形 patch 经测试验证不触发 fullReload 且状态保留）。两项均 OPEN。

## 段 1：M13 五类确定性检测器

实现：`packages/engine-core/src/diagnostics.ts`（只读检测）+ `diagnostics-fix.ts`（修复规划+解释层）。检测器只读 Scene Snapshot/Mirror（架构断言 M13-T01：源码无 SceneStore/CommandExecutor/命令提交路径；诊断前后场景哈希与 JSON 逐字节不变）。复用 M3 的 sampleHeight/samplePath 与 world-audit 的桥/路判定口径，M3 auditWorld 本体未改动（WB-T03 等回归全绿）。

### 问题模型

每个问题输出：稳定问题 ID（`m13-<sha256[:10]>`，由类型+对象+关联+取整坐标导出，跨运行稳定）、类型、严重等级（error/warning）、对象/关联 ID、世界坐标与影响范围（extent）、规则与阈值（threshold）、测量值（measured）、确定性标记（certainty=deterministic）与置信度（按超阈幅度缩放）、英文证据串、修复建议（autoFixable+原因+命令草案）、sceneRevision 与 objectVersion（对象规范 JSON 哈希）绑定。报告带 resultHash（问题投影哈希，同场景同哈希，M13-T02）与 sceneHash；阈值全部可配置（DEFAULT_DIAGNOSTICS_CONFIG）且进问题证据。

### 检测器与阈值

- **FLOATING（悬空）**：3×3 足迹采样求支撑高度（地形高度、支撑者顶面、桥面 deckHeight、父级附着）；支撑间隙 > floatGap 0.35m 报（>1.0m 为 error）。支撑链成立（箱叠箱只报下层）；豁免：标签 `m13:exempt`/`m13:exempt-floating`/`m13:exempt-buried` 或 Diagnostics 组件 exemptFloating/exemptBuried；Light/Camera/PlayerStart/Quest/Trigger 等逻辑实体不参加物理检查；Road/River/Bridge/WaterBody 不参加通用悬空/穿地。
- **BURIED（穿地）**：足迹采样穿透深度；穿透采样占比 ≥0.5 且最大穿透 > 允许沉降+buryTol 0.15m 才报（斜坡中心放置因占比门不误报）；允许沉降：建筑=foundationDepth+0.6、rock 0.25、tree 0.15、其余 0。
- **ROAD_DISCONNECTED（道路断连）**：1m 采样+并查集连通分量（同路连通；跨路采样距 ≤ (wA+wB)/2+1.0m 连通；桥端点 4m 内并入其所连道路）；多于一个分量时每个非主分量报一个问题（最近跨分量采样对+坡度进证据）。
- **BRIDGE_\*（桥梁连通）**：端点距最近道路/桥端 >4m 报 BRIDGE_DISCONNECTED；deck−地面 >2.4m 报 BRIDGE_END_FLOATING；地面 > deck+0.2m 报 BRIDGE_END_BURIED；跨中（扣除 4m 引道垫）地形进入 deck 0.3m 内报 BRIDGE_BURIED。
- **OUT_OF_BOUNDS（场景越界）**：边界=地形网格范围（+可配 margin），边界包含式判定（贴边合法）；中心出界=error，范围跨界=warning；道路/桥梁/水体按各自几何范围判定。

### 误报/漏报控制（反例零误报，测试量化）

- M13-T04：支撑链（双箱同抬只报下层）、桥面上的物体不报悬空、斜坡悬挑建筑（地基触及高侧）不报、豁免标签装饰物与逻辑实体不报、父级附着子件（门把手）不报。
- M13-T06：40% 斜坡中心放置不报穿地（占比门）、rock 沉降 0.2m 在容差内不报、建筑地基沉降不报。
- M13-T07b：端点相接的道路不报断连；仅经桥连接的道路成一网不报断连且桥无问题。
- M13-T09：AABB 恰贴边界不报越界。
- M13-T15：干净建成场景（道路相接+建筑+落地箱+贴边箱）诊断零问题。
- E2E 对照：groundedCrate 与 edgeCrate（贴边）全程无问题。

### 受控批量修复

- 规划纯函数 `planBatchFix(report, selectedIds, scene, currentRevision)`（不提交）：revision 不符→全部 STALE_DIAGNOSIS；对象缺失→OBJECT_MISSING；对象版本不符→STALE_OBJECT；锁定→LOCKED；不可自动修复→NOT_AUTO_FIXABLE。同对象多问题合并：重建类修复（建筑/桥梁重建、道路连接）取代位置类并注明；位置类按轴合成（Y 取悬空/穿地、XZ 取越界）为单条 component.set。命令顺序确定性（对象 ID 排序）。
- 授权路径（编辑器）：勾选→「授权批量修复」→确认面板明示单 M0 原子事务语义→确认后 planBatchFix 对当前镜像规划→submitTransaction 单事务提交→自动重检→前后对比（解决/剩余/新增）→诊断记录保留（面板内记录+JSON 导出）。取消授权零修改；未授权时检测与规划均不产生命令（M13-T10 哈希+revision 双断言）。
- 锁定双保险：规划层排除锁定对象；即便手工拼出含锁定修复的事务，M0 mustUnlocked 整批拒绝且场景哈希不变（M13-T11）。单次 Undo 恢复整批（M13-T11、E2E）。
- 修复草案：悬空→落至支撑高度（父级局部坐标换算）；穿地→抬升至容差内；建筑→删除+world.placeBuilding 重建（父级建筑走位置修复避免脱父）；断路→world.buildRoad 连接段（确定性实体 ID `m13-link-<hash>`）；桥→删除+world.buildBridge 端点吸附最近道路采样（40m 内）；越界→半幅感知钳制（建筑重建）；道路/桥梁越界不自动修复（设计决策，注明原因）。

### AI 解释层边界

- 模板解释器（templateExplainer）中文模板只引用问题 measured/threshold/position/extent 字段拼装；`validateExplanationNumbers` 校验解释文本中每个数字都能溯源到问题字段（容差 0.005/两位小数），编造数字被检出（M13-T14）。
- LLM 解释接口预留（LlmExplainer），无所有者凭据时调用直接抛错并标 **PARTIALLY VERIFIED**；契约：未来 LLM 输出展示前必须过 validateExplanationNumbers。检测事实永远来自确定性检测器，解释层不产生几何事实。

### 编辑器集成与 E2E

- 「诊断」页签（选中/未选中两种布局均有）：运行诊断、错误/警告计数、修订与结果哈希、过期横幅、问题卡片（类型/对象/解释/修复建议/证据展开 JSON）、点击定位（setSelection→视口高亮）、勾选批量修复+授权确认、修复后自动重检对比、记录导出。玩家模式只读（修复控件禁用）。面板状态存模块级 store（选中对象切换布局重挂载不丢诊断）。
- E2E（tests/e2e-m13-diagnostics.mts）：坏场景（悬空箱+埋地箱+断路+离网桥+越界箱+2 合法对照）→检出全部 5 类问题且对照干净→检测零写入（后端 revision 不变）→点击定位选中→授权批量修复恰好一个事务（revision+1）→重检清零（解决 6/剩余 0/新增 0）→Undo 后问题重现。截图 docs/evidence/m13/（01 检出、02 修复后、03 Undo 后）。

## 测试与回归（2026-12-04 实测）

- 新增 engine-core 测试 17 项（M13-T01..T15 含 T07b/T08b）：框架只读与架构断言、可复现结构化输出、五类检测正例、误报反例集、修复闭环（修复后重检清零）、未授权零修改、锁定整批回滚+Undo、过期诊断/过期对象/缺失对象拒绝、同对象合并、解释契约、干净场景零误报。
- 包测试：engine-core 161/161、scripting 43/43、runtime 39/39、preview 23/23、physics 10/10、terrain 15/15、asset-pipeline 19/19、renderer 12/12、core-host 30/30；后端 pytest 5/5；`pnpm -r run typecheck` 全绿。
- E2E 回归：见 P3_REPORT 回归总表（含新增 e2e-m13-diagnostics）。

## 已知限制（如实标注）

- 资产网格（GLB）无 Collider 时以单位盒近似包围盒（渲染器 primitive 尺寸表为据）；精确网格包围盒待资产元数据接入后收紧。
- 支撑者互穿（两物体相交但互不支撑）不在本期五类内（M3 audit 的 BUILDING_OVERLAP 覆盖建筑重叠）。
- 道路/桥梁越界修复为手动（改道属设计决策）；桥端吸附修复限 40m 内有道路采样。
- 支撑判定基于 AABB 与足迹采样（3×3），极窄支撑点可能漏报；阈值可配。
- LLM 解释层 PARTIALLY VERIFIED（无凭据）；模板解释为当前交付形态。
- 场景边界以地形网格范围为准；无网格场景跳过穿地/越界/桥-地形检查并在报告 skipped 中明示。

## 失败记录保留声明

本期失败与修正记录保留于 DEVELOPMENT_LOG：T50 两处竞态/恢复缺陷（ack 注册顺序、重放后检查点）、M13 检测器 TS 窄化错误、E2E 两处真实发现（面板重挂载丢状态→模块级 store；桥引道垫高地形埋住路口箱子→检测器正确报新增穿地，E2E 种子挪位）。未删除或弱化任何失败断言。

## 待裁决

M13 完成，Phase 3 进入 P3 检查点：本报告与 docs/P3_REPORT.md 一并送桥接审查（第 11 条），停等 GPT 裁决，不启动 Phase 4。
