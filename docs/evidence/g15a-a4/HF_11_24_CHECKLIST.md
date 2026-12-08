# A4 HF-11…24 全量映射与新增硬失败检查

口径：HF 定义见 docs/g15a/HF11_24_TEST_MAP.md 与桥接 #42/#47。A4 只更新与本阶段相关的证据行；未触发的硬失败逐项给出本阶段证据或登记理由。TS Core Host 仍持唯一权威租约，Rust 未取得独立租约。

| HF | 内容 | A4 证据 | 结论 |
|---|---|---|---|
| HF-11 | 原生绕过 M0/WAL/权限/哈希链 | 输入意图只经 A2 信封→Executor::submit（input replay_authority + player 集成）；WASM Host API 仅 commands 接口经 Executor::submit；渲染/音频/文本无权威写路径（API 面审查） | 未触发 |
| HF-12 | TS/Rust 权威分叉无解释 | LOAD GAP 关闭：676 项校验矩阵 + 37 例双侧逐字一致（load-gap/）；VN 剧情金标 75/70 步逐字一致（vn/）；R-04 容差对等边界维持（A3） | 未触发 |
| HF-13 | 双权威写入者 | TS Core Host 唯一租约不变；Rust 加载器 validate-then-swap 只产出校验结果，不独立接管场景；ECS 镜像写入口仍仅 sync 三条 | 未触发 |
| HF-14 | 原生存档静默丢失 | VN 存档双向（TS 写→Rust 读、Rust 写→TS 读）完整性哈希一致；损坏/版本/异故事/坏场景/坏行号双侧同码 SAVE_* 拒绝（vn/save-negative-results.txt） | 未触发 |
| HF-15 | 物理恢复无应用层校验 | A3 快照封套 validate-then-swap 维持；A4 集成三切片物理两跑逐字一致、车辆状态失配具名拒绝（A3 证据） | 未触发 |
| HF-16 | 软件渲染冒充 GPU 证据 | 四层证据分界成文（docs/g15a/RENDER_EVIDENCE_LAYERS.md）：SwiftShader 离屏帧只证明管线逻辑；L3 真实 GPU、L4 性能 NOT VERIFIED；窗口冒烟无显示报错原文保留 | 未触发 |
| HF-17 | 无平台验证宣称 SUPPORTED | GPU/Windows/Android/窗口/真实音频设备/真实输入设备全部 NOT VERIFIED（能力清单）；平台矩阵未升级 | 未触发 |
| HF-18 | 商用导出绕 M16 | A4 未新增导出路径；渲染缺失资源具名拒绝（RENDER_MESH_ASSET_UNSUPPORTED 等），不以回退材质冒充资产齐备；M16 治理不变 | 未触发（本阶段无导出面） |
| HF-19 | 脚本越权访问 | WASM 逃逸测试：fs/env/socket 导入 SCRIPT_MISSING_IMPORT、伪造 write-state 同拒、WASI filesystem/environment/network 置 true 具名 SCRIPT_WASI_NOT_GRANTABLE、越权 delete SCRIPT_CAPABILITY_DENIED（wasm/isolation-cases.json） | 未触发 |
| HF-20 | IPC 未认证/越权/可重放/吊销后执行 | A2 IPC 证据维持（NAT-L1-20…31）；A4 未新增 IPC 面；WASM Host 调用经能力门控+审计，吊销/配额终止后旧实例句柄具名 UNKNOWN_INSTANCE | 未触发 |
| HF-21 | IPC/脚本失败静默吞 | 脚本配额终止五项具名（SCRIPT_FUEL_EXHAUSTED/TIME/MEMORY/STACK/INSTANCE_QUOTA）且入审计；音频故障具名 AUDIO_NO_DEVICE/AUDIO_DEVICE_LOST；渲染设备丢失具名 RENDER_DEVICE_LOST；输入拒绝具名 ERR_INTENT_* | 未触发 |
| HF-22 | 卸载后悬空引用/状态污染 | 渲染资源经 A3 generation 句柄，卸载后具名拒绝；LOAD GAP 拒绝 28/28 活场景 canonical 逐字节不变；音频场景切换整组释放并报告计数；字形缓存有界淘汰 | 未触发 |
| HF-23 | 无预登记阈值宣称性能档 | 渲染对照容差预登记（MAD≤25/≤16 占比≥60%/角点≤8，render/PREREGISTRATION.md）；本阶段无性能档宣称，L4 NOT VERIFIED | 未触发 |
| HF-24 | 格式升级静默损坏旧数据 | VN 存档 v2 具名 SAVE_FORMAT 双侧一致；场景错误版本负向金标双侧一致（load-gap 4 例错误版本）；未知材质字段 extra 往返保留 | 未触发 |

## 新增硬失败检查（A4 专项）

- 脚本配额终止后权威哈希不变：五项配额逐项断言哈希不变 + 宿主重建 Store 恢复可用（wasm_a4 测试）。
- 音频故障不污染剧情：欠载→设备消失→重连耗尽→场景切换全流程剧情 state_hash 逐字不变（afaf3a4b…），音频快照哈希同时变化证明非空转。
- 渲染设备丢失不污染权威：三切片丢失具名拒绝、恢复后帧逐字一致、ECS authoritative_hash 前后不变。
- 输入重放确定性：36 步/14 事件两跑 intentHash 与 authorityHash 逐字一致（input/replay.json）。
- 加载拒绝零污染：37 例金标中 28 例值域拒绝后活场景 canonical 逐字节不变（1 例截断在解析层拒绝）。
- VN 双结局真实运行：好结局 75 步、普通结局 70 步，含信任门控隐藏、movie 解封、region 跳转、存档续跑（vn/ending-*.json）。
