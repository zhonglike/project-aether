# P1 检查点报告 — 引擎基础（Phase 1）

日期：2026-12-03 晚。状态：**停等审查**（Agent 不得自批）。

## 1. Checkpoint Status

- 检查点：P1 引擎基础
- 阶段：Phase 1（M30 → M2 → M31 → M33；M0 属 Phase 0，随 P0 批准后实施）
- 总体状态：Phase 1 全部模块已实施并有测试证据；M31 为 PARTIALLY VERIFIED（见 §5）
- P1 门条件（MODULE_MAPPING）：项目可创建 ✓、编辑器可运行 ✓、场景可保存 ✓、GLB 可导入 ✓、PBR 正确 ✓、光照阴影正常 ✓、材质可编辑 ✓、重开恢复 ✓、性能基线已测 ✓

## 2. Module Status

| 模块 | 状态 | 证据 |
|---|---|---|
| M0 引擎核心 | VERIFIED | CP-T01…T78 全过；docs/M0_ACCEPTANCE_REPORT.md |
| M30 UI 设计系统 | IMPLEMENTED | editor-ui 全组件；截图 docs/evidence/m0/editor-m30.png |
| M2 资产管线 | IMPLEMENTED | pipeline 19/19 + M2 E2E PASS |
| M31 渲染/物理/动画/音频/NPC/模板 | PARTIALLY VERIFIED | 截图 docs/evidence/m31/；physics 5/5、runtime 11/11、renderer 12/12（含 M33） |
| M33 材质与 Shader | IMPLEMENTED | M33 E2E PASS；截图对比 docs/evidence/m33/ |

## 3. Actual Implementation

### M0（引擎核心）
权威 TS 引擎核心：场景模型/组件注册/规范序列化+迁移链/ECS；命令执行器（服务端足迹、冲突重定基三条件、权限线性化、幂等指纹+单飞+终局缓存、安全 Undo/Redo、原子事务、镜像增量同步、写阻塞态）；WAL（帧格式+SHA-256 哈希链+损坏三分类+fsync 后 ack）；不可变检查点世代+清单；资产 stage→verify→publish 门；单写者 Core Host（O_EXCL+心跳+fencing epoch+PID 复用防护、认证 IPC、握手校验、自动检查点）；FastAPI 后端（SQLite、权限投影、审计、Host 发现/重连）；编辑器骨架。

### M30（设计系统）
editor-ui：深/浅双主题 tokens、20+ 组件（按钮/输入/选择/滑杆/面板/可拖拽分栏+布局持久化/标签/树/菜单/弹窗/Toast/命令面板/状态栏）、35 个原创 SVG 图标、zh/en i18n、快捷键注册表；编辑器全界面迁移（层级树、检视器、工具栏、Ctrl+K 命令面板、Ctrl+Z/Y/S/Delete）。

### M2（资产管线）
魔数格式检测（GLB/glTF/OBJ/STL/PNG/JPEG/WAV/MP3/OGG）；逐格式验证给具体拒绝原因（截断、CRC、accessor 越界、面索引越界、尺寸不符等）；元数据提取（顶点/三角面/包围盒/图像尺寸/音频时长）；内容哈希去重；缺失依赖报告（mtllib、glTF 外部引用）；批量导入；目录热重载监听；缩略图（图片真缩放、WAV 波形 SVG、模型 bounds 预览）；Host IPC（importAsset/listAssets/assetBytes/assetThumbnail）；后端 4 条路由；编辑器资产面板（导入/缩略图/元数据/放置到实体）。FBX/USD/BLEND 标 convert 级（待 A6 Blender 决策）。

### M31（渲染/物理/动画/音频/NPC/模板）
- renderer：IRenderBackend + Three WebGL2 后端（场景同步/层级/GLB 加载/PBR 预设/方向·点·聚光+PCF 软阴影/ACES 色调映射+RoomEnvironment 环境光照/射线拾取/截图/性能计数）；能力诚实标注（光追、DLSS 类升级 = unsupported，需原生/WebGPU 后端）。
- 编辑器 3D 视口：轨道相机、点击拾取、实时 fps/draws/tris、深链 ?project&scene。
- physics：Rapier 60Hz 固定步、场景建体（box/sphere/capsule、触发器、运动学/动力学）、碰撞事件、射线查询、角色控制器（重力/地面检测/墙面滑动/跳跃）。
- animation：GLTF 动画播放（AnimationMixer）+ 动画状态机（参数驱动转移）。
- runtime：音频引擎（master/music/sfx/voice 总线、3D 声源、卷积混响）；NPC（感知锥+听觉、A* 网格导航+视线、FSM、行为树、效用 AI）；10 类游戏模板（空/FPS/TPS/平台/竞速/RPG/解谜/塔防/沙盒/恐怖，全部可序列化、含玩家出生点）；游戏 UI 模型（HUD）。

### M33（材质与 Shader）
场景级 PBR 材质（scene.settings.materials，经 scene.setSetting 走命令管线，Undo/持久化全覆盖）；材质编辑器（基础色/金属度/粗糙度/自发光/不透明度/贴图槽、实时球体预览、应用到实体）；Shader Graph（11 种节点、拓扑编译、环检测、GLSL 注入 MeshStandardMaterial、纹理 uniform、时间 uniform）；编译诊断（图级错误定位到节点 + GLSL 日志行→节点映射）；材质导入/导出 JSON；程序化 AI 材质生成（关键词→参数+图：锈蚀/霓虹/熔岩/石材等）。

## 4. Test Evidence

| 套件 | 命令 | 结果 |
|---|---|---|
| engine-core | `pnpm --filter @aether/engine-core test` | 74/74 |
| core-host | `pnpm --filter @aether/core-host test` | 8/8（真实进程） |
| asset-pipeline | `pnpm --filter @aether/asset-pipeline test` | 19/19 |
| physics | `pnpm --filter @aether/physics test` | 5/5 |
| runtime | `pnpm --filter @aether/runtime test` | 11/11 |
| renderer | `pnpm --filter @aether/renderer test` | 12/12 |
| backend | `pytest tests/ -q` | 3/3 |
| 编辑器 E2E | `npx tsx tests/e2e-editor.mts` | PASS（12 断言） |
| 资产 E2E | `npx tsx tests/e2e-assets.mts` | PASS（10 断言） |
| 材质 E2E | `npx tsx tests/e2e-materials.mts` | PASS（6 断言，含 Undo/Redo 与重开字节一致） |
| 构建 | `pnpm --filter @aether/editor build` | 成功 |

性能基线（M0 实测，VM）：提交 p50 3.45ms / p95 6.08ms（fsync/提交）；1000 条 WAL 恢复 77ms，检查点后 15ms；1000 实体序列化 8ms/反序列化 4ms/哈希 18ms/186KB。渲染截图实测 54–60fps（SwiftShader 软件渲染，小场景）。

截图证据：docs/evidence/m31/editor-viewport-3.png（金属反射/阴影/自发光/GLB 铜立方体）；docs/evidence/m33/material-before.png 与 material-after-rust.png（Shader Graph 锈蚀噪声混合前后对比）。

## 5. Outstanding Issues

1. **M31 PARTIALLY VERIFIED**：WebGPU 后端、硬件光追、DLSS/FSR 类升级未实现（架构已预留槽位；WebGL2 上明确标 unsupported）；真机验收需用户 PC。音频真实播放未在浏览器实测（逻辑与图接线已实现，headless 环境无声卡验证）；骨骼动画混合仅有状态机与 GLTF 播放路径，无带骨骼动画的样本 GLB 实测。
2. **3D 渲染缩略图**：M2 模型缩略图为 bounds 预览卡；真 3D 缩略图可基于 M31 渲染器补（未做，列入后续）。
3. **编辑器视口无 Gizmo/变换拖拽**（M9 范围）；拾取已实现，变换编辑走检视器数值（M9 补齐）。
4. **镜像同步为 1 秒轮询**（WebSocket 推送在 M9）。
5. **权威锁为 O_EXCL+心跳**（原生 flock/LockFileEx 待平台适配，Windows 路径未实测）。
6. **A 类决策仍悬置**：A1 DLSS 修正（已按修正实施）、A3 Provider 凭据（M4 时）、A4 规划 LLM、A5 PC 配对（未授权）、A6 Blender、A7 资产源顺序、A8 发布分期；A2 导出顺序已按审查定 Windows 优先（ADR-011），用户可推翻。
7. Windows/macOS 存储适配器与导出未实测（[WIN] 项，待用户 PC + Host Bridge）。

## 6. Review Recommendations

- **可批准**：P1 门条件全部有证据；建议批准进入 Phase 2。
- **需修项**：无阻塞性缺陷。建议 Phase 2 顺带补 3D 渲染缩略图（小工作量）。
- **需重设计项**：无。
- **不可继续项**：WebGPU/光追/Windows 导出在获得用户 PC 验证条件前不可宣称完成（维持 PARTIALLY VERIFIED 标注）。

## 7. Next Phase

Phase 2：M1（Terrain System）→ M3（World Builder）→ M6（Game Runtime），P2 检查点停。依赖：M1 依赖 M31 渲染与 M33 材质；M3 依赖 M1/M2/M31；M6 依赖 M31 与 M1/M3。（RC-P1-02 更正：M3 是 World Builder，Visual Scripting 是 M14，属 Phase 3。）
