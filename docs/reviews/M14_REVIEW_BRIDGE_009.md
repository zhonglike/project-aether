# M14 最终验收裁决（桥接第 9 条）— ChatGPT 裁决存档

日期：2026-12-04 13:51 CST。原对话「AI游戏引擎功能规划 (3)」上下文已满，按所有者指示点「新聊天」续审：新对话「AI游戏引擎功能规划 (4)」ChatGPT review bridge (private conversation, link withheld)（后续桥接走新对话）。审查者未访问仓库/未亲自复跑测试，裁决基于报告证据（含主 Agent 独立复跑 scripting 35/35、runtime 36/36）。

## 正式裁决（所有者授权代行批准）

- **M9-T36：PASS 正式关闭**（预筛选/报因/单事务/整单回滚/Undo 精确恢复；锁定子孙处理获认可）。
- **M14：PASS WITH ACTIONS 批准**。A Graph PASS、B Compiler/Validator PASS、C Executor PASS WITH ACTIONS、D 诊断 PASS、E M0 权限 PASS WITH ACTIONS。
- **M15：批准开工**；M13 等待 M15 裁决；P3 未到达、不得自行批准。
- NL→Graph PARTIALLY VERIFIED 接受；网络回环、动画组件状态、非原子逐条语义、seenEvents 上限、flock-cli/Windows NOT VERIFIED 均维持标注。

## M14 行动项（非阻塞、持续跟踪）

- **M14-ACTION-01 / 新增 M14-T42**：seenEvents 10,000 上限——明确淘汰策略、淘汰后旧事件持久化识别、存档加载/重启/重放去重行为；重要副作用（任务完成/拾取/发奖）不得仅依赖可淘汰内存集合，用持久化幂等记录，普通瞬时事件可用有界缓存；T42：超 10,000 事件后重放旧 eventId 验证重要副作用不重复。
- **M14-ACTION-02 / 新增 M14-ACTION-03**：setComponentField 持久化边界——区分临时运行时修改/应随存档的进度修改/编辑器资产修改；文档与节点 UI 标明语义；任务进度等不得依赖临时覆写；后续提供明确持久化节点或接口。
- 外部副作用（音频/网络等）不得默认视为可由 flow.atomic 快照回滚：定义禁止规则、提交点或补偿机制（M15 不得扩大该假设）。

## M15 五方面 + M15-T01（审查 #9 验收设计）

1. 真实隔离：Worker/独立进程/明确故障边界；预览崩溃不拖垮编辑器、不污染正式 Runtime；拒绝 try/catch 伪隔离。
2. 热重载正确性：Compile/Validate 通过后才切换；失败回滚最后有效版本；编辑资产 hash 不变；新旧计划不同时产生重复副作用。
3. 运行状态迁移：旧实例停止、在途事件、变量/函数帧/脚本状态迁移语义；不兼容状态明确拒绝而非静默清空。
4. 资源释放：重复热重载无监听器/定时任务/引用持续增长；取消与超时路径释放；重复初始化不产生重复订阅。
5. 真实崩溃注入：启动期/执行中/提交前/提交后/连续崩溃重启，每场景验编辑器存活、Runtime 状态、资产 hash。
- **M15-T01 热重载原子切换**：Compile → Validate → Prepare New Runtime → Quiesce Old → Atomic Swap → Dispose Old；Prepare 失败不影响旧 Runtime；切换失败回最后有效计划；Dispose 失败旧实例不得继续执行；切换有明确线性化点。

## Muse 处置（2026-12-04）

接受裁决。M14 行动项先行闭环（T42 持久化幂等+A03 边界+外部副作用规则），随后 M15 按五方面+M15-T01 实施；桥接后续走新对话 (4) 并已更新记录。
