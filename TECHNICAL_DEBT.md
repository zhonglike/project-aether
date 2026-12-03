# TECHNICAL_DEBT.md — 技术债务登记

格式：ID / 描述 / 影响模块 / 根因 / 用户影响 / 风险 / 临时方案 / 建议解法 / 优先级 / 状态。分级：CRITICAL/HIGH/MEDIUM/LOW。不删记录掩盖债务。

| ID | 描述 | 模块 | 风险 | 临时方案 | 建议解法 | 优先级 | 状态 |
|---|---|---|---|---|---|---|---|
| TD-001 | P0 文档为架构级定版，API 仅契约骨架，端点级 schema 待 M0 落地时细化 | M0 | 文档与实现漂移 | M0 实现时同步补全 API_REFERENCE | M0 验收含文档一致性检查 | MEDIUM | OPEN |
| TD-002 | headless 渲染验证依赖 SwiftShader 专用 Chrome 参数（--enable-unsafe-swiftshader） | M31/M32 | Chrome 升级可能改参数 | 参数记录于 TEST_RESULTS | M32 测试框架统一封装启动参数 | LOW | OPEN |
| TD-003 | 探针代码在 /tmp/aether-probe（临时盘），已复制关键件到 docs/evidence/p0/ | — | 临时盘文件丢失 | 证据已归档 | 无需处理 | LOW | CLOSED |
| TD-004 | 混合 LOD 相邻分块接缝未测（LOD1 邻 LOD4、四分块交汇不同 LOD） | M1 | 远景裂缝/法线突变 | 裙边遮盖 | 补混合 LOD 接缝测试（桥接 #2 非阻塞项） | MEDIUM | OPEN |
| TD-005 | 分块边界编辑双侧同步、卸载重载边界一致未专项测 | M1 | 边界高度不一致 | 共享边界顶点 | 补边界编辑测试 | MEDIUM | OPEN |
| TD-006 | 地形编辑后碰撞失效、角色跨分块移动、站立角色下地形变更未测 | M1/M6 | 穿透/卡住 | 高度场重建 | M6 角色测试时覆盖 | MEDIUM | OPEN |
| TD-007 | 地形全图常驻内存；实测规模上限 257×257，未做大世界内存/性能测量与流式进出 | M1 | 大地图内存增长 | 明确标注实测边界 | 大世界性能测量 + 流式加载排期 | MEDIUM | OPEN |
| TD-008 | 地形色彩偏淡（雪线过低+环境光） | M1 | 视觉质量 | — | 调色：雪线按高度比例、splat 权重调优 | LOW | OPEN |
| TD-009 | M3 建筑为程序化盒体、道路无贴图、桥无拱形结构 | M3 | 视觉真实感 | 程序化生成 | M16 资产库接入后替换；道路贴图 M33 材质扩展 | LOW | OPEN |
| TD-010 | Windows 单写者为 O_EXCL 降级回退（无 LockFileEx 等价保证） | M0 | Windows 上单写者保证弱于 Linux | mechanism 显式标注 | [WIN] LockFileEx 辅助进程（待 PC 配对） | HIGH | OPEN |
