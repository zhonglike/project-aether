# M8 构建与导出报告（含 M8-FX ForgeAX 导出适配器）

状态：**IMPLEMENTED / TESTING 完成，待桥接 #22 裁决**（不得自批）。
授权：审查 #21 正式批准 M8 启动；M8-FX 路线 C 与五道门来自审查 #16。
证据目录：`docs/evidence/m8/`（e2e-summary.json、panel-summary.json、两张截图）。

## 1. 核心构建管线（@aether/build-export）

新包 `packages/build-export`（engine-core 之外独立包；ForgeAX 细节不进 engine-core）：

- **依赖闭包**（closure.ts）：从场景组件字段（assetId/modelAssetId/textureAssetId/materialAssetId/audioAssetId/meshAssetId）、脚本图引用（graphId/scriptGraphId）、场景切换引用（targetSceneId 等）收集资产/图/场景闭包；缺失资产/图/场景为显式预检错误（M8-T04）。
- **管线阶段**：Preflight（闭包）→ Quality Gate（M36 `gateGlbBytes` 逐 GLB）→ License Gate（M16 `checkExport`，商用拦截 NC/隔离/冲突资产并逐项给因，M8-T03）→ Staging（玩家包去掉 scenes/ 后注入场景/图/资产、LICENSES.txt、Windows 便携版启动脚本与未验证声明）→ Manifest → Verify（清单 + 逐文件哈希复核）→ 原子发布（rename；目标非空拒绝）。
- **构建缓存**（cache.ts）：内容寻址；未变输入命中、资产变更只重建受影响输出（M8-T02）。
- **状态分离**（states.ts）：BUILD_GENERATED / PACKAGE_VERIFIED / RELEASED 分开记录；RELEASED 必须带 `releasedBy` 人工记录，否则抛错——永不自动发布。
- **玩家外壳兼容**：玩家包硬编码启动场景 `scene1`，主场景 id 非 scene1 时构建别名一份 `scenes/scene1.json`（E2E 截图实证导出游戏可玩：任务 HUD「Gather the east crystals 0/3」、60fps SwiftShader；HUD 场景名沿用外壳标签，属已知小瑕疵，见 §8）。

## 2. 可复现与可追溯

构建清单 `build-manifest.json` 记录：源提交 SHA、引擎版本、工具链/SDK 版本、场景+资产清单哈希、许可报告哈希、质量报告哈希、构建参数与目标平台、逐输出文件哈希。`reproducibilityHash` 覆盖载荷文件（清单自身条目在哈希后追加）；同输入+同工具链 → 同哈希，M8-T02 断言；已记录的不确定性来源：①构建时间戳与 buildId（明确排除在可复现哈希外）②玩家包文件 mtime 不入哈希③SDK 构建产物（ForgeAX 侧）不在 Aether 可复现承诺内，仅记录其输出哈希。

E2E 实测：demo 世界 Web 构建 buildId `build-2cbaa8cfe45d`，reproducibilityHash `ea5f2150f7f6a0c1a11b92a6ab09b9211ea09102f2e4b0aee69e51d812cde491`，12 文件，清单验证通过。

## 3. 故障注入（零污染）

M8-T05 覆盖 6 种注入 + 占用目录：staging 崩溃、verify 崩溃、publish 崩溃、模拟磁盘满、写失败、缺失资产——每种情形下上一版好构建逐字节不变（前后哈希断言）。许可失败（T03）、质量失败、SDK 失败（E2E：无发布目录、首个转换产物未动）同样零污染。发布为 staging→rename 原子切换，失败不触碰已发布目录。

## 4. 输出目录治理

- 默认根：Windows 语义 `<SystemDrive>:\aether_game_build\gameN`；Linux `~/aether_game_build/gameN`（文档映射；Core Host 实际分配在数据目录同级 `aether-builds/gameN`，永不落在源工程内）。
- 编号单调：`.registry.json` 高水位标记，删掉的号永不复用（M8-T10）；原子 mkdir 认领 + mkdir 认领锁（owner.json 记录持有者）；非空目录拒绝覆盖；自定义路径规范化 + DOS 保留名检查 + 符号链接祖先拒绝 + 源工程内拒绝（M8-T12）；statfs 剩余空间检查（默认 ≥64MiB）；注册表损坏 → fail-closed。

## 5. TD-010（Windows LockFileEx）— 代码与夹具交付，仍 NOT VERIFIED

- `src/winlock.ts` + 仓库 `tools/winlock/`：PowerShell P/Invoke 持有器（LockFileEx 独占+立即失败，stdin EOF 释放，失败退出码 3）+ Node 验证夹具（W1 互斥、W2 崩溃释放、W3 双进程分配不重号、W4 接管、W5 fencing epoch 一致性）+ `winlock-results.json` 结果格式 + README 明示未验证。
- **Fail-closed**：win32 且机制状态 unverified 时并发分配直接抛 `LOCK_UNVERIFIED_FAIL_CLOSED`，绝不回退无锁写（M8-T11 注入机制状态断言）。Linux 走已验证的 mkdir 认领锁路径。
- 边界：本 VM 无 Windows 机器，TD-010 保持 **NOT VERIFIED**；关闭需所有者 PC 运行夹具并回传结果文件。

## 6. M8-FX ForgeAX 导出适配器（路线 C）

- **CSR**（csr.ts）：稳定实体 ID、组件类型/版本、关键属性、层级/变换（浮点 1e-6 归一化）、资产引用+内容哈希、地形哈希、图节点计数/类型。G1 为归一化结构比较（缺失/多余/变更实体逐字段路径），非原始 JSON 哈希（M8-T20 篡改检测）。
- **图转 TS**（graph-ts.ts）：ExecutionPlan 编译为 TypeScript（纯节点求值 + exec 流）；不可证节点走显式标注的受限兼容解释器（产物含 `RESTRICTED COMPATIBILITY INTERPRETER` 标记，宿主效应记录为事件）；覆盖率按数量与重要性双计（completeQuest/switchScene=10、giveItem=8、sfx/log=1，M8-T21 断言重要性覆盖 > 计数覆盖且降级项被列明）。
- **转换事务**：Preflight → Quality → License → SDK `project new`（真实 SDK 0.5.1）→ 映射（aether-host 接口+记录型实现、aether-compat、aether-lifecycle 桩 `ZAO_HUA_HOST_COMPATIBLE = false`、aether-scene CSR+场景、逐图 TS、assets/aether/*、LICENSES.txt）→ G1/G2 回读比对 → G3 真实 SDK check/build/package（web-zip）→ 转换报告 → rename 发布。源工程永不修改；失败零污染。
- **G4 行为等价**（behavior.ts）：同一图在 Aether ScriptExecutor 与转换后 TS（tsx 子进程真实执行）上跑同一事件序列；关键事件（giveItem/completeQuest/setFlag/switchScene/setComponentField/setTransform/setPersistentField/setVisible/showMessage/setObjective/npcTalk）顺序精确、数值容差 1e-6，sfx/log 等装饰效应排除并在报告中声明。单元 T22（showMessage 路径）与 E2E（杠杆开门 + 任务完成发奖）双覆盖。
- **G5**：独立 ForgeAX 包本地验证通过；造化宿主兼容**未宣称**——仅交付生命周期桥桩集成点与报告标记，宿主真机验证归所有者 PC（WorkBuddy 插件）。

### Demo 世界实测（E2E，docs/evidence/m8/e2e-summary.json）

| 门 | 结果 |
|---|---|
| G1 结构等价 | pass（138/138 实体，CSR 归一化等价） |
| G2 资产等价 | pass（6/6 资产内容哈希相等） |
| G3 SDK | check=pass（attempt 1）build=pass package=pass（web-zip） |
| G4 行为等价 | pass（关键事件顺序一致；见 e2e-summary behavior） |
| G5 平台/宿主 | 独立包已验证；造化宿主未验证（桥桩） |

图覆盖：wb-b55d0a5d-gameplay 计数 83.3%、重要性 90.6%；降级 1 节点（math.vec3，经兼容解释器，报告列明）；未映射组件 0。重复转换：源 CSR 与转换后 CSR 哈希稳定。SDK 版本 0.5.1，转换器 `aether-forgeax-converter/0.1.0`。

### 环境教训（已修，记录在案）

SDK check 曾因 TMPDIR 目录不存在报 pack module-load ENOENT（E2E 先建 tmp 后 rm 工作目录的顺序错误）；转换器现自建 TMPDIR 并解析持久化 pnpm 路径（VM 重启丢 /usr/bin 全局 pnpm 的已知问题）。SDK check 保留最多 3 次尝试并记录尝试次数（负载下 module-load 超时为已知瞬态）。

## 7. 编辑器集成

- Core Host IPC：`exportBuild` / `exportStates` / `exportConvertForgeax`（写操作 scene.admin 门控 + 单写者锁断言，审计留痕）。
- 后端路由：`POST /api/scenes/{id}/export/build`、`GET .../export/states`、`POST .../export/forgeax`。
- 编辑器「构建导出」面板：目标选择（Web / Windows 便携版未验证标注）、商用开关、构建与转换按钮、BUILD_GENERATED / PACKAGE_VERIFIED 徽章（RELEASED 标注需人工发布）、清单哈希与五道门报告查看。面板 E2E PASS（API 构建 build-598aac317ab4，状态分离断言，截图 m8-02，SwiftShader）。

## 8. 已知限制与未验证边界

- Windows 便携版：仅打包准备（启动脚本+声明），**未在真 Windows 验证**；TD-010 NOT VERIFIED，Windows 并发导出 fail-closed。
- 造化宿主兼容未验证（桥桩 only）；上传≠发布，宿主发布归所有者 PC。
- 导出游戏 HUD 场景名沿用玩家外壳 scene1 标签（如「对岸」），与导出场景名不一致——外壳标签问题，记 KNOWN_ISSUES。
- G4 覆盖关键事件顺序与状态变化；物理浮点轨迹等价不在当前门内（容差声明仅覆盖关键事件数值字段）。
- GPU 性能 NOT VERIFIED（SwiftShader）；API Provider/神经 3D/LLM 规划 PARTIALLY VERIFIED（所有者凭据待定）——边界不变。
- M32-ACTION-01（安静环境矩阵 VALID 计时重跑）仍 OPEN，本任务未运行（需安静环境，主 Agent 排期）。

## 9. 测试与回归

- build-export 单元：13/13（T01–T06、T10–T13、T20–T22）。
- E2E：tests/e2e-m8-export.mts PASS（16 项断言）；tests/e2e-m8-panel.mts PASS。
- 全仓回归：680 passed / 3 skipped（asset-library 网络门控跳过），exit 0；typecheck 全包 exit 0；后端 pytest 8 passed。首轮回归 1 失败为环境缺 google-chrome（ENOENT），补齐 Chrome 路径后全绿——失败记录保留于 TEST_RESULTS。

## 10. 提交

- `0d8f2a6` M8 unit 1：build-export 核心（13/13）
- `5f5e787` M8 unit 2：IPC + 后端 + 面板
- `8872e9c` M8 unit 3：E2E 全绿 + winlock 套件入仓 + 环境修复
- （本报告与状态同步为 unit 4）

下一步：桥接 #22 送 GPT 裁决（P 检查点）。M17 未启动。
