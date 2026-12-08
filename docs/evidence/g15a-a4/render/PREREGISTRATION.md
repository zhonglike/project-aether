# G15-A A4 渲染对照预登记（运行前登记，运行后不得放宽）

登记时间：2026-12-09（A4 Rendering 工作包，首帧渲染之前）。

## 对照对象

- Rust 侧：`aether-render` wgpu 离屏管线，经 SwiftShader Vulkan ICD
  （复用 A1 路径：`VK_ICD_FILENAMES` 指向 Chrome 自带
  `vk_swiftshader_icd.json`）渲染 640×360。
- TS 侧：Three.js（packages/renderer 同版 three）headless Chrome
  SwiftShader WebGL2，同一场景 JSON、同一构图相机公式、640×360 截图。
- 场景：三切片（冒险 `samples/g3-animation/play/scenes/scene1.json`、
  Harbor Loop `samples/g5-racing/play/scenes/scene1.json`、
  VN 背景《潮汐信》开场 bg-lighthouse-interior + linxi 立绘）。

## 构图相机公式（双侧逐字同式）

bounds = 全部可绘制项世界 AABB 并集；center、radius（半对角线）。
fov=60°（垂直）；方位角 35°、仰角 25°；
eye = center + dir(35°,25°) * (radius / tan(30°) * 1.15)；
near = dist/100，far = dist*10 + 100；up=(0,1,0)。
VN 背景用全屏四边形（无透视），双侧同式。

## 预登记容差带（只证明管线逻辑，不证明像素等价）

判定「管线逻辑一致」须同时满足：

1. 平均绝对差（MAD，RGB 三通道，0–255）≤ 25；
2. 逐像素最大通道差 ≤ 16 的像素占比 ≥ 60%；
3. 两侧均非空白帧（非背景像素占比 ≥ 1%）且背景色一致
   （角点像素差 ≤ 8）。

未达带如实记录实测偏差与归因（阴影贴图拟合、光照模型近似、
地形/材质近似等），不放宽容差、不重跑挑选。软件渲染数据永不作
GPU 证据（HF-16）；真实 GPU 与最终性能 NOT VERIFIED。

## 已知预期偏差源（预登记）

- TS 阴影相机固定 ±20 盒；Rust 按场景 bounds 拟合（登记差异）。
- TS MeshStandardMaterial 与 Rust WGSL GGX 近似的光照常数差异。
- 地形网格细分与法线计算差异。
- 抗锯齿：双侧均关闭 MSAA（TS harness antialias=false 对齐）。
