# A4 能力状态清单（NOT VERIFIED / EXPERIMENTAL 全量）

状态词表：VERIFIED 须有可复现证据；本清单按 #50 要求列全 NOT VERIFIED / EXPERIMENTAL 能力。Rust 独立权威租约仍 NOT APPROVED；TS Core Host 为唯一权威。

## 本阶段已验证（软件路径，Linux）

- 场景加载深校验（TD-050(3) LOAD GAP 加载层）：676 项矩阵、37 例双侧逐字一致、拒绝零污染 —— VERIFIED（金标锁定口径；命令层深校验仍 NOT PORTED，见下）
- wgpu 离屏渲染管线（SwiftShader 软件路径）：三切片出帧、与 TS 对照在预登记容差内、设备丢失模拟恢复 —— VERIFIED（仅管线逻辑）
- 输入分层与重放确定性（注入事件源）：意图哈希/权威哈希两跑逐字一致 —— VERIFIED（注入源口径）
- 音频时钟/缓冲/设备状态机（虚拟设备）：故障注入不污染剧情哈希 —— VERIFIED（虚拟设备口径）
- 文本 shaping 与字形缓存（系统字体 Noto Sans CJK + DejaVu）：中文 shaping、回退、缓存淘汰 —— VERIFIED（离线口径）
- WASM Component 隔离与五项配额：逃逸全拒、配额具名终止、Host API 经 M0 —— VERIFIED（隔离可证，脚本能力保持启用）
- VN 原生运行时剧情语义：《潮汐信》双结局真实运行、TS/Rust 金标逐字一致、存档双向 —— VERIFIED（剧情语义口径）

## NOT VERIFIED

- 真实 GPU 渲染（L3）与最终性能/画质（L4）：VM 无 GPU，SwiftShader 不作 GPU 证据
- 真实窗口/surface 呈现：无显示环境，window-smoke 报错原文保留；真机待所有者 tongyong/PC
- 真实驱动设备丢失（TDR）：仅模拟丢弃路径已证
- Windows / Android 构建与运行：未构建，NOT VERIFIED
- Windows fencing（F1–F6）与 TD-010 W1–W6：真机结果未到，A2 全局出口与租约前置保持 OPEN
- 真实音频设备枚举/播放/时钟：本机仅 ALSA null 幻影设备，建流具名 AUDIO_NO_DEVICE；Windows/macOS 音频未构建
- 真实输入设备与 winit 真实事件投递：仅注入事件源已证；手柄/触摸/IME 未实现
- WASM stdio streams.write 字节级写入：能力门控与捕获管道已证，guest 写入夹具未实证
- glTF/PNG/WebP 解码：具名拒绝（RENDER_MESH_ASSET_UNSUPPORTED 洋红回退），未实现
- 法线贴图采样、shader graph 执行、地形 splat：保留+具名未支持码，未实现
- VN 原生表现层：转场/粒子/立绘 motion/filter/quake/flash/分层眨眼/选项图片按钮/打字机速度/BGM-SE-语音实际播放/movie 解码 —— 数据原样携带，渲染 NOT VERIFIED
- MiSans 字体接入：仓库内无 MiSans 文件，现用系统 Noto Sans CJK（OFL）+ DejaVu；MiSans 待真实文件同路径接入

## EXPERIMENTAL / 受限

- 命令层深校验：NOT PORTED（加载层已关闭 LOAD GAP；命令执行期深校验与 TS 的等价性不在 A4 出口内，独立租约前须评估）
- TD-050(2) 熵失败语义：Rust fail-closed 已证；TS Math.random fallback 改 fail-closed 为提案（docs/g15a/ENTROPY_FAILCLOSED_PROPOSAL.md），未改 TS，差异残余 OPEN
- 材质纹理资产收集：材质纹理字段不在 A3/TS closure ASSET_FIELDS 面内，渲染层经 store.load 补载持有句柄 —— 登记为后续项，generation 语义不变
- 输入失焦语义与 TS releaseAll 的差异（丢弃未 poll look）已登记
- PlayerMove 生产运动模型：A4 证明输入→意图→M0 绑定，生产运动模型属后续阶段
- 许可证两项待追认：Apache-2.0 WITH LLVM-exception 加入允许集（47 crate，VENDOR_POLICY §1 散文待同步）；self_cell 双许可按 SPDX OR 选举语义判定

## 租约前置（不变）

TD-050(3) 加载层已关闭；仍缺：Windows F1–F6 + W1–W6 真机 fencing 证据、命令层深校验评估、熵失败语义定版。在此之前 Rust 不得独立加载并接管权威场景、不得取得独立权威租约。
