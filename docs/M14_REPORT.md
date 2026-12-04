# M14 Visual Scripting 完成报告（桥接审查待发稿）

日期：2026-12-04。状态口径：本报告不自批任何检查点；M14 完成后送 GPT 桥接审查，GPT 裁决即批准门（所有者 2026-12-04 授权）。架构定版（审查 #8）：Graph Editor → Compiler → Validator → Execution Plan → Runtime Executor；场景修改只经 M0 Command Adapter；Graph 永不获得 SceneStore 写权限。

## 段 0：M9-T36 闭环（审查 #8 行动项）

批量删除锁定语义五规则全部落地（commit dfac301）：①锁定对象在事务构建前由纯计划器 `planBatchDelete` 筛选并逐个报告原因（locked / missing / descendant-of-selected / locked-descendant，后者整根跳过并报 blockedBy）；②剩余对象一个原子事务提交；③事务内任一异常整单回滚（M9-T36a/b：锁定/缺失目标使整单拒绝零变化）；④报告区分已删/跳过/失败（结构化 `BatchDeleteReport`，拒绝时保留跳过信息与选区）；⑤Undo 只恢复实删对象、被跳过对象字节不变（M9-T36c/d）。证据：engine-core 142/142（当时）、unit-batch-delete 9 项、e2e-editor-m9 扩展断言（报告内容、revision 恰 +1、Undo 后锁定实体字节一致、locked-descendant 拒绝且 revision 冻结）。M9_REPORT 已补 T36 闭环节。

## 八单元交付与证据

| 单元 | 交付 | 核心证据 |
|---|---|---|
| 1 Graph 数据结构 | `packages/scripting/src/graph.ts`：GraphDocument v1（稳定 ID、formatVersion、未知字段保留、2000 节点/8000 边上限）；节点注册表 55 节点 / 14 类（事件/条件/变量/函数/循环/数学/物理/动画/NPC/UI/输入/音频/网络/调试 + game/scene 效果节点）；网络节点仅本地回环语义（net.sendLocal / event.onLocalMessage，明示非真联网） | M14-T01..T05（往返一致、未知字段保留、非法图定位诊断、注册表完整性） |
| 2 Compiler+Validator | 确定性 ExecutionPlan（planVersion 1、sha256 planHash、源序无关）；验证与执行分离；类型/引用/权限/依赖/循环全检；不支持节点明确报错不静默跳过；非法图不产生计划、永不执行 | M14-T06..T15（计划确定性、TYPE_MISMATCH 定位、PERMISSION_NOT_GRANTED、DATA_CYCLE、循环仅经 loop body、函数跨图环、UNREACHABLE 警告） |
| 3 Runtime Executor | 异步执行器：节点预算（默认 1000）+ 时间预算 + 调用深度 8；for/while 最大迭代（1..10000 编译期钳制）；事件 eventId 幂等（TD-015）；原子块；函数帧；种子随机（确定性）；节点错误只停该图实例、Runtime 继续；取消/超时确定性中止；dispose 与 snapshot/restore | M14-T16..T28；运行时集成 M14-T38..T44 |
| 4 M0 Command Adapter | CommandAdapter：能力授予校验（PERMISSION_DENIED 零副作用）、幂等键去重（有界 10000）、组缓冲原子提交（sink 事务优先、顺序回退停首错）；m0-sink 为唯一引用 CommandExecutor 的桥文件（架构断言测试）；graph.save/graph.delete M0 命令（settings.graphs、核心权威版本递增、结构校验） | M14-T29..T37（未授权零修改、重复键无重复副作用、图效果→M0 revision+1 且 Undo 恢复、锁定目标原子整单回滚）；M14-T33/T34（graph.save 版本/Undo/畸形拒绝零变化） |
| 5 诊断 | 节点级错误（nodeId/stage/code/message）、执行轨迹（节点/输入输出摘要/状态含 rolledBack）、预算用量（budgetUsed/Max）、可复现 traceHash（同图同输入同哈希）；诊断自身有自动化测试（故障注入→轨迹定位断言） | M14-T21..T24；样例 `docs/evidence/m14/trace-sample.json`（下） |
| 6 节点编辑器 UI | 编辑器「脚本图」页：图列表 CRUD、节点画布（拖拽/端口点击连线/连线删除）、按类添加节点、参数编辑（entity/variable/enum/vec3）、变量与能力权限编辑、注释组、实时编译诊断（点击定位节点）、导出/导入 JSON；保存走 graph.save M0 命令（编译有错不可保存）；玩家模式只读 | unit-script-graph 13 项；e2e-editor-m14（v1/v2/Undo/Redo/畸形拒绝/重开持久化/删除）；截图 m14-01..03 |
| 7 真实玩法验收 | GameRuntime 集成：load 编译 settings.graphs（非法图禁用+诊断）、事件以稳定 ID（ev-N）派发、input/tick 派发、确定性模拟时钟、脚本状态入存档（vars/seenEvents/变换覆写重放）、运行时事务快照回滚（场景/物理/NPC） | M14-T38..T44；e2e-m14-gameplay（M0 创作场景+图→实玩：门阻挡→拉杆开门→穿门→拾取→任务链→脚本奖励；图编辑与 M0 Undo 在运行时生效） |
| 8 NL→Graph 子路径 | GraphGenerator 接口 + 不可信输入管线（生成结果必经 parse→compile→权限/预算校验）；确定性规则生成器明确标注为测试夹具（realGeneration:false），非 NL 验证证据 | NL 子路径标 **PARTIALLY VERIFIED**：真实 LLM 生成需所有者凭据（A4 类决定），本段未索取凭据；凭据到达后另行验收 |

## 审查 #8 五验收门逐项回应

- **门 A（Graph 数据结构）**：稳定 ID（节点/边/变量/组）、版本化格式（formatVersion 1，保存/加载往返一致、未知字段保留——M14-T01/T02）、结构诊断定位（M14-T03）、非法图不触发场景修改（编译无计划→运行时不建实例，M14-T38；核心 graph.save 畸形拒绝零变化 M14-T34）。
- **门 B（Compiler/Validator）**：失败定位到节点/边/端口（诊断样例下）；验证与执行分离（compileGraph 纯函数、无副作用）；类型/权限/引用/依赖/循环全检（M14-T07..T13）；不支持节点 UNSUPPORTED_NODE 明确报错（M14-T06）；计划确定性可复现（planHash 源序无关，M14-T06）。
- **门 C（Executor）**：预算（节点数+时间+调用深度，M14-T20）；循环检测与最大迭代（M14-T19/T13）；事件幂等（eventId 去重 + 适配器幂等键，TD-015 闭环见下）；生命周期（dispose 后 dispatch 返回 disposed、snapshot/restore 恢复 vars 与 seenEvents，M14-T28）；异常隔离（节点错误停实例不拖垮 Runtime，M14-T22/T43）；超时/取消确定性（预算中止不误停实例，M14-T20；运行时使用模拟时钟，墙钟负载不影响结果）。
- **门 D（诊断）**：节点级错误带 stage；轨迹含输入/输出摘要与失败阶段（rolledBack 状态）；资源消耗 budgetUsed/Max；同图同输入同 traceHash（M14-T23）；诊断输出自身有测试（故障注入节点→轨迹定位到 boom 且后续节点未执行，M14-T21；样例文件）。
- **门 E（M0 管线/权限）**：注册≠许可（节点注册表不授予能力，图 permissions + 适配器双重校验）；未授权命令拒绝零修改（M14-T29/T36）；重复 commandId/幂等键无重复副作用（M14-T30/T40）；事务语义定版——图内原子块 = 适配器组缓冲，M0 侧映射 submitTransaction 真原子（M14-T37 锁定目标整单回滚），运行时侧快照回滚（M14-T45；审查 #9 将 T42 改配持久化幂等，原子回滚测试改号 T45，断言不变）；非原子效果逐条提交、失败停实例并报告（已执行效果保留，语义明示于下）。

## TD-015 闭环证据

三层幂等：①执行器 eventId 去重（同 ID 重投返回 duplicate、零效果，M14-T17）；②适配器幂等键去重（同键重复意图 deduped 无副作用，M14-T30）；③运行时事件以单调稳定 ID 派发且 seenEvents 随存档持久化（读档后旧事件仍 duplicate，M14-T41）。运行时级：重复 questComplete/pickup 派发不重复发奖（M14-T40：star/coin 各 1，duplicate 报告 ≥2）；M6 既有 once/任务终态守卫保留（talk/pickup/questComplete 自然路径不重复发奖，e2e-m14-gameplay 全链断言）。TECHNICAL_DEBT 中 TD-015 已标 CLOSED。

## 诊断样例（docs/evidence/m14/trace-sample.json，节选）

编译诊断（坏图：未授权 + 类型不匹配 + 缺输入，均定位）：

```
PERMISSION_NOT_GRANTED @give — node give (game.giveItem) requires capability "game.inventory" not declared in graph permissions
TYPE_MISMATCH @flag.value (edge e2) — cannot connect number output "value" to bool input "value"
MISSING_INPUT @flag.value — node flag (game.setFlag) required input "value" is not connected
```

故障注入执行报告：status=error，errors=[{nodeId:"boom", stage:"execute", code:"INJECTED_FAILURE"}]，effects 仅 give 一条（幂等键 `fault:ev-1:give:1`），轨迹 ev→give→boom(error) 后停止、flag 未执行；同事件重投返回 duplicate、零效果；traceHash 可复现（M14-T23 同图两次运行哈希一致）。

## 截图索引（docs/evidence/m14/，真实编辑器 headless Chrome + SwiftShader）

- m14-01-script-graph.png：脚本图画布（开门链/任务奖励两组、连线、端口、编译通过徽标）
- m14-02-node-params.png：选中 Set Transform 节点（高亮与端口全貌）
- m14-03-diagnostics.png：变量编辑、能力权限勾选、编译诊断（计划哈希 a3bd5156…）、导入 JSON

## 回归结果（2026-12-04 全量）

tsc 全仓绿（12 个包/应用）；单测：engine-core 144/144、scripting 35/35、physics 10/10、terrain 15/15、asset-pipeline 19/19、renderer 12/12、runtime 36/36、core-host 30/30、backend pytest 5/5；unit：batch-delete / script-graph / transform-math 全 PASS；E2E：e2e-editor、e2e-editor-m9、e2e-editor-m14、e2e-m14-gameplay、e2e-m9-crossmodule、e2e-terrain、e2e-world、e2e-materials、e2e-assets 全 PASS；IT-01（宿主 SIGKILL 恢复）、IT-03+IT-04 PASS；Player 构建成功。M6 既有玩法（NPC/任务/触发器）回归包含在 runtime 36 项内全绿。

## 本轮修复的真 bug（失败记录保留）

- 未连接可选输入被填类型零值 0，导致 giveItem count=0、var.increment by=0、forLoop step=0 语义错误（M14-T16/T17/T19/T25 首跑失败）；PortDef 增加 default 并定版语义（count/by/step/clamp/random/raycast/setTransform 的 null 跳过）。
- buildIntent 中 `inp(k)` 变量参数调用漏 await，Promise 泄漏进 M0 命令参数（DataCloneError）；已修复并由 M14-T35 覆盖。
- 原子回滚轨迹状态未标 rolledBack（仅写在 outputs）；TraceRecord.status 增加 'rolledBack' 并由 M14-T37/T45 断言。
- 运行时脚本时间预算初版用墙钟 performance.now()，并行负载下超时截断效果链（M14-T39 间歇失败：门开了但消息丢失）；改用确定性模拟时钟（sim 时间在派发内冻结，节点数预算为绑定上限）。
- parseGraph 对缺失变量 initial 填 null，number 变量 increment 触发 TYPE_ERROR 停实例；改为按类型填零值。
- 失败与审查记录全部保留于 git 历史与 docs/reviews/，未删除或弱化任何失败断言（T32 架构断言按 m0-sink 单桥设计修正为「仅 m0-sink 可引用 CommandExecutor」，其余文件仍全禁）。

## 已知限制（如实标注）

- **NL→Graph：PARTIALLY VERIFIED**。只有接口与不可信输入校验管线 + 标注为测试夹具的规则生成器；真实 LLM 生成需所有者凭据，未索取、未验证。
- 网络节点仅本地回环（同运行时内消息总线），不冒充真联网；真联网属后续模块。
- 动画节点只写 Animation 组件状态（clip/speed/playing）；骨骼混合属 M31 PARTIALLY VERIFIED 边界，运行时不做真混合播放。
- 非原子效果逐条提交：中途失败时已提交效果保留（实例停机并报告）；需要全有全无时用 flow.atomic。
- 脚本 setTransform 对 NPC 实体会被 NPC 同步覆盖（NPC 应经 npc.* 节点控制）；拾取物旋转由运行时自旋覆盖。
- 脚本驱动的场景变化经 scriptState.transforms 持久化（变换/可见性覆写）；组件字段覆写（setComponentField）不入存档，读档后不重放。**已由 M14-ACTION-03 闭环（审查 #9）**：新增 setPersistentField 持久路径（scriptState.persistentFields 重放）、setComponentField 明示临时（注册表/UI 标注），三路语义见 docs/SCRIPT_PERSISTENCE.md；节点注册表增至 56 节点。
- 编辑器图编辑为草稿+显式保存（保存走 M0 命令可 Undo）；草稿期拖拽/连线不逐项入 M0 历史。
- 执行器 seenEvents 有界（10000，FIFO 淘汰）；超长会话的极旧事件重投可能重复执行（适配器幂等键同为有界）。**已由 M14-T42 闭环（审查 #9）**：持久事件/持久意图键永不淘汰并随存档持久化，瞬时 FIFO 语义明示，见 docs/SCRIPT_PERSISTENCE.md。

## 状态与后续

M14 标记 IMPLEMENTED（待桥接审查裁决，不自批 VERIFIED）。审查通过后按 Phase 3 顺序进入 M15 Live Preview & Hot Reload（真实进程/Worker 隔离约束见 PHASE3_KICKOFF）。本报告与证据：docs/M14_REPORT.md、docs/evidence/m14/（3 截图 + trace-sample.json）。
