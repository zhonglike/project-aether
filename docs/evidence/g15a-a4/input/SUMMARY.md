# G15-A A4 Input 证据摘要

证据等级：注入事件流（录制/重放）+ 真实 A2 权威执行器（dev 依赖）。
真实输入设备：NOT VERIFIED（本机无显示环境，见 `input-smoke.log`）。

## 分层结构（aether-input）

原始事件（`RawEvent`：键/鼠标/滚轮/修饰键/指针锁定/焦点，键码用
DOM `e.code` 同名串）→ 映射（9 玩家动作对齐 TS
`packages/runtime/src/input.ts`：moveForward/moveBack/moveLeft/
moveRight/jump/sprint/interact/pause/cameraToggle + DEFAULT_BINDINGS；
编辑器动作 DeleteSelected/Undo/Redo/Save）→ 焦点
（Player/Editor/None，动作按焦点隔离）→ 输入状态快照
（`InputSnapshot`：held/pressed 边沿 + look 累积，poll 清边沿）→
意图（`derive_intents` 纯函数，只读 `WorldView`）→ A2 命令信封
（`bind_intent` 产 `{commandId, actor, baseRevision, type, params}`，
经 `CommandSink` 提交；输入层无权威直写，`tests/api_review.rs`
扫描源码拦截 authority/Executor 引用与可变世界访问）。

语义要点：按键 repeat 不重触发 pressed；失焦/切焦点释放全部按键
并丢弃未 poll 的 look（TS `releaseAll` 不清 look，此为登记差异）；
look 仅指针锁定 + Player 焦点时累积（0.0025 rad/px，右移 yaw 负、
上移 pitch 正）。不可绑意图具名拒绝：`INTENT_NOT_COMMAND`
（Undo/Redo/Save）、`INTENT_NO_TARGET`（删除无选中）。

PlayerMove 绑定为 A4 证明绑定（`component.set` Transform，
速度 4、疾跑 ×2、dt 1/60、跳 +0.6y）；生产运动由物理层消费意图，
此绑定不冒充生产运动模型。

## 重放证据（`replay.json`，`examples/replay_evidence.rs`）

脚本流：W 前进 30 步 + 转头 + 跳 + 交互 + 相机切换 + 编辑器删
prop + 暂停，共 36 步、14 事件。两跑结果逐字一致：

- intentHash（两跑）：`1bccaf8a29d4ff5977e7a6634d113a8eeb016311339ab3025962d0d12f6b034f`
- authorityHash（两跑）：`06f4b740f833d0b15d119539acf1456b8a5e1cda6fcf5d4baf8b549e0029cc90`
- logHash：`7e6631cc530cb864b40ebea662268ee6c85e902f98f8b8dd04e44f4df59c715e`
- 提交 37 条命令、拒绝 0、revision 37（两跑一致）

测试面：`pipeline_semantics`（边沿/repeat/失焦释放/焦点隔离/
Ctrl 绑定/look 锁定）、`replay_log`（录制→序列化往返→两跑重放
哈希一致、畸形日志拒绝）、`api_review`（无权威直写）、
`replay_authority`（真执行器：玩家 z<-1、interactions=1、
cameraMode=first、paused=true、prop 已删；不可绑意图具名拒绝且
revision 0）。

## 真实设备冒烟

`input-smoke`（bin）：winit 开窗收集真实事件 10s 打印快照/意图。
本机无显示环境实际报错见 `input-smoke.log`。
真实键盘/鼠标设备路径：NOT VERIFIED。

## NOT VERIFIED 清单（输入）

- 真实输入设备（键盘/鼠标/手柄）：NOT VERIFIED（仅注入事件流）。
- winit 真实窗口事件投递：NOT VERIFIED（无显示环境）。
- PlayerMove 生产运动模型：未实现（A4 证明绑定，物理层另行消费）。
- 手柄/触摸/IME：未实现。
