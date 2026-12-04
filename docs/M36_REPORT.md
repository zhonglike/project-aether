# M36 Professional 3D Generation 报告（桥接第 13 条待发稿）

> 审查 #13 批准开工，强制验收：几何拓扑/法线/UV/材质 PBR；尺寸/比例/坐标系/原点/单位一致性；退化/非流形/自交/穿插检测；LOD/碰撞/资源预算/运行时性能；GLB/glTF 导出→重导入往返一致性；与 M16 许可/M2 验证/M0 管线全集成；失败零污染/事务/幂等/崩溃恢复；测试证据按合成夹具/真实生成/真实 Provider 调用/人工检查标注；「GLB 能加载」不算通过。

## 模块边界

- 新增包 `@aether/modeling`（纯 TS，零 DOM/Three 依赖）：网格模型、几何质量套件、参数化生成器库、PBR 材质/程序化纹理、LOD/碰撞/预算、GLB 读写、骨骼/动画、程序化 3D Provider。
- 生成源诚实分层：①参数化/程序化生成器（本地真实生成、确定性——主生成源，VERIFIED 限定此范围）；②Agent 中介纹理（M4 通道样本可绑 baseColor，许可隔离继承）；③3D Provider API 槽位（tripo/meshy 声明，UNVERIFIED，无凭据 PARTIALLY VERIFIED）。
- 质量门位于 M4 管线层（`GenerationService.outputGate`）：所有 model 输出先过格式校验（M2）再过几何质量门，全输出通过后才批量入库（多输出全有全无）；不合格 → `OUTPUT_INVALID` + 结构化报告，资产库零污染。无静默修复。
- 不做：神经 text-to-3D 本体、自动绑骨/权重绘制、面部动画、重定向、GPU 性能结论（SwiftShader 标注非 GPU 证据）。

## 状态（分开标注）

| 能力 | 状态 | 证据 |
|---|---|---|
| 几何质量验证套件（拓扑/法线/UV/自交/内部面/穿插/生产规范） | VERIFIED | M36-T01..T15 合成缺陷夹具 + 干净网格零误报 |
| 参数化生成器库（7 个生成器/5 类） | VERIFIED | M36-T20..T24 真实生成全过质量门；T21 确定性哈希 |
| PBR 材质规范 + 程序化纹理 | VERIFIED | M36-T24..T26；纹理确定性 PNG |
| LOD（顶点聚类 + 误差度量 + 面数预算） | VERIFIED | M36-T30 |
| 碰撞体（盒/球/胶囊/凸包点集/简化网格）+ Rapier 可用性 | VERIFIED | M36-T31/T32（真实 Rapier 步进） |
| 资源预算（面数/纹理内存/DrawCall） | VERIFIED | M36-T33 |
| GLB 导出→重导入往返（几何/材质/纹理/骨骼/动画） | VERIFIED | M36-T40/T45 哈希相等 |
| 骨骼数据结构/权重校验/CPU 蒙皮/程序化动画 | VERIFIED（限定范围） | M36-T42..T44（含解析解夹具）；自动绑骨不在范围 |
| 管线集成（M4 任务→质量门→M16 许可→M2→M0 放置） | VERIFIED | M36-T50..T55 + E2E 全链 |
| Agent 纹理接入 + 许可污染继承 | VERIFIED | M36-T53（真实 M4 样本纹理） |
| 神经 3D Provider（Tripo/Meshy） | PARTIALLY VERIFIED | 声明槽位 + 验收脚本就绪；无凭据 CREDENTIALS_MISSING 实测（T54/E2E）；接入清单 `docs/M36_PROVIDER_ONBOARDING.md` |
| 运行时 GPU 性能 | PARTIALLY VERIFIED | SwiftShader 软件渲染截图/帧率非 GPU 证据；真机验收在所有者 PC |

## 生产规范（定版）

米制；+Y 上；右手系（glTF）；CCW 正面；原点底部中心（min.y=0，bbox 中心 x/z=0，容差 1mm）；尺寸范围 [0.001, 1000]m。质量报告结构化：问题 ID（Q-*）/严重等级/定位（solid/三角面/位置）/度量证据，报告哈希可复现。

## 测试证据（按类别标注）

### 合成夹具（synthetic fixtures）
- `packages/modeling/test/quality.test.ts` M36-T01..T15：干净盒/圆柱/屋顶零误报；开口壳、非流形鳍、退化+重复面、翻转绕序、自交扭转体、内部面、原点/单位违规、UV 缺失/atlas 重叠、部件穿插（警告）、孤儿顶点、质量门拒绝。15/15。
- M36-T44 两关节手臂弯曲解析解夹具。

### 真实生成（real generation，本地参数化）
- `test/generators.test.ts` M36-T20..T26：13 个生成案例全过质量门零错误；确定性（同参同哈希、换种子异哈希）；参数 schema 拒绝未知/越界。
- `test/lod-gltf.test.ts` M36-T30..T33、T40..T46：LOD 面数目标与误差界；碰撞代理包含性；Rapier 真实步进（球落在箱体/岩石凸包上）；GLB 往返哈希相等（house/rock/banner/door/lantern）；蒙皮变形（门铰链位移、旗帜波浪、静止姿态零漂移）。
- `test/pipeline.test.ts` M36-T50..T55：M4 服务全链（任务→门→库，商用菜单）；缺陷 GLB 拒绝零污染；多输出全有全无；Agent 真实样本纹理绑定 + 许可污染→隔离区；声明 Provider 诚实拒绝；管线级确定性。
- modeling 包合计 39/39。

### 真实 Provider 调用
- 无（无凭据）。验收脚本 `tests/m36-provider-acceptance.mts`：程序化 Provider ACCEPTANCE PASS（退出 0）；tripo 无凭据 BLOCKED 退出 2（实测）。

### 人工检查 / E2E
- `tests/e2e-m36-modeling.mts` PASS：API 生成 house/crate/tree → 质量/LOD 端点 → M0 放置 → 商用导出通过；API 产物与本地确定性生成字节一致（哈希相等）；header-only GLB 被质量门拒绝；meshy CREDENTIALS_MISSING；Rapier 球停平顶屋顶（y=3.74，屋顶 3.54）；编辑器「3D 生成」面板 UI 生成 rock + 质量报告/LOD 显示；双角度视口截图 `docs/evidence/m36/`（SwiftShader，非 GPU 证据）。
- 截图目检：房子（屋顶/烟囱/门/窗/地基）、树、木箱在视口中正确渲染；质量报告面板显示「质量门通过」与 LOD/碰撞/预算数据。

### 回归
- 全包测试 `pnpm -r run test`：engine-core 177、scripting 43、physics 10、terrain 15、asset-pipeline 19、renderer 12、asset-library 24（3 跳过，既有）、providers 17、runtime 39、preview 23、modeling 39、core-host 30，全部通过。
- 后端 pytest 5/5；`pnpm -r run typecheck` 全绿。
- E2E 回归：`e2e-m4-generation` PASS、`e2e-m16-library` PASS、`e2e-m36-modeling` PASS。

## 数据安全

- 质量门不合格资产不得入库（拒绝+报告）；多输出任务先全量过门再入库，失败零污染（T51/T52/E2E 实测库计数不变）。
- 生成确定性：同参数同输出哈希（T21/T55/E2E 字节一致）。
- 许可治理不绕过：程序化资产四层许可记 `Aether-Procedural-1.0`（生成器代码在本仓库内，权重/代码层经 `weightsTermsVerified`/`codeTermsVerified` 显式标记核验依据；外部 Provider 默认 false）；输入纹理许可污染继承（T53：Agent 样本→隔离区）。
- 凭据永不进 Git/日志/前端包；声明 Provider 无凭据诚实失败。
- 崩溃恢复：生成任务走 M4 队列既有恢复语义（重启恢复/幂等键）；质量门为纯函数无状态，无新增持久化面。

## 跨模块联动

- M4：`GenerationService` 新增 `outputGate` 钩子（两遍式：先全量校验+过门，再入库）；`aether-procedural-3d` Provider 注册；snapshot.params 承载生成器参数（版本化冻结）。
- M16：程序化资产进商用菜单（四层 verified）；Agent 纹理输入污染→隔离区；商用导出门行为一致（E2E）。
- M2：asset-pipeline 格式校验在质量门之前（结构校验 + 几何质量分层）。
- M0：生成资产经 `asset.place` 放置（E2E 实测）。
- M3：程序化建筑与 M3 世界构建并存；M3 audit 行为未改（回归覆盖）。
- 物理：碰撞代理经 Rapier `convexHull`/cuboid 验证（T32/E2E）。
- 编辑器：新增「3D 生成」面板（生成器/参数表单/质量报告/LOD/放置）；Core Host 新增 `modelingGenerators`/`modelingQuality`/`modelingLod` IPC；后端三条路由。

## 技术债

- TD-025（新增）：LOD 为顶点聚类简化（误差界为簇半径）；边折叠（QEM）质量更高但未实现，LOD 视觉质量待真机评估。
- TD-026（新增）：质量套件自交/内部面为 O(T²) 级算法（空间哈希加速自交；内部面逐面射线），超大网格（>50k 面）分析耗时未做预算测试；生成器产物面数小，未触发。
- TD-027（新增）：GLB reader 仅导入第一个 mesh（多 mesh GLB 给警告）；节点层级变换（非骨骼节点）未烘焙进几何，外部 GLB 的节点变换在质量分析中不计入。
- 既有：TD-019（flock-cli NOT VERIFIED）、TD-010（Windows LockFileEx）不变。

## 已知限制

- 参数化生成器是代码驱动的专业资产管线，不是神经 text-to-3D；提示词文本仅作溯源记录，几何由参数驱动（UI 与 Provider limits 均明示）。
- 骨骼：支持层级/权重校验、CPU 蒙皮、程序化关键帧（swing/spin/bob/wave、门开合）；自动绑骨、权重绘制、面部动画、重定向不在范围。
- UV：生成器用 atlas 单元布局（盒体展开/圆柱展开/球面展开）；球面极点 UV 拉伸为警告级（不阻断）。
- 部件穿插（kitbash 式零件相交）为警告不阻断（生产资产常态）；solid 内自交为错误阻断。
- 运行时性能：SwiftShader 帧率（截图 48–71fps 为软件渲染读数）不构成 GPU 性能证据；真机验收待所有者 PC。

## 失败记录（保留）

- 单元 1 初版：自交相邻跳过过宽（四面体夹具本身不自交，换扭转体夹具）；内部面判定排除面破坏射线奇偶性（改法线半球射线法）；圆柱绕序写反（侧面+顶盖修正）。
- 单元 2/3：桶箍开口圆柱被质量门正确拒绝（改闭合环带 lathe）；UV 重叠改为按材质计算（不同纹理可合法复用 UV 空间）；岩石哈希噪声不连续致面翻转（换连续三角噪声）；PNG 签名少一字节被 GLB 往返哈希抓出并修复。
- 单元 4/5：GLB reader 重复展开共享顶点缓冲（按 accessor 去重）；weld 孤儿顶点致零法线（压缩未引用顶点 + 新增孤儿检查项）。
- E2E：球从坡屋顶滚落为物理正确行为，断言改平顶房；`transform.set` 命令不存在（改 `component.set`）。
- 测试预算：并行负载下 T46 超时抖动，给 modeling 包设显式 60s 测试预算（断言不变，WB-T05 模式）。

## 待审查问题

1. 程序化资产许可四层 verified 的依据（代码在本仓库 + Aether-Procedural-1.0 目录条目 + 显式 verified 标记）是否可接受？是否需要更保守（例如输出层 verified、权重/代码层仍 unverified→整体隔离）？
2. 质量门阈值（atlas UV 重叠 2%、拉伸 8× 警告、部件穿插警告不阻断）是否符合生产预期？
3. M36 完成后按 Phase 4 顺序进入 M38，是否批准？
