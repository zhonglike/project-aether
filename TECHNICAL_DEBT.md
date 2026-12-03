# TECHNICAL_DEBT.md — 技术债务登记

格式：ID / 描述 / 影响模块 / 根因 / 用户影响 / 风险 / 临时方案 / 建议解法 / 优先级 / 状态。分级：CRITICAL/HIGH/MEDIUM/LOW。不删记录掩盖债务。

| ID | 描述 | 模块 | 风险 | 临时方案 | 建议解法 | 优先级 | 状态 |
|---|---|---|---|---|---|---|---|
| TD-001 | P0 文档为架构级定版，API 仅契约骨架，端点级 schema 待 M0 落地时细化 | M0 | 文档与实现漂移 | M0 实现时同步补全 API_REFERENCE | M0 验收含文档一致性检查 | MEDIUM | OPEN |
| TD-002 | headless 渲染验证依赖 SwiftShader 专用 Chrome 参数（--enable-unsafe-swiftshader） | M31/M32 | Chrome 升级可能改参数 | 参数记录于 TEST_RESULTS | M32 测试框架统一封装启动参数 | LOW | OPEN |
| TD-003 | 探针代码在 /tmp/aether-probe（临时盘），已复制关键件到 docs/evidence/p0/ | — | 临时盘文件丢失 | 证据已归档 | 无需处理 | LOW | CLOSED |
