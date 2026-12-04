# M4 Provider 接入清单（第二层就绪检查）

状态：**PARTIALLY VERIFIED**。真实 Provider 端到端（真实调用/真实生成/质量/成本）需所有者凭据，本清单为凭据到位后的接入与验收依据。所有者未授权前不索取、不伪造、不写入任何凭据。

## 凭据机制（已实现）

- 适配器只声明凭据**引用名**（如 `OPENAI_API_KEY`）；运行时从环境变量 `AETHER_CRED_<引用名>` 或同名变量读取，值仅在内存中传给适配器。
- 值永不落盘明文：任务记录、队列文件、资产元数据、日志、前端包均不含凭据值（M4-T08 测试断言）。
- 无凭据：任务以 `CREDENTIALS_MISSING` 明确失败；有凭据但适配器未实现：`PROVIDER_NOT_IMPLEMENTED`。禁止占位凭据、禁止伪造调用记录。

## 候选 Provider（能力/许可要点，逐项核实状态）

| Provider | 模态 | 凭据引用 | 许可要点（核实状态） | 接入状态 |
|---|---|---|---|---|
| OpenAI Images | image/texture | `OPENAI_API_KEY` | 输出权利与使用条款以 OpenAI 当前条款为准；**未核实**（接入时须逐项核对输出所有权/商用条款并记录证据 URL 与日期） | 已声明（UNVERIFIED），generate 未实现 |
| Stability AI | image/texture | `STABILITY_API_KEY` | 输出权利依其服务条款与所用模型许可（社区/企业许可分档）；**未核实** | 已声明（UNVERIFIED），generate 未实现 |
| Tripo | model（3D） | `TRIPO_API_KEY` | 输出商用依其服务条款/订阅档位；**未核实** | 已声明（UNVERIFIED），generate 未实现 |
| Muse Agent Media（Agent 中介） | image/texture/material | 无（Agent 通道） | Meta 生成内容条款**未核实** → 输出层记 unverified → 隔离区（已实测） | **已实现并真实验证**（图片模态） |

说明：上表许可要点仅为接入时的核查方向，不构成许可结论；任何 Provider 的输出层在条款核实（证据 URL+日期+核实人记录）前一律 unverified。

## 接入步骤（每个 Provider）

1. 所有者提供凭据（经安全通道注入环境变量，不进 Git/聊天记录）。
2. 核实许可条款：输出所有权、商用嵌入、署名、再分发、输入素材责任；记录证据（URL、日期、条款摘录哈希）→ 更新 ProviderModel 的 outputLicenseId/outputTermsVerified 与权重/代码层。
3. 实现 generate()：真实 API 调用（超时/重试/错误映射到 GenerationError 码）、参数映射、输出字节回填；禁止把凭据写入任何日志与错误信息。
4. 跑一键验收脚本（下节）：小样本真实生成 → staging → 格式验证 → 许可判定 → 入库 → 导出门控。
5. 验收通过后更新验证标签（PARTIALLY_VERIFIED → VERIFIED 仅限已实测模态），并送桥接复审。

## 一键验收脚本

`tests/m4-provider-acceptance.mts`：读取环境中的凭据引用（无凭据时明确报 CREDENTIALS_MISSING 并退出码 2，不伪造通过）；有凭据时对指定 Provider 跑 1 个小样本任务并断言全链（任务成功、输出格式有效、许可判定与条款核实状态一致、商用门控行为正确）。凭据到位后由主 Agent 执行并把结果送桥接。

## 当前第二层状态

- API Provider 端到端：**PARTIALLY VERIFIED**（框架/队列/许可/入库已验证；真实调用未验证）。
- Agent 中介路径（图片模态）：真实生成已验证（3 张纹理样本全链入库，隔离判定正确）；是否认可为 M4 图片模态真实验证，交桥接裁决。
- 3D 生成模态：主 Agent 无直接 3D 生成工具，保持 PARTIALLY VERIFIED。
