# M9 Customization Editor 完成报告（桥接审查待发稿）

日期：2026-12-04。状态口径：本报告不自批任何检查点；M9 完成后送 GPT 桥接审查，GPT 裁决即批准门（所有者 2026-12-04 授权）。映射口径确认：M15/M13/M14 约束映射按桥接 #7 存档不变（M15 真实进程/Worker 隔离、M13 检测/修复分离+误报测试、M14 核心先行+NL 不可信输入校验），M9 阶段未提前实施 M27/M32。

## 九单元交付与证据

| 单元 | 交付 | 核心证据 |
|---|---|---|
| 1 盘点对齐 | 差距表 16 项（复用 M0 管线/M30/Mirror/M1/M3 面板，不重建） | `docs/evidence/m9/GAP_ANALYSIS.md`；commit ff2b160 |
| 2 选择与 Gizmo | 多选（Ctrl 切换/Shift 框选）、TransformControls 质心代理、拖动本地预览、松手单事务提交、Esc 取消零命令、吸附、World/Local 空间、Center/Pivot 枢轴、剪切检测警告 | e2e-editor-m9（取消零命令/提交恰一事务/Undo/Redo）；`tests/unit-transform-math.mts`（往返/剪切/相对变换/吸附边界 15 项）；截图 m9-01/02 |
| 3 Hierarchy | entity.setFlags（visible/locked/layer）、锁定守卫、成组/解组/重挂载单事务、层级视图过滤（本地） | M9-T01..T06、T23..T25；e2e 分组/锁定拒绝/层持久化 |
| 4 Inspector | 注册表 schema 驱动编辑器（vec3/数值/布尔/颜色/字符串/assetRef/any JSON）、本地校验拒绝不提交、多选共同组件混合值、组件增删 | e2e U4（越界本地拒绝 revision 不变）；M9-T26..T28 |
| 5 变换操作 | 复制子树、批量删除（M9-T36 五规则定版，见下）、世界空间对齐（min/center/max，含吸附与旋转父级）、快捷键 | M9-T07..T09、M9-T36a..d；e2e U5 + 旋转父级对齐断言；unit-batch-delete |
| 6 Prefab | define/instantiate/setOverride/revertOverride/update/delete；确定性成员 ID；更新单事务原子传播、覆写保留、锁定成员整单拒绝、版本冲突拒绝 | M9-T10..T15、T31..T33；e2e U6；截图 m9-03 |
| 7 预设与模式 | preset.save/apply/delete；settings.runtime 接入 GameRuntime 玩家控制器；开发者/玩家双模式、玩家模式全路径守卫 | M9-T16..T18；RT-T17（参数改变位移）、RT-T18（编辑/运行隔离）；e2e U7 + 玩家撤销惰性断言；截图 m9-04/06 |
| 8 JSON 配置与 MOD | scene.importConfig（原子、未知字段保留、版本/格式/深度/原型污染/冒号 ID 守卫）；导出 JSON；MOD 配置级定版（install/enable/setSetting/uninstall/模板实例化；启用 MOD 的 runtime 参数真实合并） | M9-T19..T22、T34；`docs/MOD_INTERFACE.md`；e2e U8；截图 m9-05 |
| 9 验收 | 全流程 E2E、跨模块闭环、故障/长时测试、全量回归、多角度截图 | 见下 |

## 桥接 #7 验收门补充逐项回应

- **单元 2**：World/Local 空间切换（工具栏按钮，TransformControls.space）；Center/Pivot 枢轴（代理定位质心或主选中实体原点）；剪切边界定版——`shearAmount/hasShear` 检测，TRS 不可无损表示剪切时位置精确、旋转/缩放近似且界面明示警告（unit-transform-math 验证检测与位置精确性）；Snap 开关/步长（平移/角度/缩放三步长，step≤0 禁用，边界单测）；多选相对变换保持（单测 + e2e 偏移不变断言）；预览/取消/提交命令级断言（e2e：取消 revision 不变、提交恰 +1）。
- **单元 3**：自引用与 A→B→C→A 环拒绝零修改（M9-T23）；删父策略定版为「子节点提升重挂载到祖父级」（M9-T24，Undo 恢复）；拖拽重挂载失败零修改（M9-T25 前半）；多选跨父级单事务（M9-T25 后半，revision +1）。
- **单元 4**：字段类型/范围经注册表校验，无效拒绝时 revision 与状态字节不变（M9-T28）；字段版本冲突——过期 baseRevision 触碰冲突足迹返回 CONFLICT 零修改、非冲突自动 rebase（M9-T26，编辑器对 CONFLICT/RESYNC_REQUIRED 同步后重试一次）；组件增删 Undo/Redo 完整恢复（M9-T27）。
- **单元 5**：批量任一失效全回滚（M9-T09）；对齐/吸附/坐标空间一致性（e2e 吸附对齐 2.5、旋转父级下世界 X 对齐）；变换数学单测覆盖逆变换往返（修复了 invert() 真 bug，见下）。
- **单元 6**：模板默认值与实例覆写严格区分（覆写记录在 PrefabInstance.overrides，模板不含覆写）；覆写删除=revertOverride（字段/组件/全量三级，M9-T11）；模板新增/变更传播到未覆写实例、覆写胜出（M9-T32）；字段类型变化——注册表类型固定，错误类型覆写被拒零修改（M9-T33 后半）；模板版本冲突——expectedVersion 不符拒绝（M9-T33 前半）；冲突策略定版——模板删除的组件若有实例覆写则保留覆写数据不静默丢弃（M9-T32）；Undo 恢复模板版本+实例数据+覆写记录（M9-T32/T31）。
- **单元 7**：编辑/运行隔离——GameRuntime.load 深拷贝场景快照，运行/存档/读档不回写编辑资产（RT-T18 字节级断言）；运行时参数可改/只读定版——`settings.runtime` 与 `settings.playerConfig` 仅开发者模式可写，玩家模式的玩家配置为会话本地预览不写场景；玩家模式不可绕过——UI（编辑控件隐藏）、快捷键（Delete/Ctrl+D/Ctrl+G 走 store 守卫、Undo/Redo 惰性）、编辑器 API（submit/事务/字段/预设/删除全路径 PLAYER_MODE 拒绝、revision 冻结，e2e 断言）、核心 API/IPC（无 grant actor PERMISSION_DENIED，M9-T06；后端 grants 强制）；拒绝命令零修改（e2e revision 冻结断言）。
- **单元 8**：Schema 版本与迁移——导出含 format=aether-scene-config、version=1；导入接受 v0/v1（同形态）、拒绝更高版本与未知 format（M9-T34）；未知字段往返（M9-T19/T20）；损坏/非法/恶意输入——`__proto__` 等原型污染键、深度 >40、冒号实体 ID（与 Prefab 成员 ID 命名空间冲突）全部拒绝零修改（M9-T34）；MOD 仅配置级（无代码执行，`docs/MOD_INTERFACE.md`）。
- **单元 9**：综合 E2E（e2e-editor-m9 全单元断言）；真实场景多角度截图 6 张（下）；故障恢复——M0 WAL/恢复测试组（store/wal-epoch/wal-lock）随全量回归通过，跨模块专项含关/开场景重启核对；长时间操作——60 次连续编辑全撤销回初始字节、全重做回终态（M9-T30）；TD-013 闭环见下。
- **全局事务语义**：提交一次=一次逻辑修改（各 e2e revision +1 断言）；取消零命令（Gizmo Esc）；拒绝零变化（M9-T28/T33/T34 字节级）；批量任一失败全回滚（M9-T09）；重复 commandId 无重复副作用、同 ID 异载荷 IDEMPOTENCY_KEY_REUSE（M9-T29）；Undo/Redo 恢复层级与 Prefab 元数据（M9-T31）。

## 跨模块专项 M9→M0→M3→M9（TD-013 闭环证据）

`tests/e2e-m9-crossmodule.mts` 全过：建路×2+桥 → 审计干净 → 选桥 Gizmo 横移 14m（M9 预览→M0 恰一事务，桥组件几何随动）→ M3 审计检出 BRIDGE_DISCONNECTED（新增检查：桥端距最近路点 >4m）→ 一键修复（buildFixCommands 删+重建吸附路端，单事务 revision +1）→ 审计干净 → Undo 修复（断连复现）→ Undo 原始编辑（连接恢复、几何回原端点）→ 关/开场景重启 revision 与状态哈希一致。两次 Undo 边界与事务记录一致；修复全程经 M0 命令管线，不绕管线。TD-013 自 U5 起以单事务实现，本专项为其闭环证据；TECHNICAL_DEBT 中 TD-013 已标 CLOSED。

世界几何语义定版（本轮确立）：Road/River/Bridge 几何存于组件世界坐标、Transform 为锚点；Gizmo/对齐移动此类实体时平移组件几何（同事务），渲染/审计/地形垫层保持一致。

## 截图索引（docs/evidence/m9/，真实编辑器 headless Chrome + SwiftShader）

- m9-01-overview.png：总览（地形+小镇+选中高亮+Gizmo+层级+检视器混合值）
- m9-02-gizmo-close.png：Gizmo 近景与变换工具栏（吸附/对齐）
- m9-03-prefab.png：Prefab 面板（Shrine v1、2 实例）与视口选中框
- m9-04-mode.png：预设/模式面板（预设、运行时参数、玩家默认配置）
- m9-05-config.png：配置/MOD 面板（导出/导入、Demo Mod）
- m9-06-player-mode.png：玩家模式（徽标、Gizmo 分离、编辑控件隐藏、本地玩家配置）

## 回归结果

全量回归日志：`docs/evidence/m9/regression-2026-12-04.log`。结果：engine-core 138/138、terrain 15/15、asset-pipeline 19/19、physics 10/10、runtime 29/29、renderer 12/12、core-host 30/30、backend pytest 5/5、tsc 9 包全绿、Player 构建成功；E2E：e2e-editor / e2e-assets(M2) / e2e-materials(M33) / e2e-terrain / e2e-world / e2e-editor-m9 / e2e-m9-crossmodule / unit-transform-math / IT-01（宿主 SIGKILL 恢复哈希一致）/ IT-03+IT-04 全 PASS。M0 管线/序列化/Undo 回归包含在 engine-core 138 项内全绿。

## 本轮修复的真 bug（失败记录保留）

- transformMath.invert() 公式错误（inv*delta 偏差 6）——旋转父级下 Gizmo/对齐数学受影响；已重写为余子式逆并加单测。修复前旋转父级对齐未被旧测试覆盖。
- 桥审计初版按实体 Transform 计算端点，与渲染语义（组件坐标）不一致导致 WB-T03 回归失败；已按世界几何语义定版重做（几何随 Gizmo 平移、审计查组件坐标），WB-T03 恢复全绿。
- 失败与审查记录全部保留于 git 历史与 docs/reviews/，未删除任何失败断言。

## 已知限制（如实标注）

- Gizmo 旋转/缩放在旋转父级+非均匀缩放组合下含剪切近似（位置精确，界面警告）；框选为中心投影判定（大物体边缘不精确）。
- Mirror 同步仍为 1s 轮询（WebSocket 未做，非 M9 硬性项）。
- 玩家模式编辑器内为配置预览；真实运行预览属 M15。
- Prefab 嵌套在 define 时拍平；prefab.update 在任一成员锁定时整单拒绝（定版策略）。
- flock-cli 回退 NOT VERIFIED（TD-019）、Windows LockFileEx 未验证（TD-010）；Windows 导出仍门控。
- VM 无 GPU：截图为 SwiftShader 渲染，帧率/高级渲染不在本机验收范围（KI-ENV-1/2）；真机视觉验收待所有者 PC。
- 桥连接检查仅在场景有道路时启用（无路场景的桥按地形垫连接语义，不误报）。

## 审查 #8 行动项 M9-T36 闭环（2026-12-04）

批量删除锁定语义按五规则定版并验证：①锁定对象在事务构建前筛选并逐 id 报告原因（locked/missing/descendant-of-selected/locked-descendant，`apps/editor/src/batchDelete.ts` 纯计划函数）；②剩余未锁定对象以一个原子事务提交（统一走 submitTransaction）；③剩余对象任一异常（事务中含锁定/缺失目标）整单拒绝、revision 与状态字节不变（M9-T36a/b）；④结果报告结构化区分已删/跳过/失败（store.lastBatchDelete + 文案明示，失败不伪装部分成功）；⑤Undo 只恢复实删对象，锁定对象删除+撤销后字节一致（M9-T36c、e2e 断言）。严格化定版：所选根的子树含锁定实体时该根整体跳过（locked-descendant）——删除根会重挂载锁定子级，等于改动锁定对象；核心单删父级仍按 M9-T24 提升策略，Undo 精确恢复锁定子级 parentId（M9-T36d）。证据：engine-core 142/142（M9-T36a..d）、unit-batch-delete 9 项、e2e-editor-m9 T36 断言全过。
