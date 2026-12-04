# M4 报告 — AI Asset Generation（桥接审查待发稿）

状态：**第一层 IMPLEMENTED；第二层 PARTIALLY VERIFIED**（待 GPT 桥接裁决，不自批 VERIFIED）。日期：2026-12-04。Phase 4 第二站（审查 #11 顺序 M16 → M4 → M36 → M38 → M5；审查 #12 批准 M4 两层推进）。

## 模块边界

- 输入：生成任务（类型/提示词/参数/输入资产引用）、Provider 能力声明、凭据引用（仅名称）、Agent 通道回执与结果文件。
- 输出：治理后入库的生成资产（许可判定+隔离/菜单）、任务状态与失败原因、生成溯源记录（任务 ID/Prompt 版本/输出 hash/输入许可来源）。
- 依赖：M16 资产库（staging 治理、许可判定、导出门控）、M2 管线（格式验证，新增 WebP）、M0 命令管线（放置）、Core Host 单写者（生成队列与库写入在 Host 进程内、写方法含锁断言）、后端审计。
- 不负责：专业 3D 生成质量（M36）、外部工具执行（M38）、世界规划（M5）；不索取/不存储凭据值。

## M16 行动项闭环（段 0）

1. **M16-ACTION-01 真实网络集成验证**：独立集成测试 `test/network.integration.test.ts`（`AETHER_NET_TEST=1` 显式开启，常规回归跳过、录制夹具照常）。传输层 `fetchWithRetry`：Aether UA、逐次超时、仅瞬时失败（网络/超时/5xx/429）有界重试、trace 记录 URL/尝试/状态/字节数（无凭据）。2026-12-04 实跑通过：Poly Haven ArmChair_01 元数据+2155B 文件下载+sha256 核验+CC0 商用登记；ambientCG Fabric087 10MB zip 下载→受控解包 7 文件登记（包内无 LICENSE 声明→全部隔离，治理正确）；404 失败零污染。证据 `docs/evidence/m4/network-integration.json`。实测修正适配器两处夹具错误：Poly Haven authors 为对象、type 码 0/1/2；ambientCG 无逐资产 license 字段（站点 CC0 声明）、下载需 `include=downloadData`。
2. **M16-ACTION-02 ZIP 解包治理**：`zip.ts` 中央目录解析+全字段校验：路径穿越拒绝、符号链接拒绝、重复名拒绝、条目数/单文件/总量/压缩比上限、声明与实际大小核验、inflate 输出上限。`LibraryStore.importZip` 逐文件走 staging 治理（逐项 hash/许可/来源）、包内依赖解析；ZIP 外层许可证不覆盖内层文件，包内 LICENSE 声明记录为 unverified 层（仍隔离、待人工核实）。恶意样本测试 M16-T40..T46。**TD-023 关闭**。

## 第一层实现（无凭据核心管线）

1. **生成任务模型**（`@aether/providers` types）：六类任务（image/texture/model/material/audio/description）；Prompt+参数在创建时冻结为版本化快照（sha256 versionHash、参数序无关）；幂等键去重（重复提交返回既有任务）。
2. **队列**：并发上限（默认 2）、逐任务超时、失败重试退避（仅 PROVIDER_TIMEOUT/PROVIDER_FAILED 可重试）、取消（AbortSignal 贯穿）、重启恢复定版（running→有剩余尝试重排队、耗尽→失败；终态不变；入库内容哈希幂等使重跑无重复资产）。队列持久化原子写。
3. **Provider 适配器框架**：能力声明带诚实验证标签（VERIFIED/PARTIALLY_VERIFIED/UNVERIFIED/TEST_DOUBLE）；凭据仅引用名（环境注入、内存传递、零落盘，M4-T08 断言队列文件与任务记录不含凭据值）；无凭据明确 `CREDENTIALS_MISSING`、有凭据未实现明确 `PROVIDER_NOT_IMPLEMENTED`，禁止占位凭据与伪造调用记录。已声明三家 API Provider（OpenAI Images/Stability/Tripo，UNVERIFIED，许可条款未核实）。
4. **确定性测试替身**：程序化产出有效 PNG/GLB/WAV/描述 JSON（同提示词同字节），标签 TEST_DOUBLE、产出强制隔离+test-fixture 标记、永不进商用菜单；支持失败注入模式（fail/bad-output/hang/delay）。
5. **输出验证与入库**：生成结果→格式验证（M2 validateAsset，新增 WebP RIFF/VP8/VP8L/VP8X 头与尺寸校验）→许可继承（Provider/模型及版本、任务 ID、生成时间、权重/代码/生成结果/资产四层、输入素材许可来源、Prompt 版本、输出 hash、商用判定及证据状态）→judgeLicense（任一层不明→隔离）→LibraryStore 治理入库。输入素材许可来源必填（不在库中直接拒绝创建）。生成/验证失败零污染正式库。描述类输出为任务级文本（不作文件资产入库，边界明示）。
6. **编辑器「AI 生成」面板**：Provider/模型/能力与验证标签展示、任务创建、队列状态（1.5s 轮询）、取消/重试、结果许可菜单徽标、放置到选中实体（M0 `asset.place`）、玩家模式只读。后端路由+审计、Core Host IPC 写方法锁断言。
7. **跨模块联动**：生成资产→M16 库→M0 放置→M13 诊断运行→导出门控（M4-T17）；M14 脚本图经 `graph.save` 引用生成资产 ID（M4-T17）。

## Agent 中介 Provider（真实生成路径，单独成节）

所有者指出主 Agent 自带生图能力后新增：引擎生成任务可由连接的 AI Agent 履约。

- **通道**：文件投递——引擎写任务清单 `generation/agent-channel/requests/<taskId>.json`，Agent 生成后把结果文件与 `receipt.json`（taskId、promptVersionHash、生成时间、工具信息、逐文件 sha256）放入 `results/<taskId>/`；引擎轮询回执并严格校验（任务 ID/Prompt 版本哈希/文件哈希/大小/文件名安全）后走同一 staging/许可管线。通道状态流转、超时、回填校验有自动化测试（M4-T14/T15）。
- **真实样本验收**：主 Agent 用其媒体工具真实生成的 3 张游戏纹理（grass/stone-brick/wood-plank，WebP，`samples/agent-generated/`）经通道全链入库（M4-T16 + E2E 第 3 段）：任务记录含 Provider=Muse Agent Media、模型信息按工具可得范围记录、生成时间、Prompt 版本、输出 hash（证据 `docs/evidence/m4/agent-samples.json`）；格式验证通过（WebP 尺寸解析）；许可登记：生成结果/权重/代码层按「Meta 生成内容条款未核实」记 unverified → judgeLicense 判 **License Unverified 隔离**（商用导出拦截、非商用放行——正确行为，未为演示伪造许可）。样本 JSON 中的签名 CDN URL 已脱敏（字节与快照 ID 保留）。
- **验证状态口径（交桥接裁决）**：图片模态真实生成已验证（Agent 中介路径）；API Provider 端到端仍 PARTIALLY VERIFIED；3D 生成模态主 Agent 无直接工具，保持 PARTIALLY VERIFIED。

## 第二层（凭据依赖）

`docs/M4_PROVIDER_ONBOARDING.md`：候选 Provider 能力/许可核查方向/接入五步；一键验收脚本 `tests/m4-provider-acceptance.mts`（无凭据明确 BLOCKED 退出码 2、实测通过该行为；有凭据时小样本全链断言）。凭据归所有者，本任务未索取。

## 测试证据

- providers `generation.test.ts` M4-T01..T17：快照版本化、幂等、重试退避、重启恢复、取消/重试、超时、CREDENTIALS_MISSING、凭据零落盘、输入许可必填、test-double 全链隔离+溯源、坏输出零污染、输入溯源、四模态、Agent 通道流转/回执不匹配拒绝、**真实样本链**、跨模块联动。
- asset-library：zip M16-T40..T46 + 网络集成 3 项实跑（常规回归 24 passed/3 skipped）。
- E2E `tests/e2e-m4-generation.mts` PASS：双菜单门控链、失败注入、凭据缺失、Agent 通道真实样本、编辑器面板（截图 `docs/evidence/m4/m4-01/02`）。
- 全量回归：tsc 全仓绿；engine-core 177、scripting 43、runtime 39、preview 23、physics 10、terrain 15、asset-pipeline 19、renderer 12、asset-library 24、providers 17、core-host 30、backend 5/5；e2e-m16 PASS、IT-03/04 PASS；editor/player 构建绿。

## 数据安全

- 凭据：仅引用名+环境注入，值零落盘（测试断言）；错误信息不含凭据。
- 完整性：输出 hash 登记、回执哈希校验、入库 hash 核验（M16 既有）。
- 许可：生成资产不自动商用；test-double 与 Agent 路径强制隔离；输入许可来源必填。
- 恢复：队列重启恢复定版；入库幂等使重跑安全。

## 失败记录（保留）

- 队列取消/重试竞态：重试后旧运行的拒绝覆盖新状态（runSeq 代际守卫修复）；恢复后未泵送（构造后 pump 修复）；超时错误码被取消码覆盖（abort reason 判定修复）。均有回归测试。
- 适配器夹具与真实 API 不一致（ACTION-01 实测抓出并修正，M16-T33 按真实形状重写、理由留档）。
- 样本 JSON 含签名 CDN URL，已脱敏后入库。

## 已知限制

- API Provider 真实调用未验证（PARTIALLY VERIFIED，待所有者凭据）；三家声明适配器 generate 未实现（诚实报错）。
- Agent 中介仅图片模态（纹理/材质图）；3D/音频真实生成无 Agent 工具路径。
- 生成质量/成本/风格一致性/批量生成优化未做（第二层与后续）。
- 描述类输出不作文件资产入库（任务级文本）。
- WebP 验证为头+尺寸校验（非全解码；解码由运行时/浏览器）。

## 技术债

- TD-024（LOW）：生成队列并发为进程内调度，Host 重启靠恢复语义兜底；关闭条件：多 Host/多场景并发压测后评估是否需独立调度器。
- TD-023 已关闭（ZIP 展开登记）；TD-010/019/020/021/022 状态不变。

## 状态分开声明

IMPLEMENTED：第一层全部 + Agent 中介通道。TESTED：单测 17+7 新增、网络集成实跑、E2E 全链、全量回归（见上）。VERIFIED：待 GPT 桥接裁决；第二层 API 端到端 PARTIALLY VERIFIED（凭据依赖），Agent 图片模态真实验证口径交裁决。
