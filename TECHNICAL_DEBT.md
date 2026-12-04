# TECHNICAL_DEBT.md — 技术债务登记

格式：ID / 描述 / 影响模块 / 根因 / 用户影响 / 风险 / 临时方案 / 建议解法 / 优先级 / 状态。分级：CRITICAL/HIGH/MEDIUM/LOW。不删记录掩盖债务。

| ID | 描述 | 模块 | 风险 | 临时方案 | 建议解法 | 优先级 | 状态 |
|---|---|---|---|---|---|---|---|
| TD-001 | P0 文档为架构级定版，API 仅契约骨架，端点级 schema 待 M0 落地时细化 | M0 | 文档与实现漂移 | M0 实现时同步补全 API_REFERENCE | M0 验收含文档一致性检查 | MEDIUM | OPEN |
| TD-002 | headless 渲染验证依赖 SwiftShader 专用 Chrome 参数（--enable-unsafe-swiftshader） | M31/M32 | Chrome 升级可能改参数 | 参数记录于 TEST_RESULTS | M32 测试框架统一封装启动参数 | LOW | OPEN |
| TD-003 | 探针代码在 /tmp/aether-probe（临时盘），已复制关键件到 docs/evidence/p0/ | — | 临时盘文件丢失 | 证据已归档 | 无需处理 | LOW | CLOSED |
| TD-004 | 混合 LOD 相邻分块接缝未测（LOD1 邻 LOD4、四分块交汇不同 LOD） | M1 | 远景裂缝/法线突变 | 裙边遮盖 | 补混合 LOD 接缝测试（桥接 #2 非阻塞项） | MEDIUM | OPEN |
| TD-005 | 分块边界编辑双侧同步、卸载重载边界一致未专项测 | M1 | 边界高度不一致 | 共享边界顶点 | 补边界编辑测试 | MEDIUM | OPEN |
| TD-006 | 地形编辑后碰撞失效、角色跨分块移动、站立角色下地形变更未测 | M1/M6 | 穿透/卡住 | 高度场重建 | M6 角色测试时覆盖 | MEDIUM | OPEN |
| TD-007 | 地形全图常驻内存；实测规模上限 257×257，未做大世界内存/性能测量与流式进出 | M1 | 大地图内存增长 | 明确标注实测边界 | 大世界性能测量 + 流式加载排期 | MEDIUM | OPEN |
| TD-008 | 地形色彩偏淡（雪线过低+环境光） | M1 | 视觉质量 | — | 调色：雪线按高度比例、splat 权重调优 | LOW | OPEN |
| TD-009 | M3 建筑为程序化盒体、道路无贴图、桥无拱形结构 | M3 | 视觉真实感 | 程序化生成 | M16 资产库接入后替换；道路贴图 M33 材质扩展 | LOW | OPEN |
| TD-010 | Windows 单写者为 O_EXCL 降级回退（无 LockFileEx 等价保证） | M0 | Windows 上单写者保证弱于 Linux | mechanism 显式标注 | [WIN] LockFileEx 辅助进程（待 PC 配对） | HIGH | OPEN |
| TD-011 | M3 极端地形测试未补：陡坡/急弯/窄路/跨 LOD 分块道路、河流汇湖/穿路/穿桥/分块边缘、桥两端高差/坡面桥墩/连接角异常（桥接审查 #3 M3 行动项） | M3 | 边界地形下审计漏检/误检 | 现有 WB-T01..T10 常规地形覆盖 | 补极端地形 WB 测试集 | MEDIUM | NOT STARTED |
| TD-012 | M3 空间审计器合法接触误报未专项测（桥墩-地面、建筑地基-地形、道路-桥梁合法接触不得判重叠）；大规模实体审计复杂度未测（现基线 318 实体） | M3 | 误报噪声/大世界审计变慢 | OBB SAT + 接近区豁免（桥引道 4m） | 补合法接触误报测试 + 实体规模性能测量 | MEDIUM | NOT STARTED |
| TD-013 | M3 自动修复事务原子性 | M3 | 修复中途失败留半成品 | 一键修复改单事务（WorldPanel fixIssue→submitTransaction）；M9-T07 失败注入全回滚、M9-T08 Undo 恢复修复前状态逐字节 | 已闭环（M9 U5，2026-12-04） | MEDIUM | CLOSED |
| TD-014 | M6 生命周期边界未补：快速连续场景切换、sceneSwitch 中途失败半切换、restart 监听器/物理对象清理、暂停期 NPC/触发器/计时器全冻结专项断言（桥接审查 #3 M6 行动项） | M6 | 重复创建 Player/NPC、半切换状态 | RT-T08/T10 基础覆盖 | 补生命周期边界测试集 | MEDIUM | NOT STARTED |
| TD-015 | M6 重复事件幂等未专项测：talk/pickup/questComplete 重复触发、已完成任务重复交互不重复发奖（现 pickup once + 任务状态机部分覆盖） | M6 | 重复发奖/重复副作用（M14 脚本化后风险放大） | once 标记 + 任务 complete 终态 | 补事件幂等测试；M14 执行预算/幂等策略前置 | MEDIUM | CLOSED（2026-12-04 M14：执行器 eventId 去重+适配器幂等键+运行时稳定 ID 派发与存档持久化；M14-T17/T30/T40/T41；seenEvents 有界 10000 已由 M14-T42 闭环（持久事件/持久键永不淘汰+随存档）） |
| TD-016 | M6 玩家物理边界未补：斜坡/台阶/窄门洞/低天花板/悬崖边缘、动态刚体堆叠/移动平台、站立地形被抬高/降低时碰撞更新（与 TD-006 关联）（桥接审查 #3 M6 行动项） | M6 | 穿透/悬空/陷入地面 | 扇形射线+扫掠钳制（CC-T01/T02） | 补玩家物理边界测试集 | MEDIUM | NOT STARTED |
| TD-017 | M6 NPC 边界未补：寻路目标不可达/动态阻挡/场景切换后目标消失、追击中暂停-恢复-存档-读档（桥接审查 #3 M6 行动项） | M6 | NPC 卡死/状态不一致 | A* 无路径时停留（未专项断言） | 补 NPC 边界测试集 | LOW | NOT STARTED |
| TD-018 | M6 双 Player 实例同写一存档未处理：localStorage 后写覆盖先写，无跨实例协调 | M6 | 存档互相覆盖 | 单实例假设（桌面单窗口） | 评估 BroadcastChannel/存储事件协调或明确单实例声明 | LOW | NOT STARTED |
| TD-019 | flock-cli WAL 回退路径未做与 python-fcntl 同等级故障注入（shell 持锁父进程与 dd 等写入子进程关系未证，审查 #6 标 NOT VERIFIED） | M0 | 回退路径被误认为已验证等价 | PLATFORM_SUPPORT 显式标 NOT VERIFIED、不作受支持路径启用 | 补 T19 级故障注入（持锁父进程死亡/子进程写入时序/接管竞态）并复审后才可升级标注 | MEDIUM | NOT STARTED |
| TD-020 | M15 预览帧每帧发送全实体变换列表（PreviewFrame.entities 全量），大场景带宽/CPU 浪费。影响模块：M15 预览（packages/preview protocol/host-core buildFrame、编辑器 PreviewPanel 渲染）。触发条件：实体数百级以上场景开启预览并持续步进。风险等级：LOW——仅性能（帧序列化与传输开销随实体数线性增长，SwiftShader 下叠加帧延迟）；不影响数据完整性、权限与安全，稳定性影响限于预览帧率下降。临时规避：小场景足够（M15 实测 7 实体）；大场景可降低预览步进频率。关闭条件：增量帧（仅变化实体）+ 帧合并落地，并以 ≥500 实体场景预览测试验证帧体积/延迟预算 | M15 | 大场景预览帧延迟 | 小场景足够（实测 7 实体） | 增量帧（仅变化实体）+ 帧合并 | LOW | OPEN |
| TD-021 | M15 预览地形变更走保状态全量重载（checkpoint→load→restore），非地形增量 patch。影响模块：M15 预览（runtime patchScene fullReload 信号、preview host-core scenePatch）。触发条件：预览运行中编辑地形（笔刷/生成/导入）。风险等级：LOW——重载期间预览短暂中断（状态经 checkpoint 保留，M15-T12 覆盖）；不影响数据完整性（权威场景不经预览回写）、权限与安全。临时规避：保状态重载（玩家位姿/背包/脚本状态保留）。关闭条件：地形网格增量更新（高度场局部重建+碰撞局部刷新）落地，并以测试验证地形编辑不触发 fullReload 且状态保留 | M15 | 地形编辑时预览短暂重载 | checkpoint 保状态重载 | 地形网格增量更新（高度场局部重建） | LOW | OPEN |
