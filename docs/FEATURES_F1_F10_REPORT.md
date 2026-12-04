# F1–F10 功能批次 + M26-ACTION-01 报告

授权：所有者指令 2026-12-04 + 审查 #18（功能与治理）+ 审查 #19（M26 PASS WITH ACTIONS，F1–F10 批准启动）。实施顺序（严格逐项独立提交）：M26-ACTION-01 → F10 → F4 → F5 → F6 → F7 → F8 → F1 → F2 → F3 → F9。

统一验收门（审查 #18/#19）：每项先设计与验收标准 → 单元+集成测试 → 真实功能验证（非 Mock）→ UI 项端到端路径（截图目检、SwiftShader 标注）→ 受影响模块回归（批次末全量 `pnpm test` + typecheck）→ 失败注入/权限/完整性测试（适用时）→ 双语文案。场景写入经 M0；资产入库经 M16/M36 治理；不弱化失败断言。

---

## 0. M26-ACTION-01 — Benchmark Load Contamination Control

### 设计

- 新模块 `packages/perf-lab/src/load-monitor.ts`：
  - `LoadMonitor`：运行期间按固定间隔（250ms）采样系统 CPU 忙碌率（`os.cpus()` 时间差分）、本进程 CPU 率（`process.cpuUsage()` 差分）、外部 CPU 率（系统忙碌 − 本进程，归一化到全机容量）、1 分钟负载均值及其每核值、可用内存（`os.freemem`）、本进程 RSS；采样窗记录起止时间、样本数与汇总（均值/峰值/最小可用内存）；并行任务状态由外部 CPU 率与负载均值得出（`none-detected` / `external-load-present`）。
  - `classifyRun()`：三分类——`INVALID`（未完成：错误/超时/样本不完整/负载遥测不可用）、`CONTAMINATED`（负载超阈值，逐项给出原因）、`VALID`。污染样本保留在记录中、永不静默丢弃、永不混入通过宣称。
  - `FORMAL_METHODOLOGY`：固定方法论（进程预热 60/300 帧、场景预热 120 帧、测量 2400 帧、采样间隔 250ms、正式运行需 ≥3 次独立进程 VALID、容差口径与 stats.ts 定版一致）+ `methodologyHash`。
- `runBenchmark` 集成：全程负载采样；报告新增 `methodology` / `load` / `classification` 字段；样本完整性校验（每场景 warm 帧数 == 测量帧数，否则 INVALID）。
- 新模块 `packages/perf-lab/src/formal-benchmark.ts`：`runFormalBenchmark()` 逐次 spawn 独立子进程（`formal-child.ts` 入口，带超时强杀），保留全部运行记录（VALID/CONTAMINATED/INVALID 含失败与超时）；`aggregateFormalRuns()` 仅以 VALID 运行聚合（每场景中位数 + 跨度、VALID 间两两 `compareReports`），`formalPass` 要求 ≥3 VALID 且两两容差通过。
- 阈值依据：实测噪声标定（空闲 vs 1/2/4 个 CPU 燃烧进程下帧时 p95 偏差与外部 CPU 率关系），标定数据写入 `docs/M26_PERF_LAB.md` 负载污染控制节；阈值取在 p95 偏差逼近容差门（25% 或 0.5ms 下限）之前。
- 编辑器「性能」面板显示运行分类与负载摘要；CONTAMINATED 时明示「非正式证据」。

### 验收标准

1. 分类逻辑单测：合成负载窗覆盖 VALID/CONTAMINATED（各阈值）/INVALID（错误、超时、样本不全、遥测不可用）全部分支，原因逐项可读。
2. 污染处理：污染记录保留且不进入聚合；严格阈值下正式运行 formalPass=false 且记录完整。
3. ≥3 独立进程聚合：真实子进程运行（pid 互异且 ≠ 父进程），每轮报告+负载窗+分类齐全；聚合中位数/跨度正确。
4. 既有 perf-lab 18/18 不弱化保持绿；报告哈希/比较语义不破坏（新字段可选兼容旧报告）。
5. 阈值有实测标定依据文档。

### 实施记录（2026-12-04）

- 实现：`load-monitor.ts`（同步采样点 + 定时器双通道、相位标注、测量段可用率）、`formal-benchmark.ts`（独立子进程 ≥3 VALID、两两复现、全记录保留）、`formal-child.ts`；报告新增 methodology/methodologyHash/load/classification（旧报告兼容）；compareReports 对非 VALID/方法论不一致拒作正式证据；编辑器面板分类徽标+污染警告+负载摘要；审计事件带 classification。
- 标定：两轮实测（空闲/1/2/4 燃烧进程）。setInterval 在同步帧循环中无法触发 → 改同步采样点；loadAvgPerCore 在配额下不可判别 → 只记录不门控。阈值：可用率 ≥0.70、最差段 ≥0.60、外部均值 ≤0.40、可用内存 ≥256MiB。
- 方法论 v2（v1 正式运行失败驱动，失败记录保留 `formal-benchmark-v1-failed.json`）：暂停统计（>max(10×p50,5ms)）；p99 条件门控（暂停 ms 占比 <1% 时门控，地板 1.0ms 由 5 次干净 VALID 运行噪声标定：最大两两差 0.78ms）；暂停帧占比 >0.5% → CONTAMINATED；测量帧 9600；尝试上限 8；进程预热中规模 120/1200。GC 排除（Scavenge ≤3.2ms）、客体 cgroup 无节流计数 → 暂停为宿主级饥饿，客体仅能以可用率+暂停占比代理（未验证边界：宿主 steal 不可见）。
- 测试：`pnpm --filter @aether/perf-lab test` 36/36（既有 18 未弱化 + 新增 18：分类分支、聚合、真实采样、独立进程正式运行、不可能阈值全污染、暂停统计、p99 地板）；M26-T11 曾被并行负载翻转两次 → patch 计时五样本取最小（独立运行 25–37ms vs 48–117ms，优势真实）。
- 正式证据：`tests/m26-benchmark.mts` → formalPass=true（3 VALID、两两全绿、methodologyHash 0a749b99d441）；E2E `tests/e2e-m26-perf.mts` PASS，面板对节流运行正确显示 CONTAMINATED+原因（证据 `docs/evidence/features/action01-panel-contaminated.png`，SwiftShader）。
- 变更文件：packages/perf-lab/src/{load-monitor,formal-benchmark,formal-child}.ts（新）、{frame-collector,benchmark,report,stats,index,preview-metrics}.ts、test/load-control.test.ts（新）；apps/editor/src/{PerfPanel.tsx,api.ts}；services/core-host/src/main.ts；tests/m26-benchmark.mts；docs/M26_PERF_LAB.md、docs/evidence/m26/*。
- 状态：IMPLEMENTED + TESTED + VERIFIED（正式运行与 E2E 均实测）。GPU 性能仍 NOT VERIFIED（不变）。

---

## 1. F10 — aether doctor（tools/cli）

### 设计与验收标准

- `runDoctor({projectDir, runVersion?})` 只读健康检查，永不写文件、永不执行修复（只打印建议）。检查项（id 稳定）：
  - `env.node`（≥20）、`env.pnpm`（存在+版本）、`env.python`（项目含 services/backend 时要求 ≥3.10）。
  - `structure.root`（package.json 可解析）、`structure.workspace`（pnpm-workspace.yaml 声明目录存在）、`structure.packages`（各 workspace 包 package.json 可解析）。
  - `deps.installed`（node_modules 存在）、`deps.workspace-links`（每个 workspace:* 依赖可解析到真实包）。
  - `config.tsconfig`（tsconfig.base.json 与各包 tsconfig 按 JSONC 可解析）。
  - `assets.library`（资产库 index.json 可解析、条目完整性标记）、`assets.refs`（场景 JSON 中 assetRef 的 assetId 均存在于库、contentHash 一致）、`assets.license`（judgeLicense 汇总：commercial/non-commercial/quarantine 计数，隔离资产逐项报告）。
  - `tests.inventory`（packages/*/test、tests/*.mts、backend pytest 计数；总数为 0 报错）。
- 严重度 error/warning/info；退出码：0 健康、1 有 error、2 doctor 自身失败（参数/目录不可读）；`--strict` 时 warning 也失败。修复建议只打印（如 `pnpm install`），绝不自动执行。
- CLI：`aether doctor [--project <dir>] [--json] [--strict]`，双语输出。
- 验收：健康 fixture 退出 0；破损 fixture（缺失依赖、坏配置、悬空资产引用、隔离许可）逐项报告；fixture 树哈希前后不变（只读证明）；对真实仓库运行并记录输出为证据。

### 实施记录（2026-12-04）

- 实现：`tools/cli/src/doctor.ts`（runDoctor + renderDoctorReport）、`cli.ts`（`aether doctor [--project] [--json] [--strict]`）；资产/许可检查复用 engine-core 的 judgeLicense/validateLicenseRecord（真实治理判定，非自创口径）；场景引用收集 assetRef{assetId,contentHash} 并校验库内存在性与哈希一致性。
- 测试：`pnpm --filter @aether/cli test` 8/8——健康 fixture 退出 0、缺失 workspace 依赖/坏 package.json+tsconfig/悬空引用+过期哈希/隔离许可逐项报告、只读树哈希不变、缺失目录退出 2、缺 pnpm 报错带建议。
- 真实验证：对真实仓库运行退出 0（20 包、21 tsconfig、unit 48/e2e 38/python 2，证据 `docs/evidence/features/f10-doctor-real-repo.txt`）；CLI 入口实测破损目录退出 1、缺失目录退出 2。
- 变更文件：tools/cli/src/{doctor.ts,cli.ts,index.ts}、tools/cli/test/doctor.test.ts、tools/cli/package.json（+engine-core 依赖、test/doctor 脚本）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 2. F4 — 资产引用报告（asset-library + 编辑器 + Core Host）

### 设计与验收标准

- 新模块 `packages/asset-library/src/duplicates.ts`：
  - 精确重复：contentHash 相同分组（≥2 条目）。
  - 近似重复候选（仅候选、永不自动合并/删除）：同 kind+format 且（规范化名称相同/编辑距离 ≤2，或字节长相同且名称词元重叠），每候选带理由。
  - 哈希相同 ≠ 许可相同：每组逐资产呈现 judgeLicense 判定（menu/licenseId）；组内 menu 或 licenseId 不一致 → licenseConflict 标记并列明。
  - `mergeImpact(entries, referenceReport, group, keepId)`：合并影响报告（只报告不执行）——需重指向的引用清单、保留资产的许可后果、被引用/隔离状态保留说明。
- Core Host IPC `libraryDuplicates`；编辑器面板「重复资产」区：分组、许可冲突徽标、影响报告展开；无合并/删除按钮。
- 验收：精确重复检出；近似候选带理由且不误报无关资产；许可冲突标记；影响报告引用数与 F4 报告一致；纯函数零变更（输入条目不被修改）。

### 实施记录（2026-12-04）

- 实现：`packages/asset-library/src/duplicates.ts`（findDuplicates/mergeImpact/normalizeAssetName）；Core Host `libraryDuplicates` IPC + 后端 GET/POST 路由；面板「重复资产」区（分组、许可冲突、影响报告；无合并/删除按钮）。
- 测试：asset-library 35/35（F5-T01..T06：精确分组、许可冲突逐资产呈现、近似候选理由与误报排除、影响报告重指向+许可后果、纯函数零变更）；E2E `tests/e2e-f5-duplicates.mts` PASS（近似候选检出、影响报告后库条目数不变=未执行合并，证据 `docs/evidence/features/f5-01-duplicates-panel.png`）。
- 边界：库导入按哈希去重，故单库内精确重复主要来自历史/外部条目集——精确分组路径由单测覆盖；近似判定基于名称/字节长信号（不解码几何），仅作候选。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

### 设计与验收标准

- 新模块 `packages/asset-library/src/references.ts`：`buildReferenceReport(scenes, entries, registry?)` 反向引用查询，覆盖全部真实引用类型：
  - `scene-entity`：实体组件 assetRef 字段（注册表驱动，含未知组件的 assetRef 形状深扫）；
  - `prefab-template`：`settings.prefabs[].template[].components` 内 assetRef；
  - `prefab-override`：PrefabInstance overrides 内 assetRef；
  - `script-graph`：`settings.graphs[].nodes[].params` 中 assetRef 形状或与已知资产 ID 精确匹配的字符串参数；
  - `scene-setting`：settings 其余位置的 assetRef 形状（带路径）；
  - `library-dependency`：资产库条目 dependencies（资产→资产）。
- 每条引用记录 assetId + 定位（sceneId/entityId+名称/component/field 或 prefabId/localId 或 graphId/nodeId/param 或 fromAssetId）+ contentHash 一致性标记（引用哈希与库内哈希不一致 → stale 标记）。
- `deletionGuard(report, assetId)`：返回 referenced 与引用清单——删除前守卫（库尚无删除 API，守卫供删除流程与面板使用；被引用资产明确标记）。
- Core Host IPC `libraryReferences`：对当前场景 + 资产库生成报告；`libraryExportCheck` 改用共享扫描器（引用集合口径扩大到预制体/脚本图，更严格）。
- 编辑器 AssetLibraryPanel：每资产显示引用数徽标与定位列表、被引用标记（删除前检查）。
- 验收：构造含实体/预制体模板/预制体覆盖/脚本图/库依赖引用的场景，断言报告完整且定位准确；未引用资产报告为空；stale 哈希标记；E2E 面板可见引用信息并截图。

### 实施记录（2026-12-04）

- 实现：`packages/asset-library/src/references.ts`（buildReferenceReport/deletionGuard/describeReference）；Core Host `libraryReferences` IPC + 后端 `GET /library/references`；`libraryExportCheck` 改用共享扫描器（引用口径含预制体/脚本图/设置 + 依赖闭包，只严不松）；编辑器面板引用徽标、定位列表、删除守卫文案、悬空引用警告。
- 测试：asset-library 29/29（新增 F4-T01..T05：六类引用全覆盖与精确定位、未引用为空、stale 哈希、悬空分离、多场景归属）；E2E `tests/e2e-f4-references.mts` PASS（API 断言 + 面板徽标/守卫目检，证据 `docs/evidence/features/f4-01-reference-panel.png`，SwiftShader）；回归 e2e-m16-library PASS。
- 边界：Core Host 报告覆盖当前加载场景（函数本身支持多场景）；脚本图字符串参数仅当与已知资产 ID 精确匹配时计引用（避免误报）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 3. F5 — 重复资产查找（asset-library + 编辑器）

### 设计与验收标准

- 新模块 `packages/world-builder/src/presets.ts`：四个确定性模板构建器 `buildPresetBlueprint(templateId, {seed, size?, mode?})`：
  - `island`（海岛村落）、`canyon`（峡谷要塞）、`harbor`（湖畔港口）、`plains`（平原城镇）。
  - 每模板含聚落、道路/桥梁、水系、植被区、POI（出生点/水晶/NPC）与任务 gameplay；地形感知放置：采样真实地形网格把聚落/POI 吸附到坡度与水位合法点（确定性搜索）。
  - Blueprint 记录 `template: {templateId, generatorVersion, parameters}` 快照（seed/size/mode）；`PRESET_GENERATOR_VERSION` 常量随构建器版本化。
- Core Host IPC `worldPresets`（列表）/ `worldPreset`（按模板+种子构建，返回 blueprint 走既有校验→生成流程）；编辑器 WorldBuilderPanel 预设画廊区（模板卡 + 种子 + 载入蓝图）。
- 验收：每模板 validateBlueprint + validateAgainstTerrain 零 error；generateWorld 成功且 M13 基线无 error 级诊断；确定性（同 seed+version+params → blueprintHash 相同，不同 seed → 不同）；模板元数据完整。

### 实施记录（2026-12-04）

- 实现：`packages/world-builder/src/presets.ts`（四模板地形感知构建、PRESET_GENERATOR_VERSION=1.0.0、template 元数据快照）；Core Host `worldPresets`/`worldPreset` IPC + 后端路由；WorldBuilderPanel 预设画廊（卡片载入既有校验→生成流程）。
- 测试：world-builder 31/31（F6-T01..T05：三一种子×四模板空间+地形校验零 error、元数据往返、确定性哈希、四模板生成世界 M13 零 error 诊断）；E2E `tests/e2e-f6-presets.mts` PASS（API 确定性 + 生成 + 画廊目检，证据 `docs/evidence/features/f6-01-preset-gallery.png`，SwiftShader）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 4. F6 — Blueprint 预设画廊（world-builder + 编辑器）

---

## 5. F7 — 种子随机化与变体生成（world-builder + 编辑器）

### 设计与验收标准

- `packages/world-builder/src/variant.ts`：`variantBlueprint(bp, seed)` 生成同源变体：
  - 带 template 元数据的蓝图 → 同模板同参数新种子重建；
  - 其他蓝图 → 克隆后换种子并对新地形重吸附聚落/POI（道路端点同步），保持结构；
  - 变体蓝图记录 `variant: {fromBlueprintId, fromSeed, seed}` 来源。
- Core Host IPC `worldVariant`：`{blueprint, seed?}` → `{ok, seed, blueprint, issues}`；seed 省略时随机生成并回显（面板显示）。预览先行：变体只载入编辑器并校验，用户确认后经既有 `worldGenerate` 单 M0 事务提交；单次 Undo 恢复原世界；生成失败零污染（场景哈希不变）。
- 编辑器：随机种子按钮（种子可见可改）、「生成变体」按钮。
- 验收：固定种子可复现（哈希一致）；变体与原蓝图不同且校验零 error；失败生成场景哈希不变；变体提交后单次 Undo 恢复原哈希。

### 实施记录（2026-12-04）

- 实现：`packages/world-builder/src/variant.ts`（模板重建/reseed 重吸附双路径、variant 来源记录、randomSeed）；Core Host `worldVariant` IPC + 后端路由；面板随机种子/随机变体预览/按种子变体按钮，变体载入蓝图编辑器预览、确认后经既有 worldGenerate 单事务提交。
- 测试：world-builder 35/35（F7-T01..T04：固定种子复现、reseed 路径、提交修订恰 +1 且单次 Undo 恢复原哈希、失败生成哈希/修订不变）；E2E `tests/e2e-f7-variant.mts` PASS（随机种子回显、预览零提交、Undo 恢复、失败零污染、面板种子显示，证据 `docs/evidence/features/f7-01-variant-preview.png`）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 6. F8 — 脚本图节点搜索（scripting + 编辑器）

### 设计与验收标准

- `packages/scripting/src/search.ts`：`searchNodes(query, {permissions?, category?, limit?})` over 真实 NODE_DEFS 注册表：
  - 匹配字段：type、title、category、description、capability、参数名、派生关键词（type 分段/标题词元）；
  - 多词元 AND；排序：type 精确 > title 前缀 > title 包含 > 关键词 > 分类；
  - 权限尊重：结果标注 permissionOk（capability ∈ 图 permissions 或无 capability）；不隐藏需权限节点但明确标记。
- 编辑器 ScriptPanel：搜索框 + 结果列表（标题/type/分类/权限徽标），点击插入节点（经既有 addNode 纯函数）；插入需权限节点时同步把 capability 加入图 permissions 并明示。
- 验收：名称/分类/关键词命中正确；结果全部来自真实注册表（无幻影节点）；权限标记正确；插入后图可解析且编译无 error（纯节点）；E2E 面板搜索插入可见。

### 实施记录（2026-12-04）

- 实现：`packages/scripting/src/search.ts`（searchNodes/nodeKeywords，多词元 AND、字段加权排序、权限标记）；ScriptPanel 搜索框+结果列表（插入/权限徽标），插入需权限节点同步加入图 permissions 并明示。
- 测试：scripting 49/49（F8-T01..T06：注册表覆盖、无幻影、分类/关键词命中、权限标记、插入+接线后编译零 error）。E2E `tests/e2e-f8-node-search.mts` PASS（sfx 命中 audio.playSfx、需权限徽标、插入后节点数 1→2、无匹配零幻影；证据 `docs/evidence/features/f8-01-node-search.png`）。
- 失败记录：F8-T06 初版未接线插入被编译器正确报 MISSING_INPUT（预期语义），测试改为接线后断言；M14-T36 在并行负载下偶发 executor timeout（与 F8 无关，重跑通过）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 7. F1 — Hierarchy 搜索/过滤（编辑器）

### 设计与验收标准

- 纯函数 `apps/editor/src/hierarchyFilter.ts`：按实体名、组件类型、标签、图层、ID 匹配（大小写不敏感子串，多词元 AND）；命中后代的祖先以 context 行保留（弱化显示），保持树形可读。
- 视图专用：过滤状态为面板本地 state，不调用 store.submit、不发 M0 命令；E2E 断言过滤前后场景 stateHash 与 revision 不变。
- 状态一致性：选中（selectedIds）、隐藏（visible=false 半透明）、锁定（🔒）渲染逻辑在过滤下不变；被过滤掉的选中实体不丢失选中态（store 不动）。
- 验收：单元测试覆盖名称/组件/标签/祖先保留/空查询；E2E 过滤零命令断言 + 截图。

### 实施记录（2026-12-04）

- 实现：`apps/editor/src/hierarchyFilter.ts`（名称/组件/标签/图层/ID 多词元匹配、祖先 context 行保留）；HierarchyPanel 过滤框+命中计数+清除，context 行弱化，选中/隐藏/锁定渲染不变。
- 测试：单元 `tests/unit-hierarchy-filter.mts` 13/13；E2E `tests/e2e-f1-hierarchy-filter.mts` PASS（真实鼠标选中后过滤：非命中行隐藏、命中计数、过滤前后 stateHash/revision 不变=零 M0 命令、清除后选中保留；证据 `docs/evidence/features/f1-01-hierarchy-filter.png`）。
- 失败记录：E2E 初版程序化 .click() 未触发选中（改 CDP 真实鼠标事件）；断言初版作用域过宽（Inspector 同含实体名，改限定 hierarchy-list）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 8. F2 — Undo 历史时间线（engine-core + Core Host + 编辑器）

### 设计与验收标准

- 数据源为持久化命令记录（WAL 的 Commit/Transaction/Decision/Permission 记录），非内存臆造：executor 维护只读时间线索引——恢复时由 restoreFromRecords 重放构建（replayed=true），运行时在每次成功 append 后追加（replayed=false）。
- 记录新增可选 `ts` 墙钟戳（向后兼容：旧帧无 ts → 时间未知，如实显示）；新记录在 append 前打戳。
- `historyTimeline(limit)` 返回条目：seq、kind、commandId/transactionId、actor、type、revision、status（committed/rejected/undone，undo/redo 链推导）、code/message（拒绝）、ts、replayed、undoOf/redoOf、resultingStateHash。拒绝记录永不显示为已应用。
- 只读性：查看不改变 revision/stateHash/Undo 栈/WAL（测试断言：查看前后哈希、修订、undo 深度与时间线长度不变，且查看后 Undo 仍正常工作）。
- Core Host IPC `historyTimeline` + 后端 GET 路由 + 编辑器时间线面板（状态徽标、恢复重放标记、拒绝原因）。
- 验收：脚本化序列（提交×2、拒绝×1、undo×1、redo×1、事务×1）后时间线状态正确；重启恢复后条目 replayed=true 且状态保持；E2E 面板可见。

### 实施记录（2026-12-04）

- 实现：executor 只读时间线索引（恢复重放构建 + append 后追加）、`historyTimeline(limit)`（undo/redo 链推导 effective status）；时间戳存于 WAL 帧信封 `WalFrame.ts`（不入 recordHash——初版把 ts 放进记录导致 EP-T10 跨执行器记录哈希确定性破坏，改信封后恢复；旧帧 ts=null 如实显示）；SceneStore/MemoryPersistence 透传 recordTimestamps。Core Host `historyTimeline` IPC、后端 GET /history、编辑器「历史」面板。
- 测试：engine-core 183/183（F2-T01..T04：状态推导、事务/权限条目、零变异断言、恢复重放 replayed 标记与状态保持）。E2E `tests/e2e-f2-history.mts` PASS（CONFLICT 拒绝条目、undone 标记、查看零变异、面板徽标；证据 `docs/evidence/features/f2-01-history-timeline.png`）。
- 边界：时间线覆盖当前 WAL 保留窗口内记录（checkpoint 之前的记录由 checkpoint 幂等状态承接，不逐条展示）；旧帧无时间戳显示「时间未知」。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 9. F3 — 快捷键速查表（编辑器）

### 设计与验收标准

- 单一事实源：`apps/editor/src/shortcutsCatalog.ts` 汇集全部快捷键定义——全局命令（editor-ui 注册表 listCommands 实时枚举，列出即已注册）、视口键（VIEWPORT_KEY_ACTIONS，Viewport 分发直接消费同一映射）、预览游戏键（PREVIEW_BINDINGS，PreviewPanel 消费同一常量）、命令面板导航键、选择修饰键。散落硬编码改为引用目录常量，行为不变。
- 速查面板按当前模式展示可用动作（开发者模式含视口/编辑命令；玩家模式只显示预览相关）。
- 验收：单元测试枚举目录——全局条目均可在注册表中找到且组合键匹配可分发（findCommandForCombo 模拟）、视口/预览条目与分发常量同源；E2E 按 E 切换旋转、Ctrl+Z 撤销真实生效，速查表可见。

### 实施记录（2026-12-04）

- 实现：`apps/editor/src/shortcutsCatalog.ts` 单一事实源（VIEWPORT_KEY_ACTIONS/PREVIEW_BINDINGS/PALETTE/SELECTION + 全局注册表实时枚举）；Viewport 与 PreviewPanel 改为消费目录常量（行为不变）；editor-ui 导出 normalizeShortcut/findCommandForCombo；「快捷键」速查面板按模式展示。
- 测试：单元 `tests/unit-shortcuts.mts` 13/13（全局条目全部可解析+组合分发模拟、视口/预览目录与分发常量同源、模式过滤、无重复 id）。E2E `tests/e2e-f3-shortcuts.mts` PASS（速查表三类条目、真实按键 E/W 切换 Gizmo 模式、Ctrl+Z 真实撤销实体创建；证据 `docs/evidence/features/f3-01-shortcut-cheatsheet.png`）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 10. F9 — Player 截图导出（apps/player）

### 设计与验收标准

- 捕获：复用 ThreeBackend.screenshot()（preserveDrawingBuffer 已开 + render-then-capture，尺寸/颜色与当前帧一致）；PNG 字节校验（签名 + IHDR 尺寸解析）后经 Blob + 临时 `<a download>` 受控下载（无任意文件系统访问）。
- 文件名：`aether-<scene>-YYYYMMDD-HHmmss.png`，同秒冲突自动追加 `-2/-3…`（会话内已用名集合）。
- 失败反馈：捕获为空/校验失败/下载异常 → HUD toast 明示失败原因；成功 toast 显示文件名与尺寸。
- 入口：暂停菜单「保存截图」按钮 + F2 快捷键；帮助文案同步。
- 验收：纯函数单测（文件名冲突、PNG 校验、IHDR 解析、dataURL 解码）；E2E 真实下载落盘校验 PNG 签名与尺寸，失败路径 toast 可见。

### 实施记录（2026-12-04）

- 实现：`apps/player/src/screenshot.ts`（PNG 校验/IHDR 解析/时间戳文件名冲突后缀/受控 Blob 下载）；暂停菜单「保存截图（F2）」+ F2 快捷键；成功/失败 toast。
- 测试：单元 `tests/unit-screenshot.mts` 14/14；E2E `tests/e2e-f9-screenshot.mts` PASS（真实下载落盘 362KB、PNG 签名与 IHDR 尺寸与画布一致 1280×520、二次捕获文件名不冲突、失败 toast 可见；证据 `docs/evidence/features/f9-01-player-screenshot.png`，SwiftShader 渲染帧目检正常）。
- 状态：IMPLEMENTED + TESTED + VERIFIED。

---

## 11. 批次汇总（2026-12-04）

| # | 项目 | 提交 | 测试 | E2E | 状态 |
|---|---|---|---|---|---|
| 0 | M26-ACTION-01 污染控制 | b228a03 | perf-lab 36/36 | e2e-m26-perf PASS | IMPLEMENTED+TESTED+VERIFIED |
| 1 | F10 aether doctor | dba6ba8 | cli 8/8 | 真实仓库运行 exit 0 | IMPLEMENTED+TESTED+VERIFIED |
| 2 | F4 资产引用报告 | 94a4f37 | asset-library（F4-T01..T05） | e2e-f4 PASS + m16 回归 PASS | IMPLEMENTED+TESTED+VERIFIED |
| 3 | F5 重复资产查找 | 43916dd | asset-library 35/35 | e2e-f5 PASS | IMPLEMENTED+TESTED+VERIFIED |
| 4 | F6 预设画廊 | 46d4dfe | world-builder 31/31 | e2e-f6 PASS | IMPLEMENTED+TESTED+VERIFIED |
| 5 | F7 种子变体 | 3b90267 | world-builder 35/35 | e2e-f7 PASS | IMPLEMENTED+TESTED+VERIFIED |
| 6 | F8 节点搜索 | 450e21f | scripting 49/49 | e2e-f8 PASS | IMPLEMENTED+TESTED+VERIFIED |
| 7 | F1 层级过滤 | dd66dd0 | unit 13/13 | e2e-f1 PASS（零 M0 断言） | IMPLEMENTED+TESTED+VERIFIED |
| 8 | F2 历史时间线 | ce3dbd5 | engine-core 183/183 | e2e-f2 PASS（零变异断言） | IMPLEMENTED+TESTED+VERIFIED |
| 9 | F3 快捷键速查 | b121bf2 | unit 13/13 | e2e-f3 PASS（真实按键） | IMPLEMENTED+TESTED+VERIFIED |
| 10 | F9 Player 截图 | d089ff8 | unit 14/14 | e2e-f9 PASS（真实落盘 PNG） | IMPLEMENTED+TESTED+VERIFIED |

批次回归：全量 `pnpm test`（AETHER_CHROME 已设）各包通过（engine-core 183、scripting 49、asset-library 35、world-builder 35、perf-lab 36、cli 8 等）；core-host LOCK-T03 在并行全量下一次 kill-race 抖动（holder 先退出，kill ESRCH），单独重跑 30/30 PASS，判定负载抖动非回归（批次未改锁代码）；typecheck 触及包全绿；backend pytest 5 passed；回归 E2E m5/m16/editor-m14 PASS。

未验证边界（不变）：GPU 性能 NOT VERIFIED（SwiftShader）；API Provider/LLM 路径 PARTIALLY VERIFIED 待所有者凭据；TD-010 Windows 锁、TD-019 flock-cli NOT VERIFIED。批次内边界：F2 时间线覆盖 WAL 保留窗口、旧帧时间未知；F4 Core Host 层覆盖当前场景；F5 近似重复仅名称/字节信号。

M32 入口准备：docs/M32_ENTRY_PREP.md（仅准备，未实施）。本批次未自批任何检查点，未启动 M32/M8/M17，未发送桥接消息。**批次已就绪，待主 Agent 送桥接 #20 复核。**
