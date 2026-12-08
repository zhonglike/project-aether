# 渲染证据四层分界（G15-A A4 成文）

适用：`aether-render` wgpu 管线的一切渲染结论。任何渲染
状态表述必须标明层级；跨层冒充即 HF-16 违规。

## L1 软件渲染（本机可证）

- 定义：SwiftShader Vulkan ICD（Chrome 自带
  `vk_swiftshader_icd.json`，A1 路径）下的离屏出帧与读回。
- 可证：场景构建→资源上传→管线执行→帧读回的**管线逻辑**
  正确性；资源生命周期（generation 句柄）与设备丢失恢复的
  软件路径行为；与 TS SwiftShader 截图的预登记容差对照。
- 不可证：真实 GPU 驱动行为、格式支持差异、时序、性能。
- 证据：`docs/evidence/g15a-a4/render/`（PNG + evidence.json
  + comparison.json），适配器名必须如实登记（device_type=Cpu）。

## L2 API 初始化（本机可证）

- 定义：wgpu 实例/适配器枚举、device/queue 创建、管线与
  bind group 布局校验（naga 着色器校验）、surface 协商代码
  路径的存在与编译。
- 可证：初始化代码路径在软件适配器上可运行；无适配器/
  无显示环境时具名拒绝（RENDER_NO_ADAPTER、winit 报错原文）。
- 不可证：真实窗口呈现（无显示环境 NOT VERIFIED）、真实
  surface 格式协商结果、驱动层校验差异。
- 证据：`window-smoke` 输出登记（本机为无显示报错原文）。

## L3 真实 GPU（NOT VERIFIED）

- 定义：真实 GPU（独显/核显）上的渲染正确性：驱动差异、
  格式/精度差异、阴影与混合的硬件行为、真实窗口呈现。
- 状态：**NOT VERIFIED**。本机 VM 无 GPU；验收在用户 PC
  真机门（A5）以同一证据程序重跑并登记适配器信息后方可
  关闭。软件帧与真机帧的像素差异预期存在，不以软件帧
  代替真机结论。

## L4 最终性能（NOT VERIFIED）

- 定义：真实 GPU 上的帧时间、分辨率/场景规模达标结论。
- 状态：**NOT VERIFIED**。软件渲染帧时间无任何性能含义，
  不得引用（HF-23：未达标不得宣称档位通过；软件数据连
  「未达标」结论也不构成）。性能门在 A5 真机以预登记阈值
  判定。

## 引用规则

- 报告/状态文件引用渲染结论时写明层级（如「L1 软件帧
  VERIFIED；L3/L4 NOT VERIFIED」）。
- SwiftShader/软件适配器数据永不作 GPU 证据（HF-16）。
- 窗口冒烟在本机只登记 L2 代码路径与无显示报错；窗口
  呈现本身属 L3，未在有显示环境运行前保持 NOT VERIFIED。
