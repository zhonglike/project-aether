# M9 单元 1：现有编辑器盘点与差距表

日期：2026-12-04。方法：逐文件核查 apps/editor/src（App/store/Viewport/api + Material/Terrain/World 面板）、packages/engine-core commands/scene/executor、packages/renderer three-backend、后端 API（apps/editor/src/api.ts 所见路由）。不重建已有能力，只补缺口。

## 已有能力（复用，不重建）

| 能力 | 现状 | 证据 |
|---|---|---|
| 权威命令管线 | Core Host 权威 + Editor Mirror 只读（1s 轮询 delta 同步）；submit/transaction/undo/redo API 齐备 | store.ts submit/submitTransaction(scatter)/undo/redo；executor 权限 epoch+capability |
| 基础命令 | entity.create/delete/rename/setParent/setTags、component.set/remove、scene.setSetting、terrain.*、world.*、asset.place | commands.ts BUILTIN_COMMANDS |
| 组件注册表 | Transform/MeshRenderer/Light/Camera/Collider/Rigidbody + M3/M6 组件，字段 schema（类型/默认/范围）+ validate | scene.ts ComponentRegistry |
| 视口 | ThreeBackend 渲染、OrbitControls、点击拾取（backend.pick）、地形笔刷/世界路径工具、深链 ?cam=&target= | Viewport.tsx；three-backend pick/pickPoint |
| 隐藏渲染 | renderer 已尊重 entity.visible!==false | three-backend.ts:185 |
| Hierarchy | TreeView 树形展示+单选、实体计数、新建实体 | App.tsx buildTree/TreeView |
| Inspector | 组件字段只读展示、JSON 查看、重命名/删除按钮 | App.tsx 右栏 |
| 事务先例 | scatterVegetation 用 submitTransaction 原子提交 | store.ts |
| E2E 模式 | tsx 驱动真实 editor store+api 对活后端断言 | tests/e2e-editor.mts |

## 差距表（M9 交付清单逐项）

| # | M9 交付项 | 现状 | 缺口 | 单元 |
|---|---|---|---|---|
| 1 | Scene View 点选 | 有（单选） | 多选（Ctrl 切换）、框选、选中高亮 | U2 |
| 2 | Gizmo 平移/旋转/缩放 | 无 | TransformControls+预览/提交分离+取消零命令+吸附 | U2/U5 |
| 3 | Hierarchy 树/重命名 | 有（单选树+右栏重命名） | 多选、行内重命名、隐藏/锁定开关、分组、图层、改父级 | U3 |
| 4 | 隐藏/锁定 | 渲染层支持 visible；无命令 | entity.setFlags 命令+锁定编辑守卫（核心 validate） | U3 |
| 5 | 分组/图层 | 无 | 分组=组实体+setParent 事务；图层=entity.layer+视图过滤 | U3 |
| 6 | Inspector 编辑 | 只读 | schema 驱动字段编辑器、类型校验、拒绝语义、增删组件、多选批量 | U4 |
| 7 | 复制/删除 | 删除有（单选） | 复制（含子树）、多选批量删除事务 | U5 |
| 8 | 对齐/吸附 | 无 | 对齐（轴向 min/center/max）、网格/角度/缩放吸附、多选批量变换单事务 | U5 |
| 9 | Prefab | 无 | define/instantiate/override/revert/update 传播/delete 分离，全单命令原子 | U6 |
| 10 | 场景预设 | 无 | preset.save/apply/delete（settings+变换快照） | U7 |
| 11 | 运行时参数编辑 | 无 | settings.runtime + runtime 读取 + 编辑面板 | U7 |
| 12 | 玩家配置菜单 | 无 | settings.playerConfig 面板 | U7 |
| 13 | 开发者/玩家模式 | 无 | 模式切换+玩家模式编辑命令不可达（编辑器守卫+核心权限断言） | U7 |
| 14 | JSON 配置导入导出 | JSON 只读查看 | 导出/导入往返一致、未知字段保留（scene.importConfig 命令） | U8 |
| 15 | MOD 接口 | 无 | 配置级最小定版：manifest 安装/启停/设置命名空间/实体模板（非 M27 SDK） | U8 |
| 16 | TD-013 闭环 | 一键修复=delete+rebuild 两命令 | 改单事务+失败注入测试+Undo 恢复断言 | U9（WorldPanel 改造随 U5 事务助手落地） |

## 设计定版（本盘点产出，后续单元遵循）

- 选择模型：store.selectedIds: string[]（primary=末选）；selectedEntityId 保留兼容。
- Gizmo：three TransformControls 挂代理 Object3D；拖动中 backend.setPreviewTransforms 本地预览（不碰 Mirror/权威）；松手提交单事务（每实体 component.set Transform）；Esc 取消零命令；提交恰好一次以 revision 增量断言。
- 锁定守卫：entity.locked=true 时 component.set/remove、entity.rename/delete/setParent 的 validate 拒绝（Undo 走 delta 直apply 不受影响）；setFlags 本身可解锁。
- Prefab 数据：settings.prefabs[prefabId]={name,version,template[{localId,name,parentLocalId,tags,components}]}；实例根带 PrefabInstance{prefabId,version,members,overrides}，成员带 PrefabMember{instanceId,localId}，成员 id 确定性 `${instanceId}:${localId}`（根=instanceId）。更新传播单命令原子，覆写字段保留。
- 玩家模式：编辑器 submit 守卫（PLAYER_MODE 拒绝、revision 不变）+ 核心权限断言（无 scene.edit grant 的 actor 提交编辑命令得 PERMISSION_DENIED）。
- 配置/MOD：scene.importConfig 单命令合并（未知键保留）；MOD 仅配置级（manifest/settings/模板），无代码执行。
