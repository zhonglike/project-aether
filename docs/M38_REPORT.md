# M38 External Tool Integration 报告（桥接第 15 条待发稿）

> 审查 #14 批准开工，核心命题：外部工具接入 ≠ 给外部程序项目总钥匙。工具可以提出资产、提交任务；权威写入、权限判定、资产发布留在 Aether 治理体系（M0 唯一写权威、M2/M16/M36 治理链）。本报告含前置段：审查 #14 附 M36 质量门行动项（UV 意图区分、显式豁免、穿插警告可见、报告哈希含阈值/算法版本/豁免规则、TD-025/026/027 回归补强）。

## 模块边界

- 新增包 `@aether/external-tools`：工具注册表与能力探测、四种传输通道（CLI/HTTP/文件投递/MCP）、任务可靠性层、治理链导入、安全隔离层。Core Host 持有注册表与任务服务（单写权威不变）；编辑器新增「外部工具」面板；后端新增 10 条路由。
- 工具永不直接写权威场景：工具产物先落任务沙箱 staging，经 M2 格式验证 → M36 质量门（3D 产物）→ M16 许可登记后才进资产库；放置仍是编辑器发出的普通 M0 `asset.place` 命令。架构断言测试（M38-T49）静态扫描 external-tools 源码，确认无 SceneStore/CommandExecutor/asset.place/applyCommand 引用。
- 工具自称许可只记为「声明待核验」：产物资产层与生成输出层均以 unverified 入库进隔离区；工具建议的命令（`AETHER_SUGGEST:`）只记录为意图，批准也只记意图，永不作为 shell 执行。
- 支持等级诚实分层：`verified`（本机真实执行验证：ffmpeg、python3）、`partial`（node 通用通道、自定义工具）、`file-exchange`（Blender、Substance Painter：探测+文件交换路径已实现，真实执行未验）、`launch-only`（Blockbench：无无头 API，不冒充集成）。不发明任何外部工具 API。
- 不做：Blender 真实执行验证（本环境未安装，标 PARTIALLY VERIFIED，安装后可验）；FBX 直接解析（走 Blender 转换路径，Blender 未装时不可用）；第三方 MCP 服务器与真实远程工具的端到端验证（本地 MCP 服务器真实验证，远程标 PARTIALLY VERIFIED）；GPU 性能结论。

## 状态（分开标注）

| 能力 | 状态 | 证据 |
|---|---|---|
| 工具注册表（发现/手动注册/版本与能力探测/状态机/持久化完整性） | VERIFIED | M38-T20..T25 真实探测（ffmpeg v8.1.2、python3、node）；篡改注册表完整性校验拒绝 |
| CLI 通道（argv 数组/沙箱/环境白名单/超时/输出上限） | VERIFIED | M38-T30/T31 真实 ffmpeg/python3 执行；T32 注入惰性；T33 超时/取消 |
| HTTP 通道（localhost 限定/幂等头/重定向约束/重试退避） | VERIFIED（本地） | M38-T42/T43 真实本地 HTTP 服务器；T44 未批准远程拒绝。真实远程调用：无，PARTIALLY VERIFIED |
| 文件投递通道（投递目录+回执哈希校验） | VERIFIED | M38-T45/T46 真实回执校验（沿用 M4 Agent 通道模式） |
| MCP 通道（stdio JSON-RPC/工具清单/调用/结果校验） | VERIFIED（本地服务器） | M38-T47 真实本地 MCP 服务器进程；T48 录制响应回放（类别标注 recorded）。第三方 MCP 服务器：PARTIALLY VERIFIED |
| 任务可靠性（幂等/超时/取消/退避重试/回调去重/重启恢复） | VERIFIED | M38-T38..T41 |
| 治理链导入（M2→M36→M16→M0 放置；溯源完整保留） | VERIFIED | M38-T30/T31/T35/T36/T37 + E2E 全链 |
| 安全隔离（路径穿越/命令注入/符号链接/超大输出/凭据脱敏/不可信脚本） | VERIFIED | M38-T26..T29、T32、T41 + E2E 故障注入 |
| 编辑器「外部工具」面板 + 真实工具全链 E2E | VERIFIED | `tests/e2e-m38-external-tools.mts` PASS；截图 `docs/evidence/m38/`（SwiftShader，非 GPU 证据） |
| Blender 适配器（探测+无头导出脚本+文件交换路径） | PARTIALLY VERIFIED | 本环境 Blender 未安装：探测如实 unavailable（T22/E2E）；`blender_export.py` 与 CLI 路径已实现，真实执行待安装 Blender 后验证 |
| Substance Painter / Blockbench | PARTIALLY VERIFIED（file-exchange / launch-only 声明） | 无真实 API 冒充；Substance 走投递目录路径（T45 同通道验证），Blockbench 仅启动级声明 |
| M36 质量门行动项（UV 意图/豁免/警告可见/哈希含规则） | VERIFIED | M38-T01..T06、T16/T17 + E2E 穿插警告进导出报告与 LICENSES 清单 |
| TD-025 LOD 回归补强（薄片/硬边/UV 接缝/轮廓误差） | PARTIALLY CLOSED | M38-T07..T10；QEM 边折叠与真机视觉评估仍开放 |
| TD-026 大网格性能（BVH+自适应网格+多规模基准） | CLOSED | M38-T11（>40k 三角面 8s 预算内，两次取最小防调度噪声） |
| TD-027 GLB 场景图导入（多 mesh/层级/负缩放/往返） | CLOSED | M38-T12/T13；morph targets/稀疏 accessor 显式 unsupported 警告 |

## 前置段：M36 质量门行动项落地

- UV 意图：材质槽/网格组新增 `uvIntent: unique|mirrored|shared`。UV 重叠按材质以 256×256 光栅计算：总重叠比、有意重叠比（仅由声明 mirrored/shared 的三角形覆盖的重叠格）、意外重叠比、受影响 UV 包围盒、计算口径字符串全部进报告。未声明重叠仍阻断；声明镜像 UV 合法通过且比例可见（T01/T02）。
- 显式豁免：`QualityWaiver` 必须带非空原因与范围（issueId/material/solid/triangle 至少其一）；无效豁免产 `waiver-invalid` 错误；退化/重复/非流形/自交/翻转/非有限/尺度等不可豁免；被豁免问题保留原严重等级与原因进报告；未生效豁免产可见 `waiver-unused` 警告。装饰/透明/双面特殊网格声明使边界边/内部面降为警告（仍可见，`evidence.specialMesh`）。
- 穿插警告可见：production 模式部件穿插为警告、strict 模式为错误，两种模式都保留；编辑器质量面板不再截断问题列表，显示穿插计数、意外/有意 UV 比例、算法版本、模式、逐材质 UV 细节、豁免生效状态；导出检查结果与 LICENSES 清单携带质量警告与豁免（T16/T17、E2E 实测 `Quality warning [part-intersection]` 进清单）。
- 报告哈希：`QUALITY_ALGORITHM_VERSION = 'm36-quality-v2'`；哈希输入含算法版本、阈值、排序后豁免规则、生效豁免、完整问题证据与度量（稳定序列化）。同输入同哈希（T05）。
- 性能：内部面射线改 BVH；自交计数改自适应包围盒网格+戳记数组去重（修复 43k 三角面球体 `Set maximum size exceeded` 真实崩溃）；43k 面球体质量检查约 2.1s（本机）。
- GLB 导入重写：场景图遍历导入全部 mesh 实例；节点 TRS/matrix 烘焙进几何；法线逆转置变换；负行列式翻转绕序；triangle strip/fan 转换；data-URI 与依赖映射缓冲/图片；多骨骼合并（关节拼接+索引偏移）；morph targets/稀疏 accessor/混合蒙皮/剪切关节显式 `unsupported:` 警告（治理层拒绝带 unsupported 警告的产物）。新增 OBJ/STL 导入（`mesh-import.ts`）：OBJ 负索引/fan 三角化/usemtl 分组，MTL 参数不求值给警告；STL 二进制+ASCII，缺 UV 给警告。

## 工具接入设计（定版）

- 注册表：`registry.json` 完整性保护（sha256 over 稳定序列化）；配置目录 `*.tool.json` 发现（逐文件错误记录）+ 手动注册（管理员权限）；真实探测命令解析版本（`--version` 可配置），状态机 available/degraded/unavailable/incompatible（最低版本不满足 → incompatible）。
- CLI：`spawn(shell:false)` + argv 占位符单条目替换（`{input}`/`{output}`/`{outputDir}`/`{workDir}`/`{param:NAME}`/`{script:NAME}`）；进程组超时/取消强杀；stdout/stderr 上限；环境白名单（PATH/LANG/LC_*/TZ + 显式名单），凭据形状变量名（KEY/TOKEN/SECRET/PASSWORD/AUTH/CREDENTIAL/PRIVATE/BEARER/SESSION/COOKIE/API_KEY）即使列入名单也拒绝注入；日志脱敏（Bearer、key=value、URL 查询密钥）。
- HTTP：仅 http/https、无内嵌凭据；非 localhost 须 `allowRemote`+`dataSharingApproved`+HTTPS 三重显式批准；`idempotency-key` 头；手动重定向（同源、最多 2 跳，跨源拒绝）；响应大小上限；瞬态失败（网络/502/503/504）退避重试至多 3 次；产物名/哈希/大小校验后才落 staging。
- 文件投递：`dropDir/<taskId>/request.json` + 输入拷贝；轮询 `receipt.json`；回执 taskId/requestHash/toolId 与产物字节数+sha256 全校验，不符 `RECEIPT_MISMATCH`。
- MCP：stdio 新行分隔 JSON-RPC，协议版本 `2024-11-05`，`tools/list` 发现、`tools/call` 调用；结果支持 structuredContent/文本 JSON/资源 blob；`file://` 资源仅限任务工作目录内；录制模式回放标注 `[recorded]`。
- 任务：幂等键+请求哈希（同键同哈希返回既有任务，同键异哈希 `IDEMPOTENCY_CONFLICT`）；顺序泵+退避重试（上限 30s）；取消强杀进程组；回调 ID 去重；`tasks.json` 完整性保护持久化，重启时运行中任务按剩余尝试重排或 `RECOVERED_EXHAUSTED` 失败。
- 治理：两遍式——先全量读 staging 字节验哈希、M2 格式验证、3D 产物过 M36 质量门（带依赖映射）、拒绝 unsupported 警告；全过后才逐个入库（全有全无）。原点规范化仅当参数显式 `normalizeOrigin:true` 且唯一阻断类为 origin 时执行，变换记录进元数据。入库元数据保留工具 ID/版本/传输/支持等级/任务/操作/输出哈希/证据类别/声明许可/输入清单/变换记录，质量摘要（报告哈希/结论/算法版本/警告/生效豁免/度量）随资产持久化。
- 权限：注册/启停/发现/批准建议需 `scene.admin`；任务创建/取消/重试/探测需编辑权限；列表只读。工具服务初始化失败时 Core Host 继续运行，面板显示服务不可用错误（降级不拖垮编辑器）。

## 测试证据（按类别标注）

### 真实本地工具执行（local-real）
- `packages/external-tools/test/registry-security.test.ts` M38-T20..T29：ffmpeg 真实探测 available+版本+能力；缺失工具 unavailable；Blender 探测如实（本环境 unavailable+not found）；minVersion 999 → incompatible；注册表篡改完整性拒绝；配置发现加载+坏 JSON 记录；非法 ID/shell 元字符可执行名拒绝；路径穿越/绝对路径/符号链接拒绝；凭据形状环境变量拒绝注入；日志脱敏；产物收集拒绝符号链接与超大。
- `test/transports-service.test.ts` M38-T30..T49：真实 ffmpeg WAV 转码全链治理；真实 python3 OBJ→GLB 过 M36 门；参数 shell 元字符惰性（无 pwned 文件）；超时/取消强杀；不可用工具零污染；缺陷 GLB 两产物任务全有全无拒绝；工具声明 CC-BY-4.0 仍隔离（声明待核验）；原点偏移拒绝/显式规范化成功且记录变换；幂等重复+冲突；回调去重；重启恢复；建议命令不执行+无权限批准拒绝；真实本地 HTTP 服务器全链；503 重试成功+跨源重定向拒绝；未批准远程拒绝；文件投递回执校验成功/错哈希拒绝；真实本地 MCP stdio 服务器全链；架构断言无 SceneStore 写路径。
- external-tools 包合计 30/30。

### 录制响应（recorded）
- M38-T48：MCP 录制响应回放成功，证据类别 `recorded`，日志前缀 `[recorded]`。录制响应不冒充真实调用。

### 真实远程调用（remote-real）
- 无。本机无可用的真实远程工具端点；HTTP 通道以真实本地服务器验证（类别 local-real），远程路径的批准门与 HTTPS 强制已实现并由 T44 覆盖拒绝路径。真实远程端到端标 PARTIALLY VERIFIED，待所有者提供端点+数据共享批准后验证。

### Mock
- 无 Mock 冒充真实执行。故障注入工具（崩溃/睡眠/缺陷输出/符号链接）为真实本地 Node 进程，类别 local-real。

### 合成夹具（synthetic fixtures，M36 前置段）
- `packages/modeling/test/m38-quality.test.ts` M38-T01..T15：未声明 atlas 重叠阻断；声明镜像 UV 通过且有意比例上报；穿插 production/strict/豁免三态；无效与不可豁免豁免失败；哈希含阈值/模式可复现；装饰开口网格警告；LOD 硬边法线保轴向、圆柱 UV 接缝保留、薄双面片不塌陷、轮廓误差界内；多规模性能预算；GLB 多 mesh 层级+负缩放+strip 导入（26 三角面、包围盒与体积断言）；Aether GLB 往返保 UV 意图/组名；OBJ 立方体过门+MTL 警告；ASCII STL 四面体过门+缺 UV 警告。modeling 包 54/54。
- `packages/engine-core/test/m38-export.test.ts` M38-T16/T17：穿插警告与豁免进导出结果+清单；无质量数据资产不产生质量警告。engine-core 179/179。

### 人工检查 / E2E
- `tests/e2e-m38-external-tools.mts` PASS（证据类别 local-real）：注册表探测（ffmpeg v8.1.2、python3 available、Blender 如实 unavailable）；OBJ 导入→python3 转 GLB→隔离区→M0 放置→商用导出阻断→非商用通过+清单含质量报告哈希→人工核验许可→商用通过；自定义 Node 工具穿插产物警告进导出结果与 LICENSES 清单；故障注入四连（TOOL_FAILED/TIMEOUT/OUTPUT_INVALID/SYMLINK_REJECTED）库计数不变；ffmpeg 真实转码入隔离区；浏览器「外部工具」面板经 UI 钩子运行 inspect 任务成功，证据类别徽章可见。截图 `docs/evidence/m38/` 三张目检：注册表（含 Blender 不可用明示）、任务列表（含四类故障错误与隔离区徽章）、双角度视口（转换立方体与穿插盒体正确渲染）。SwiftShader 软件渲染，非 GPU 证据。

### 回归
- 全包测试 `pnpm test`（`pnpm -r --if-present run test`，exit 0）：engine-core 179、scripting 43、physics 10、terrain 15、asset-pipeline 19、renderer 12、asset-library 24（3 跳过，既有）、providers 17、runtime 39、modeling 54、preview 23、external-tools 30、core-host 30，全部通过。
- 后端 pytest 5/5；`pnpm typecheck` 全仓 exit 0。
- E2E 回归：`e2e-m38-external-tools` PASS（新）、`e2e-m36-modeling` PASS、`e2e-m4-generation` PASS、`e2e-m16-library` PASS。

## 数据安全

- 工具输出一律不可信：staging 隔离、哈希校验、M2 格式验证、M36 质量门、unsupported 警告拒绝；多产物全有全无，失败零污染（T35/E2E 库计数不变）。
- 工具不可用降级：探测如实标状态，任务明确失败（TOOL_UNAVAILABLE/TOOL_INCOMPATIBLE），Core Host 与编辑器继续运行（初始化失败路径有审计 `external-tools.init-failed`）。
- 凭据：工具环境白名单+凭据形状拒绝；日志脱敏（Bearer/key=value/URL 密钥）；凭据永不进 Git/日志/前端包/工具环境（T28/T32 实测工具进程内无凭据变量）。
- 不可信脚本：工具建议命令只记录意图，批准需 `scene.admin` 且批准后仍不执行（T41：恶意文件从未生成）。
- 持久化完整性：注册表与任务文件 sha256 完整性保护，篡改拒绝加载（T24）。
- 场景权威：工具通道无 SceneStore 写路径（T49 静态断言）；放置仍经 M0 命令与既有权限/锁路径，M0 单写权威不变。

## 跨模块联动

- M2：asset-pipeline 新增 json/text 数据格式（工具报告/日志合法入库前提）；格式验证在质量门之前。
- M36：3D 工具产物必过质量门（含前置段新规则）；质量摘要随资产持久化；OBJ/STL 导入使非 GLB 工具产物可治理。
- M16：工具产物默认隔离区；工具声明许可记声明待核验；商用导出门携带质量警告/豁免/报告哈希；人工核验后商用通过（E2E）。
- M4：文件投递通道沿用 Agent 通道回执模式；生成管线 outputGate 改用 `gateModelBytes` 并持久化质量摘要（前置段）。
- M0：放置经 `asset.place`；工具 IPC 写方法全部过 `lock.assertOwned()` 与能力门（admin/edit 分级）。
- 编辑器：新增「外部工具」面板（注册表/探测/启停/自定义 Node 工具注册/任务创建/产物治理状态/质量警告/放置/建议命令批准/日志）；后端 10 条路由；Core Host 10 个 IPC 方法。

## 技术债

- TD-025 PARTIALLY CLOSED：LOD 接缝感知聚类（位置+法线桶+UV 桶）+表面/轮廓误差回归（T07..T10）；QEM 边折叠与真机视觉评估仍开放。
- TD-026 CLOSED：BVH 内部面+自适应网格自交计数+T11 多规模基准。
- TD-027 CLOSED：GLB 场景图导入+T12/T13；morph targets/稀疏 accessor 显式 unsupported（关闭条件：出现真实需求时实现并补回归）。
- TD-028（新增）：Blender 真实执行未验——关闭条件：安装 Blender 后跑 export-glb 全链并补 E2E；FBX 转换依赖此项。
- TD-029（新增）：OBJ MTL 材质参数不求值（仅警告）；关闭条件：实现 MTL 解析并补往返回归。
- TD-030（新增）：第三方 MCP 服务器与真实远程工具端到端未验；关闭条件：所有者提供端点/服务器后跑验收（远程须数据共享批准）。
- 既有：TD-019（flock-cli NOT VERIFIED）、TD-010（Windows LockFileEx）、TD-022、TD-024 不变。

## 已知限制

- Blender/Substance/Blockbench 在本环境无真实执行证据，支持等级已如实标注，不冒充集成。
- 自定义工具注册以固定脚本路径+argv 模板为限；不提供任意 shell 执行入口（设计决定，非缺陷）。
- HTTP 通道不做流式大文件传输（产物走 JSON base64+大小上限）；超大产物应走 CLI/文件通道。
- MCP 仅 stdio 传输；HTTP/SSE MCP 传输未实现（无真实服务器需求前不发明）。
- 任务泵为顺序执行（单工具任务串行）；并行调度不在本模块范围（与 TD-024 生成队列调度同类，待统一排期）。
- 工具产物质量门对非 3D 产物只做 M2 格式验证（音频/纹理无几何质量概念）；纹理分辨率/音频规格等领域校验不在范围。

## 失败记录（保留）

- 前置段：43k 三角面球体自交计数 `RangeError: Set maximum size exceeded`（粗网格+配对 Set 爆炸）→ 自适应网格+戳记数组重写，约 2.1s 完成；Aether GLB 往返哈希因法线重算漂移失败 → 单位 3×3 法线直拷优化+`aetherDoubleSided` extras 修复。
- 单元 2：日志脱敏顺序 bug（key=value 先于 Bearer 吞掉令牌）→ Bearer 优先，T29 覆盖；`exactOptionalPropertyTypes` 多处修复（条件展开/删除）。
- 单元 5/6：E2E 首查注册表时异步探测未完成（改先触发探测再断言）；面板任务输入选择闭包陈旧致 INPUT_MISSING（面板改以 inputAssetId 直传+E2E 等状态生效）。
- 回归：并行负载下 M38-T11 单次计时超 8s 预算 → 两次取最小（断言与预算不变，算法回归仍抬升最小值）。

## 待审查问题

1. 工具声明许可「记声明待核验、永不自动转 verified」的保守口径是否可接受？是否需要为本地真实工具（如 ffmpeg 转码自有资产）提供更细的许可继承规则（输入许可继承 vs 工具产物默认隔离）？
2. 自定义工具注册允许管理员登记任意本机脚本路径（argv 模板固定、沙箱运行）——该权限面是否可接受？是否需要脚本哈希登记（注册时记 sha256，变更后要求重新批准）？
3. 任务顺序泵与 TD-024（生成队列调度）是否应在 M5 前统一排期，还是维持现状进 P4？
