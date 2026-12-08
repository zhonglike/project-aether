# G15-A A4 Rendering 证据摘要

证据等级：L1 软件渲染（SwiftShader Vulkan ICD，A1 路径复用）+ L2 API 初始化。
真实 GPU（L3）与最终性能（L4）：NOT VERIFIED。分层定义见
`docs/g15a/RENDER_EVIDENCE_LAYERS.md`。SwiftShader 永不作 GPU 证据。

## 管线结构（aether-render）

ECS 镜像（只读）+ A3 场景资产租约 → `RenderScene::build`（CPU 绘制表，
uuid 序确定性构建，`fingerprint()` 可断言）→ `Renderer::upload`
（上传前全句柄校验，validate-then-swap）→ wgpu 管线
（阴影 pass 1024² PCF 3×3 → 不透明 → 透明远到近）→ 离屏读回
（Rgba8UnormSrgb + Depth32Float，行对齐 256，map_async 10s 超时）。

- 材质：对齐 TS PBR 基础面（baseColor/metalness/roughness/emissive/
  emissiveIntensity/opacity/map/roughnessMap + 预设表 + legacy `color`）；
  未知字段入 `extra` 往返保留；损坏字段具名 `RENDER_MATERIAL_INVALID`
  回退默认；shader graph 保留但具名 `RENDER_MATERIAL_GRAPH_UNSUPPORTED`；
  normalMap 保留但具名 `RENDER_NORMAL_MAP_UNSUPPORTED`（不采样）。
- 资源生命周期：网格/纹理经 A3 generation 句柄解析；卸载后句柄在
  upload/validate 时以 A3 码具名拒绝。材质纹理字段（mapAssetId 等）
  不在 A3/TS closure 的 ASSET_FIELDS 收集面内（A4 发现），渲染层经
  `store.load` 补载并持有句柄，`RenderScene::release_assets` 释放。
- 缺失/不支持资源：具名拒绝 + 洋红/白回退，不崩溃。glTF 网格当前
  具名 `RENDER_MESH_ASSET_UNSUPPORTED`（切片 A 的 hero/robot 两实体
  以洋红盒回退呈现）；压缩纹理（PNG/WebP）具名
  `RENDER_TEXTURE_UNSUPPORTED`，证据纹理经 `vn-prep.py` 预解码为
  AETHERTEX1 原始格式（工具侧解码，不冒充引擎支持 WebP）。
- 设备丢失：`simulate_device_loss` 丢弃全部 GPU 资源；
  `recover` 重建 device 并按保留的 CPU 场景重上传。丢失期间渲染
  具名 `RENDER_DEVICE_LOST` 拒绝。

## 三切片离屏帧（640×360，`evidence.json`）

| 切片 | 绘制 | 网格 | 纹理 | 光源 | 帧哈希（前16） | 非背景占比 |
|---|---|---|---|---|---|---|
| A 冒险样本（g3-animation） | 9 | 5 | 0 | 1 | bbe76b21e35a838f | 0.1136 |
| B Harbor Loop（g5-racing） | 316 | 3 | 0 | 1 | 15c3203eb3a7da20 | 0.1106 |
| C VN 背景（潮汐信 ch1_open） | 3 | 1 | 2 | 0 | 88c36aa00e7615ef | 0.4996 |

帧文件：`slice-a-adventure.png`、`slice-b-harbor-loop.png`、
`slice-c-vn-background.png`。切片 A 含 2 条
`RENDER_MESH_ASSET_UNSUPPORTED`（glb 回退，如实登记）。

## 设备丢失恢复（每切片独立证明，`evidence.json`）

三切片均：丢失时渲染拒绝码 `RENDER_DEVICE_LOST`；恢复后帧与丢失前
逐字一致（`frameIdenticalAfterRecovery: true`）；活世界权威哈希
（ECS 镜像 authoritative_hash）丢失前后不变
（`authoritativeHashUnchanged: true`）。设备代次递增 2/3/4。

注：模拟丢失为丢弃 GPU 资源的人工路径；真实驱动级设备丢失
（TDR/驱动重置）NOT VERIFIED。

## TS 对照（`comparison.json`，预登记见 `PREREGISTRATION.md`）

同场景、同构图公式（方位 35°/仰角 25°/fov 60/距离公式）、同
SwiftShader 软件路径。预登记容差带：MAD ≤ 25、逐像素最大通道差
≤16 占比 ≥ 60%、角点差 ≤ 8、非背景占比 ≥ 1%。

| 切片 | MAD | ≤16 占比 | 角点差 | 带内 |
|---|---|---|---|---|
| A | 4.213 | 88.644% | 0 | 是 |
| B | 5.158 | 88.954% | 0 | 是 |
| C | 3.894 | 92.103% | 0 | 是 |

TS 帧：`ts-slice-*.png`（`native/tools/render-compare/` 工具产出，
证据工具非产品代码）。残余偏差来源（预登记）：阴影拟合、光照
近似、地形 splat 近似（Rust 用 ground 材质）、双侧无 MSAA 的
边缘差异。此对照只证明管线逻辑，不证明 GPU 呈现等价。

## 窗口冒烟

`window-smoke`（bin）：winit 窗口 + surface 呈现 30 帧。
本机无显示环境实际报错见 `window-smoke.log`
（`neither WAYLAND_DISPLAY nor WAYLAND_SOCKET nor DISPLAY is set`）。
真实窗口呈现：NOT VERIFIED。

## NOT VERIFIED 清单（渲染）

- 真实 GPU 渲染（L3）：NOT VERIFIED（本机仅 SwiftShader 软件适配器）。
- 最终性能（L4）：NOT VERIFIED（未做任何帧率/吞吐测量）。
- 真实窗口/surface 呈现：NOT VERIFIED（无显示环境）。
- 真实驱动设备丢失（TDR 等）：NOT VERIFIED（仅模拟丢弃路径）。
- glTF 网格解码、PNG/WebP 纹理解码：未实现（具名拒绝）。
- 法线贴图采样、材质 shader graph 执行：未实现（保留+具名）。
- 地形 splat 材质：以 ground 材质近似（偏差源已登记）。
