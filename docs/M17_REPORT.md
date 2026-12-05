# M17 Multi-Platform — 多平台报告（P5 检查点送审稿）

- 日期：2026-12-05
- 治理：审查 #22（docs/reviews/M8_REVIEW_BRIDGE_022.md）批准 M17 启动；Windows 真机整改为首要任务（已完成代码侧，见 docs/WINDOWS_REMEDIATION_REPORT.md）；平台状态 SUPPORTED / EXPERIMENTAL / UNSUPPORTED，编译成功 ≠ SUPPORTED；每平台十领域验收（安装启动/IPC/文件系统/持久化/生命周期/编辑器/运行时/资产/构建/安全）。
- 状态口径：本报告为送审稿，**不宣称 Phase 5 完成**；M17 完成后停 P 检查点等桥接裁决。
- 本轮范围：Windows 整改（前置已完成）+ M26-ACTION-02 断言硬化 + Web/Linux 平台证据。Windows 真机证据待所有者 PC。

## 1. 平台状态总览

| 平台 | 状态 | 依据 |
|---|---|---|
| Linux (Ubuntu 24.04 x86_64) | **SUPPORTED**（十领域全证据；GPU 性能 NOT VERIFIED，SwiftShader 软件渲染） | docs/evidence/m17-linux/ |
| Web (browser) | **EXPERIMENTAL**（真实浏览器全功能证据 26/26；无头 Chromium+SwiftShader 非真实 GPU 硬件、单浏览器引擎，未达 SUPPORTED 真机口径） | docs/evidence/m17-web/ |
| Windows 10/11 x64 | EXPERIMENTAL | 整改代码完成（Linux 侧回归绿）；真机验收清单待所有者 PC（WINDOWS_REMEDIATION_REPORT §10）；TD-010 NOT VERIFIED |
| macOS | UNSUPPORTED | 未验证；POSIX 路径为主，锁/IPC 需单独验证 |
| Android / iOS | UNSUPPORTED | 未实现（导出目标预留） |

## 2. M26-ACTION-02 — 性能断言硬化

- 分类：T11-A1..A4 功能不变量（污染下强制），T11-A5 性能预算（仅 VALID 裁决）。A5 非正确性断言的核查结论与理由见 docs/evidence/m26/action02-hardening.md §1。
- 硬化：固定热身 2 + 交错测量 9/路径、P50 对 P50 裁决、ACTION-01 分类门、污染运行记录保留且不入基线、INVALID 即测试失败。目标未降低、容差未放宽、无重试无剔除。
- 证据：安静运行 VALID/pass（patch P50 42.84ms < legacy P50 90.11ms，n=9/路径，ext 0.096/avail 1.000）；双 burner 运行 CONTAMINATED/recorded-contaminated（P50 103.79 vs 169.27，不裁决、不入基线，不变量全绿）；另有并行负载下高负载复现记录。原始记录 docs/evidence/m26/t11-runs.jsonl，汇总 docs/evidence/m26/action02-hardening.md。
- 状态：EVIDENCE SUBMITTED，关闭待桥接确认。

## 3. Web 平台证据（十领域）

生产构建（editor `--base=./` + player）静态服务 + 真实无头 Chrome CDP 会话，26/26 检查通过（docs/evidence/m17-web/summary.json，6 张截图）：

| 领域 | 结果 | 证据要点 |
|---|---|---|
| 安装/启动 | PASS | 后端服务正常；生产编辑器 dist 由纯静态服务器加载 |
| IPC | N/A（已记录） | Web 无 IPC 通道；编辑器↔后端为 HTTP/JSON；导出游戏证明无后端依赖 |
| 文件系统 | PASS | 浏览器沙箱；暂停菜单存档写 localStorage 槽（页内验证） |
| 持久化 | PASS | 场景关/重开哈希一致（7cf4ffe99ea0…）；编辑器刷新恢复场景 |
| 生命周期 | PASS | 后端被杀后导出游戏仍可从新静态服务器加载游玩 |
| 编辑器 | PASS | API 建项目/场景（已记录）；entity.create→Undo→Redo 经 API 与编辑器 UI 按钮双路哈希核对 |
| 运行时 | PASS | 预览 Worker 游玩（杠杆/门/任务）；导出游戏真实 CDP 键盘输入改变帧、脚本输入驱动任务 0/1→1/1 |
| 资产 | PASS（范围已注） | 产物自包含（7 文件）；证据场景为图元网格，外部资产打包依 M8 证据 |
| 构建 | PASS | API 导出 → PACKAGE_VERIFIED，清单已记录 |
| 安全 | PASS | 产物扫描零命中（令牌/后端 URL/`/api/` 模式），相对路径；7 个网络请求全同源 |

边界：全部渲染为 SOFTWARE-RENDERING（SwiftShader），GPU 性能 NOT VERIFIED；多浏览器（Firefox/Safari）未验。

## 4. Linux 平台证据（十领域）

Ubuntu 24.04.5 / Node v24.22.1 / pnpm 12.25.1，环境指纹见 docs/evidence/m17-linux/summary.json；全部套件 exit 0：

| 领域 | 结果 | 证据要点 |
|---|---|---|
| 安装/启动 | PASS | 钉版后端服务；生产构建；typecheck exit 0 |
| IPC | PASS | Unix socket 传输测试 + 后端 IPC pytest（仅回环、旧令牌拒绝） |
| 文件系统 | PASS | LOCK-T06（tmpfs/不可写）、LOCK-T09（写失败拒绝提交） |
| 持久化 | PASS | WAL 30/30；fsync 耐久；IT-01 SIGKILL→WAL 恢复哈希一致、epoch 1→2；LOCK-T01..T20（core-host 41/41） |
| 生命周期 | PASS | 后端重启单权威 pytest（17 passed）；预览崩溃矩阵 24/24（真实 Worker 退出） |
| 编辑器 | PASS | 生产编辑器在真实浏览器对 Linux 后端运行（Web 证据） |
| 运行时 | PASS | 预览 + 导出游戏游玩；全量回归 runtime 绿 |
| 资产 | PASS | 管线/资产库绿；产物自包含 |
| 构建 | PASS | 构建 + typecheck + PACKAGE_VERIFIED |
| 安全 | PASS | 锁+fencing+撤销跨接管（LOCK-T12）；IPC 令牌认证；产物扫描干净 |

保留的失败记录：后端 pytest 首跑 cwd 错误（仓库根收集 ModuleNotFoundError），日志保留、修正后全绿——运行器问题非产品缺陷。

## 5. Windows（EXPERIMENTAL，未升格）

代码侧整改完成：FastAPI 钉版、fsync r+、TCP+令牌 IPC、close_scene 进程树治理、TD-010 只持锁助手、pytest 跨平台、THREE.Clock 替换（详见 WINDOWS_REMEDIATION_REPORT）。升 SUPPORTED 的剩余门：所有者 PC 真机清单（安装/场景全链路/锁助手 W1–W6/pytest 真跑/构建导出），TD-010 关闭需 winlock-results.json 真机证据。

## 6. 裁判发现修复（FID-01..04，提交 501c7dc + 06e7a98）

- **FID-01（中）NAV 桥面盲区**：桥面格子不再无条件清除阻挡——桥上实体按桥面高度判定（封闭门阻挡、抬起的门不阻挡、低矮装饰不误报）；桥面足迹改为到线段精确距离（消除方形膨胀的幻影可走边缘）。测试 FID-01a-e（隔离穿越场景：无门可达/闭门 NAV_UNREACHABLE/开门无报/低装饰无报/窄杆绕行无报）。Ember Vale 实景复检：检测器判定与运行时物理一致（门可绕行、河可涉水均实测）；考试游戏关卡软性（门不物理封堵）记 KI-2026-12-05-EXAM-GATE，考试产物为已裁决冻结件未改动。
- **FID-02（中）objective 未持久化**：SaveData 新增可选 `objective` 字段（旧存档缺失时保留场景初始目标、无崩溃；畸形值 parseSave 拒绝）；同路径其他瞬态 HUD 状态核查：消息为瞬态事件、pendingSceneSwitch 为瞬态，均不应持久化。测试：中途存档→读档目标保留、旧格式存档加载、畸形拒绝。Ember Vale 复检通过（playthrough 60/60）。
- **FID-03（低）UNREACHABLE 警告不阻断**：QA 面板（诊断）新增脚本图编译诊断区（含 UNREACHABLE 节点定位与玩法影响说明）；指南 ch.06 要求 graph.save 前零诊断（含警告）。导出阻断决策：警告不阻断保存/构建/导出（警告语义为疑似死代码，硬阻断会误伤在制图）；QA 错误级发现是否阻断导出属发布策略，留桥接裁决（KI-2026-12-05-FID03-EXPORT）。
- **FID-04（低）judgeLicense 信任记录条款**：目录一致性校验——目录内许可证的商用条款与目录冲突→隔离（防 NC 洗白）；义务字段取记录/目录较严者；目录一致记录与自定义许可证行为不变。测试覆盖洗白隔离、一致不变、义务补严。

## 7. 回归

2026-12-05 全量回归（串行，CHROME 指向本地 Chrome）：

- `pnpm test` exit 0：**738 passed / 3 skipped**（18 包：engine-core 239、core-host 41、runtime 54、modeling 54、scripting 50、perf-lab 42、external-tools 38、asset-library 35+3 跳过（网络门控）、world-builder 35、preview 24、qa-lab 23、asset-pipeline 19、providers 17、cli 16、terrain 15、renderer 13、build-export 13、physics 10）。
- 全包 typecheck（`pnpm -r exec tsc --noEmit`）exit 0；后端 pytest **17 passed**。
- 关键 E2E：e2e-m32-qa PASS、e2e-m13-diagnostics PASS、e2e-m8-export PASS（G1–G4 全过；首跑因残留 Core Host 进程占内存导致 ForgeAX 构建 OOM 失败，清理后重跑通过——失败记录保留于 TEST_RESULTS）；Ember Vale playthrough 60/60 PASS。
- 指南校验：`verify-agent-guide` 在 ch.06 更新后重跑（见 TEST_RESULTS）。

## 8. 剩余项与 P5 就绪度

- 所有者 PC：Windows 真机清单（§5）；真实 GPU 性能证据。
- 桥接裁决点：M17 平台状态认定、M26-ACTION-02 关闭、Phase 5（P5）检查点。
- 未验证边界保持：TD-010、GPU、造化宿主、API Provider（PARTIALLY VERIFIED）、TD-007 流式、TD-019 flock-cli。

## 9. 证据索引

- docs/evidence/m26/action02-hardening.md + t11-runs.jsonl
- docs/evidence/m17-web/
- docs/evidence/m17-linux/
- docs/PLATFORM_MATRIX.md（逐领域证据链接）
- docs/WINDOWS_REMEDIATION_REPORT.md + docs/evidence/windows-fix/
- docs/evidence/m17-judge-fixes/（FID 复检脚本 + 结果）
- docs/evidence/agent-guide/JUDGE_REPORT.md（裁判报告原文）
