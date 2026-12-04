# M31 / M6 边界说明（RC-P1-03）

M31 提供**引擎级系统原语**；M6 组装**完整游戏运行时**。M6 只组合 M31 原语，不重复实现子系统。

## M31（引擎级，已交付，PARTIALLY VERIFIED）

| 系统 | M31 提供 | 状态 |
|---|---|---|
| 渲染 | IRenderBackend + Three WebGL2（PBR/阴影/拾取/截图/性能计数） | VERIFIED（WebGL2）；WebGPU/光追/升级 NOT IMPLEMENTED |
| 物理 | Rapier 世界、场景建体、碰撞事件、射线、角色控制器原语 | VERIFIED（单元/场景测试） |
| 动画 | GLTF 播放（AnimationMixer）、动画状态机 | PARTIALLY VERIFIED（无骨骼样本实测混合） |
| 音频 | 总线、3D 声源、混响（WebAudio 图） | PARTIALLY VERIFIED（真实播放待浏览器实测） |
| NPC | 感知、A* 导航、FSM、行为树、效用评分 | VERIFIED（原语级测试）；完整行为组装归 M6 |
| 游戏 UI | Widget 模型 + HUD 骨架 | IMPLEMENTED（模型级） |
| 模板 | 10 类场景模板（数据） | VERIFIED（序列化往返） |

## M6（游戏运行时，Phase 2）

- 游戏循环：固定步进驱动物理+动画+NPC+脚本钩子；启停/暂停/单步。
- 玩家：第一/三人称控制器（组合 M31 角色控制器 + 相机 rig + 输入映射）。
- 交互系统：射线交互、拾取、物品栏、基础任务（目标/完成条件）。
- NPC 行为组装：用 M31 感知/导航/FSM 组装巡逻/追击/对话等完整行为。
- 存档/读档：运行时状态快照（玩家位置/物品/任务/NPC 状态）与场景数据分离存储。
- 游戏 UI 运行时：HUD 渲染绑定（DOM）、菜单、暂停。
- 场景切换：多场景加载/卸载、出生点衔接。
- Player 外壳：独立运行入口（apps/player），完整 Demo 可脱离编辑器运行。

## 明确不属于 M31 的宣称

WebGPU 后端、硬件光追、DLSS/FSR 类升级、真实音频播放验证、骨骼动画混合验证、完整 NPC 行为系统——在获得对应证据前一律标 NOT IMPLEMENTED / PARTIALLY VERIFIED，不得标 VERIFIED。
