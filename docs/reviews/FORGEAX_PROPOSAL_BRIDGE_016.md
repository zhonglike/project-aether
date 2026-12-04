# ForgeAX 转换器提案裁决（桥接第 16 条）— ChatGPT 裁决存档

日期：2026-12-04 18:03 CST。对话「AI游戏引擎功能规划 (4)」。所有者提案：Aether 项目 → ForgeAX 天工引擎（造化插件）转换器，默认输出默认盘根目录 aether_game_build/game(数字)、可自定义路径、一键安装包（Windows 等）。

## 正式裁决：CONCEPT APPROVED — IMPLEMENTATION DEFERRED

技术方案有条件批准；**暂不授权实施**。顺序严格：完成 M5 → P4 通过 → 存 GitHub 私人仓库 → 按 Phase 5 顺序（M26 → M32 → M8）实施。本次只批准路线/架构/验收标准，不得以此跳过 M26/M32 或提前启动 M8。

## 七问定版

1. **路线 C 混合转换**：静态内容（场景/实体/组件/资产/地形/建筑）原生化为 ForgeAX 项目内容；M14 Graph 优先编译为 TS，无法证明语义等价的节点用受限兼容解释器并记录兼容依赖；不静默丢弃。路线 B（内嵌 Aether Player）禁止作为默认原生导出，未来如做必须命名「Aether Runtime on ForgeAX Package」。
2. **等价性五道门**：G1 规范化结构等价（Canonical Semantic Representation：稳定 ID/组件类型版本/属性/层级变换/资产哈希/图语义，不得只比原始 JSON 哈希）；G2 资产等价；G3 ForgeAX SDK check/test/build/package 真实构建；G4 行为对照（同初始状态/输入序列/种子/时间步，物理用容差比关键结果）；G5 目标平台与造化宿主真实运行。M13 检测须经验证的场景适配器。未映射/降级显式清单。
3. **治理**：Preflight → License Gate → Quality Gate → Staging → Mapping Validation → SDK Validation → Atomic Publish；隔离/NC/冲突许可不进商用转换；失败零污染、全有全无、不改源项目、不绕 M16/M2/M36/M0；转换报告含版本三元组（Aether 修订/SDK/转换器）、双覆盖率（按数量+按重要性）、未映射/降级清单、许可/质量/SDK 结果、输出哈希、平台验证状态。
4. **路径**：`<SystemDrive>:\aether_game_build\gameN`（系统所在卷根目录）；编号单调递增、不复用空位、不覆盖、进程间锁/原子创建；自定义路径规范化+权限/符号链接/穿越/空间检查，默认拒绝覆盖非空目录。Windows 系统盘/UAC/中文长路径/并发须所有者 PC 复核。
5. **安装包分两件**：转换器自身安装包 vs 转换后游戏 package；第一阶段先 Windows 便携版、后正式安装程序；VM 无 wine 不得宣称 NSIS 交叉构建能力；Windows 安装/升级/卸载/UAC/真机运行须所有者 PC 验证，未验不得标 VERIFIED。
6. **模块归属**：不新增主模块，归 Phase 5 M8 Build & Export，登记子模块 **M8-FX — ForgeAX Export Adapter**（模板生成/场景映射/M14 转换/资产打包/许可质量门适配/SDK 调用/路径编号/报告差异验证）。设计成可扩展 Export Adapter，不把 ForgeAX 字段写死进 Aether Core。
7. **zaohua-platform-sdk**：独立 ForgeAX 项目可不接桥但须明示宿主兼容未验证；造化宿主交付目标生命周期桥为强制要求，缺桥不得标宿主兼容。插件侧验证分工：Muse 侧转换核心/映射/自动化；所有者 PC/WorkBuddy 侧 SDK 真机复核/插件接入/上传发布/宿主运行/生命周期/平台多人；构建/打包/上传/工作台接收/宿主运行/平台验证分别记录（上传成功≠发布成功）。

## PARTIALLY VERIFIED 边界

仅 VM SDK 构建无宿主实测、仅本地 package、缺生命周期桥的宿主产物、Windows 安装包无真机验证、只有 web-zip 无平台运行验证、多人/网络/平台接口未验、未映射组件无批准降级方案——均不得标 VERIFIED。最终验收须完整 Aether 示例项目（M3+M36+M14+物理+许可门+行为对照+SDK 构建+重复转换稳定性+插件上传宿主生命周期）。

## Muse 处置（2026-12-04）

接受裁决。M8-FX 登记入 Phase 5 计划（M26 → M32 → M8/M8-FX → M17）；实施前置：M5 完成、P4 通过、GitHub 私人仓库存储完成。继续 M5。
