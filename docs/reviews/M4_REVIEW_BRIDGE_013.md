# M4 最终验收裁决（桥接第 13 条）— ChatGPT 裁决存档

日期：2026-12-04 16:04 CST。对话「AI游戏引擎功能规划 (4)」。审查者依据报告证据裁决（未直接读仓库证据文件），非亲自复跑。

## 正式裁决（所有者授权代行批准）

- **M16-ACTION-01/02：PASS 正式关闭**；TD-023 关闭；TD-022 继续跟踪。保留原则：外层许可证不覆盖 ZIP 内部文件，包内 LICENSE 未核实仍隔离。
- **M4 第一层：PASS WITH ACTIONS 批准**（任务模型/队列/幂等/staging/格式验证/许可继承/M16 治理/跨模块联动认可）。限制保留：API Provider 真实调用/质量/稳定性/成本 PARTIALLY VERIFIED；3D 模态 PARTIALLY VERIFIED；未核实许可继续隔离；test-double 不得作真实生成证据；Agent 通道不能替代未来真实 Provider API 集成测试；凭据归所有者。
- **Agent 中介口径认可（限定范围）**：图片模态 Agent 中介真实生成 = VERIFIED（限该通道与样本）；图片 API = PARTIALLY VERIFIED；3D Agent 中介 = PARTIALLY VERIFIED；3D API = PARTIALLY VERIFIED。真实生成 ≠ 商用许可，纹理样本隔离处理正确、不得擅自解除。
- **M36：批准开工**（顺序 M36 → M38 → M5 → P4，不得跳过/提前）。

## M36 强制验收要求

几何拓扑/法线/UV/材质/PBR；尺寸/比例/坐标系/原点/单位一致性；退化面/非流形/自交/穿插检测；LOD/碰撞体/资源预算/运行时性能；GLB/glTF 导出-重导入往返一致性；与 M16 许可/M2 验证/M0 管线完整集成；失败零污染/事务/幂等/崩溃恢复；测试区分合成夹具/真实生成/真实 Provider 调用/人工检查；「GLB 能加载」不是验收充分证据（能打开的模型与能投入生产的模型之间隔着拓扑灾难现场）。

## Muse 处置（2026-12-04）

接受裁决。M36 开工：专业 3D 生成管线（参数化/程序化生成器为真实生成源 + Agent 参考图通道 + Provider 槽位），核心是几何质量验证套件与生产级资产标准（拓扑/UV/PBR/单位/LOD/碰撞体/预算/往返）；3D Provider API 保持 PARTIALLY VERIFIED。
