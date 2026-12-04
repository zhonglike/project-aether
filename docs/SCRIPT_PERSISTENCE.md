# 脚本持久化与幂等语义定版（M14 行动项，审查 #9）

日期：2026-12-04。适用：@aether/scripting 执行器/适配器、@aether/runtime 脚本桥、编辑器脚本图 UI。本文件为语义正典；节点注册表 `persistence`/`external` 元数据与 UI 标注与本文件一致。

## 一、事件与效果幂等（M14-T42）

两层独立去重，任一层命中即不重复产生副作用：

1. **执行器事件层**：`durableSeenEvents`（持久集合，永不淘汰，随存档保存）与瞬时 FIFO 缓存（上限 10000，插入序淘汰）。
   - 持久事件：`questComplete`、`pickup`（进度事实），或派发时显式 `durability:'durable'`。
   - **晋升规则**：瞬时事件若本次派发提交了持久副作用（适配器持久键已提交），该事件晋升为持久事件；原子块回滚的副作用不晋升。
   - 瞬时事件（tick/input/custom 等）淘汰后重投会重新执行图——这是明示的瞬时语义；但适配器层同键仍可能去重（见下）。
2. **适配器意图层**：持久意图键（`DURABLE_INTENT_TYPES`：giveItem/completeQuest/setFlag/switchScene/setTransform/setVisible/setPersistentField/npc.talk）永不淘汰并随存档持久化（`durableEffectKeys`）；瞬时意图结果 FIFO 有界 10000，淘汰后同键可重执行。

存档/重启/重放行为：存档保存持久事件集+持久意图键+RNG 状态；读档后旧持久事件重投返回 `duplicate`、零副作用。旧存档（T42 前）单一 seenEvents 迁移时整体按持久集合处理，保证旧进度事件不重发奖。运行时派发的 pickup/questComplete 显式标记 durable；tick/input 为瞬时（其 ID 由持久化的 stepCount 单调生成，正常路径不重用）。

## 二、三路持久化语义（M14-ACTION-03）

| 路径 | 节点/入口 | 语义 | 存档 |
|---|---|---|---|
| 临时运行时修改 | `scene.setComponentField`（UI 标注「临时」） | 只改运行时 renderScene 副本；读档/重启后消失 | 不入存档 |
| 持久进度修改 | `scene.setPersistentField`、脚本变量（var.set/increment）、game.setFlag/giveItem/completeQuest、scene.setTransform/setVisible（覆写重放） | 随游戏存档保存并在读档时重放 | 入存档（scriptState） |
| 场景资产修改 | 编辑器 Inspector / M0 `component.set` 命令（工具上下文经 m0-sink 的脚本意图同属此路） | 写权威场景（WAL/Undo/Redo） | 场景资产本身 |

规则：任务进度、物品状态等需跨重启保留的数据**不得**依赖临时路径；节点注册表以 `persistence: 'transient' | 'persistent'` 标注每个效果节点，编辑器节点面板同步显示标注。`setPersistentField` 覆写记录于 `scriptState.persistentFields`（键 `entity|component|field`），读档时在变换覆写之后重放；原子块回滚同时回滚该记录与渲染场景。

## 三、外部副作用与原子块（审查 #9）

`flow.atomic` 的快照回滚只覆盖场景/物理/NPC/游戏状态。以下节点产生**不可回滚的外部副作用**（注册表 `external: true`）：`audio.playSfx`、`net.sendLocal`、`ui.showMessage`、`physics.applyImpulse`、`npc.talk`、`game.switchScene`。

- **禁止进入原子块**：编译期对原子块 body 可达集（含经 func.call 到达的函数图）做检查，命中外部节点报 `EXTERNAL_IN_ATOMIC` 并定位节点；适配器组内运行时守卫同规则兜底（`EXTERNAL_IN_ATOMIC` 拒绝并触发整组回滚）。嵌套原子块编译期报 `NESTED_ATOMIC`。
- **提交点**：外部副作用的提交点是其节点执行时刻，不可撤销；正确用法是置于原子块 `committed` 输出之后（先原子提交状态，再发外部副作用）。需要补偿时由作者在 `rolledBack` 路径显式处理状态侧补偿，外部已发出的消息/声音无法收回。
- `flow.emitCustom` 不是外部副作用：原子块回滚时其排队自定义事件一并丢弃。`debug.log` 为诊断通道，不在回滚域内（日志保留，属诊断语义）。

## 四、热重载迁移（M15 引用）

脚本状态迁移规则见 docs/M15_ARCHITECTURE.md：同 id 同类型变量迁移、类型变化拒绝切换、持久事件/持久键/RNG 状态随迁移、halted 不迁移。
