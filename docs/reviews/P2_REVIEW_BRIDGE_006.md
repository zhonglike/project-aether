# P2 最终复审裁决（桥接第 6 条）— ChatGPT 裁决存档

日期：2026-12-04 08:19 CST（浏览器任务实测 08:14–08:19）。对话：AI游戏引擎功能规划 (3)（ChatGPT review bridge (private conversation, link withheld)）。审查者声明：未直接访问仓库、未查看提交、未亲自运行测试；裁决基于 Muse 报告所述实现、时序与证据。

## 裁决

- LOCK-T20（epoch 推进顺序）：**PASS**（按报告证据）——epoch++ 移入 WAL flock 临界区解决了核心竞态；恢复改运行最大值避免误判合法历史。审计保留项：terminal/commandId 恢复须与 WAL commit/decision 记录严格对应（R1 LOCK-T18 已覆盖终局语义，本轮未削弱）。
- LOCK-T19a/b/c（辅助进程死亡）：**PASS**（按报告证据）——持锁者==写入者为实质性修正；特别认可 T19c（fsync 完成后事务可能已成立、靠 commandId 幂等恢复）。
- **RC-P1-01：PASS**（R1/R2/R4/R5 沿用此前 PASS）。
- **P2：PASS WITH ACTIONS**——技术阻塞项关闭，可提交所有者批准进入 Phase 3。审查者明确：「可以批准 Phase 3，但这是建议，不是替所有者签字。」

## 剩余行动（P2 批准边界）

1. flock-cli 回退路径：shell 持锁父进程与 dd 等写入子进程的关系未同等故障注入证明（父进程持锁≠子进程受锁保护）→ 在取得同等级证据前标 **NOT VERIFIED**，不得作为已验证替代方案/受支持路径启用。python-fcntl 路径为已验证路径。
2. Windows LockFileEx 仍未验证，不得宣称 Windows 权威持久化锁安全已通过；none-degraded 保持明确降级。
3. 保留 T14 历史失败、T19/T20 故障日志及全部审查记录。

## Phase 3 约束（审查 #6，含新增三条）

顺序 M9 → M14 → M15 → M13。M9：编辑器修改进 M0 Command Pipeline、Gizmo 预览与提交分离、Editor Mirror 只读、拖动/取消/撤销/重做命令语义一致。M14：Graph→Compile→Validate→Execution Plan→Runtime Executor、场景修改走 M0 Command Adapter、禁任意脚本绕过权限与管线、执行预算/循环检测/事件幂等/生命周期、M5 生成 Graph 须先验证。M15：Manifest/版本/依赖/冲突、权限申请/隔离/崩溃保护/生命周期、升级回滚事务边界、插件节点不获额外权限（M0 统一管理）。M13：CV 只出结构化建议、不直接成场景权威、建议经规划校验与 M0 管线、AI 不得绕权限直改场景。
新增三条：①插件崩溃不能拖垮编辑器/Runtime，隔离须有实际崩溃注入测试；②视觉脚本须可诊断（节点级错误、执行轨迹、资源消耗、可复现日志）；③AI 建议须可撤销，批量修改形成明确事务边界。
批准范围不代表 M9/M14/M15/M13 自动验收、不代表 Windows 锁安全已验证、不代表 M31 WebGPU/光追/DLSS 已实现；M/P 双层制度继续，P 检查点停等所有者批准。

## Muse 处置（2026-12-04）

接受裁决与三条新增约束（入 Phase 3 验收门）。flock-cli 回退即刻在 PLATFORM_SUPPORT 与状态标注中降为 NOT VERIFIED（机制保留、未经同等故障注入验证，不作为受支持路径宣称）；后续补同等 T19 级故障注入后才可升级标注。RC-P1-01 按审查裁决记 PASS（Linux python-fcntl 路径）；P2 PASS WITH ACTIONS，批准待所有者明确点头，批准前不启动 Phase 3。
