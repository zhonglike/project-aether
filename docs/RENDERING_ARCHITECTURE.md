# RENDERING_ARCHITECTURE.md — 渲染架构（P0 定版）

## 1. 后端抽象

`IRenderBackend`（packages/renderer）：
- `init(canvas, options)` / `resize(w,h,dpr)` / `dispose()`
- 场景投影：`syncScene(ecsState)` — 增量同步实体→渲染对象（创建/更新/销毁），脏标记驱动，不全量重建
- 材质：PBR 参数（baseColor/roughness/metallic/normal/height/emission/opacity/UV 变换）、材质实例、Shader Graph 编译产物接入点（M33）
- 光照：方向光/点光/聚光、阴影（级联）、环境光（HDRI/IBL）、雾
- 后处理链：Bloom、SSAO、SSR（能力分级）、TAA/MSAA、色调映射、动态分辨率
- 拾取：GPU 拾取或射线拾取（编辑器选择/地形笔刷）
- 截图：指定相机/分辨率离屏渲染（AI 视觉检查 11.5、M13/M32 证据）
- 性能计数：draw calls、triangles、texture memory、frame time（M26 数据源）

## 2. WebGL2 基线（本机可验证）

Three.js 0.187 WebGLRenderer（P0 已实测：PBR + 方向光阴影 + 地面渲染成功，证据 docs/evidence/p0/three-webgl2-render.png；headless 需 `--enable-unsafe-swiftshader --use-angle=swiftshader`）。
- 渲染路径：Forward（Three.js 默认）；Forward+/Deferred 在 WebGL2 上以能力分级实现（光源数量/阴影质量按预设）。
- HDR：渲染目标半浮点 + ACESFilmic 色调映射；光照强度按场景线性值（不提前钳制）。
- 质量预设：Low/Medium/High/Ultra/Cinematic（M26）映射到阴影分辨率、后处理开关、像素比、LOD 距离。

## 3. WebGPU 后端（接口预留，真机验证）

- 同一 `IRenderBackend` 的第二实现；目标能力：Compute 驱动剔除、更高效的阴影/后处理、时域超分（FSR 类）评估。
- 本机 WebGPU 不可用（已验证）；该后端在本机只能做到代码级完成 + 接口测试，渲染正确性与性能必须在用户 PC 真机验收，状态标注 PARTIALLY VERIFIED 直到真机通过。

## 4. 高级能力诚实分级

| 能力 | WebGL2 基线 | WebGPU 后端 | 原生后端（未来） |
|---|---|---|---|
| PBR/HDR/Bloom/阴影 | ✅ 实现 | ✅ | ✅ |
| SSAO/SSR/TAA | 分级实现 | ✅ | ✅ |
| 体积雾/体积光 | 近似实现 | ✅ | ✅ |
| 硬件光追/路径追踪 | ❌ 不支持 | 实验性评估 | 架构预留 |
| DLSS | ❌（专有原生技术，Web 不可用） | ❌ | 仅原生 Windows 构建评估 |
| FSR/XeSS | ❌ | 时域超分评估 | 评估 |

不允许在软件渲染环境宣称完成硬件光追（规格 M31 明示）。

## 5. 资产渲染相关

- 模型：glTF/GLB 为内部规范格式（M2 管线统一转换），支持骨骼/蒙皮/动画/形态键。
- 纹理：sRGB/线性色彩空间正确处理；压缩纹理（KTX2）评估后接入；mipmap 与各向异性按预设。
- 地形：高度图网格 + splat 材质混合着色器；分块 LOD（几何 clipmap 或分块 LOD 二选一，M1 阶段实测决定并记录 ADR）。

## 6. 编辑器视口

- 视口 = renderer + 编辑器相机 + Gizmo 渲染层 + 拾取；运行时预览与编辑视口共用 renderer、不同场景副本（M15 状态隔离）。
- 多视口/多相机截图供 AI 视觉检查（前/侧/顶/透视/特写/游戏相机）。
