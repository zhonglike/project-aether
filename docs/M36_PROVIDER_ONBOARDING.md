# M36 3D Provider 接入清单（Tripo / Meshy 等神经 3D 服务）

状态：**PARTIALLY VERIFIED**。声明槽位已就位（`tripo`、`meshy`，UNVERIFIED），真实集成等待所有者凭据。程序化 Provider（`aether-procedural-3d`）已 VERIFIED（限定参数化生成器范围）。

## 接入步骤（凭据到位后）

1. **凭据**：所有者提供 API Key 后，以环境变量注入 Core Host 进程：`AETHER_CRED_TRIPO_API_KEY` 或 `AETHER_CRED_MESHY_API_KEY`（凭据永不进 Git/日志/前端包；引用名见 `packages/providers/src/provider.ts` 的 `credentialRef`）。
2. **实现适配器**：把 `declaredProvider` 换成真实适配器（参考 M4 的 `docs/M4_PROVIDER_ONBOARDING.md` 模式）：
   - `generate(req, ctx)` 用 `ctx.credential` 调用 Provider 的 text-to-3D / image-to-3D API（异步任务轮询须带超时与 AbortSignal）。
   - 返回 GLB 字节；**不要**在适配器内做质量修复——质量门在管线层统一执行（`GenerationService.outputGate` → `gateGlbBytes`），不合格输出以 `OUTPUT_INVALID` 拒绝并给出结构化报告，资产库零污染。
   - Provider 返回的拓扑若不过门（非流形/自交/UV 缺失等），任务失败并保留报告；是否加「修复」步骤须单独标注为修复并复检，不得静默冒充生成质量。
3. **许可核验**：查 Provider 当前条款，填写 `ProviderModel` 的 `weightsLicenseId` / `codeLicenseId` / `outputLicenseId` 与 `outputTermsNote`；仅在条款经文档核实后才可把 `outputTermsVerified` 置 true。权重/代码层默认 unverified（`weightsTermsVerified`/`codeTermsVerified` 仅限代码在本仓库内可独立核验的情形，如程序化 Provider）。
4. **验收**：运行 `npx tsx tests/m36-provider-acceptance.mts <providerId>`：
   - 无凭据 → `CREDENTIALS_MISSING`，退出码 2（BLOCKED，不伪造）。
   - 适配器未实现 → `PROVIDER_NOT_IMPLEMENTED`，退出码 2。
   - 验收断言：任务成功、输出过格式校验 + M36 几何质量门、GLB 往返哈希稳定、许可判定与商用导出门行为一致。
5. **证据归档**：验收输出与质量报告存 `docs/evidence/m36/`，更新 `docs/M36_REPORT.md` 的证据类别（真实 Provider 调用），经桥接送 GPT 复核后才可把 Provider 标 VERIFIED。

## 已知边界

- 神经 3D 输出的拓扑质量不可预知；质量门是硬门槛，「能加载」不等于「能生产」。
- 骨骼/动画：外部 Provider 若返回带骨骼 GLB，M36 reader 可解析并校验（`validateSkin`）；自动绑骨/权重绘制不在本模块范围（PARTIALLY VERIFIED 边界）。
- 成本与配额：调用计费归所有者决定；适配器须记录 Provider 返回的用量元数据到任务 metadata。
