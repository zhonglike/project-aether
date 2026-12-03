# KNOWN_ISSUES.md — 已知问题与限制

## 环境限制（非缺陷，长期有效）

- KI-ENV-1：VM 无 GPU，WebGL2 为 SwiftShader 软件渲染；帧率与高级渲染正确性不能在本机最终验收，须用户 PC 真机。影响：M31 高级项、M26 GPU 指标。
- KI-ENV-2：WebGPU 本机不可用；WebGPU 后端只能代码级完成+接口测试，真机验收后才 VERIFIED。
- KI-ENV-3：CPU 配额约 1.5 核，构建与测试慢；对策：增量构建、缓存、选择性测试、命令全带超时。
- KI-ENV-4：Blender 未安装；apt 源此前在其他项目不可达，M38 前实测 snap/官方 tarball，备选用户 PC Blender。
- KI-ENV-5：DLSS 为专有原生技术，Web 平台不可用；FSR 类时域超分仅 WebGPU 后端评估。架构预留原生槽位，不假装。

## 待外部条件

- KI-EXT-1：AI 生成类能力（M4/M36/M5/M14 自然语言）需用户提供 Provider 凭据；到位前相关模块 PARTIALLY VERIFIED。
- KI-EXT-2：Windows 专属验证（M10/M21/UAC/Windows 构建/桌面工具）需用户 PC Host Bridge 配对授权。
- KI-EXT-3：macOS/iOS 构建需 Apple 硬件；无则保持「架构设计」状态。
- KI-EXT-4：Sketchfab 等资产源需认证账号；公开源（Poly Haven/ambientCG）先行。

## 产品风险

- KI-RISK-1：规格体量为多月级平台；以 P 检查点分段交付，Foundation Release（P2–P3）先成可用产品。
- KI-RISK-2：FBX/USD/BLEND 转换依赖外部转换器可用性；不可用时如实标 UNSUPPORTED 并给替代路径（用户 PC 转换）。
