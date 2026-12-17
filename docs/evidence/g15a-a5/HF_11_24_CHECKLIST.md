# A5 HF-11…24 全量复核清单

口径：HF 定义见 docs/g15a/HF11_24_TEST_MAP.md 与桥接 #42/#47；A4 清单
docs/evidence/g15a-a4/HF_11_24_CHECKLIST.md 为前序。A5 为三切片全流程/
金标/M18-M28 恢复/HF 复核/性能平台/回退验证/能力登记+发版建议阶段。
TS Core Host 仍唯一权威写入者，Rust 独立租约 NOT APPROVED（#51）；
两项许可证 PENDING OWNER APPROVAL；Windows EXPERIMENTAL（F2/F6
PARTIAL OPEN）；GPU/窗口/音频设备/Android NOT VERIFIED。

| HF | 内容 | A5 证据 | 结论 |
|---|---|---|---|
| HF-11 | 原生绕过 M0/WAL/权限/哈希链 | A5 三切片全部权威写入经 Executor::submit + SceneStore WAL 落盘（a5_integration 4/4）；TS 接管脚本同经 M0（a5-recovery-fallback 5/5 PASS） | 未触发 |
| HF-12 | TS/Rust 权威分叉无解释 | 冒险终局哈希 Rust=TS=20bc1229…（同命令流双侧）；native 产出状态 TS stateHash 逐字一致 f5c8fbe3…；VN 双结局哈希与 A4 金标逐字一致（1c397ec8…/813d638f…）；金标全集 CI 复跑（见 A5 报告） | 未触发 |
| HF-13 | 双权威写入者 | Rust 租约仍 NOT APPROVED；A5 恢复/回退全经 TS 权威路径（M0/WAL only），无第二写入者；native 未接线进 TS 导出/播放器（源码扫描 0 命中） | 未触发 |
| HF-14 | 原生存档静默丢失 | 三切片 save→restore 哈希连续（恢复点+终局双断言）；M18 rollback 恢复 native 哈希且新编辑 preserved 逐字保留；M28 backup→edit→restore 回到 cut 哈希 | 未触发 |
| HF-15 | 物理恢复无应用层校验 | A3 快照封套 validate-then-swap 维持；A5 物理固定步确定性复测（冒险落地面、Harbor 两跑逐字一致） | 未触发 |
| HF-16 | 软件渲染冒充 GPU 证据 | A5 性能只测 CPU 分量，GPU 帧明示 NOT VERIFIED/不可评估（perf-raw.json environment 段）；SwiftShader 不作 GPU 证据 | 未触发 |
| HF-17 | 无平台验证宣称 SUPPORTED | 平台矩阵未升级：Windows EXPERIMENTAL、Android/GPU/窗口/音频设备 NOT VERIFIED（CAPABILITY_STATUS.md） | 未触发 |
| HF-18 | 商用导出绕 M16 | A5 未新增导出路径；native 未接线导出，TS 导出仍唯一路径，M16 治理不变 | 未触发（本阶段无导出面） |
| HF-19 | 脚本越权访问 | A4 WASM 隔离证据维持，CI 全量复跑；A5 未新增脚本面 | 未触发 |
| HF-20 | IPC 未认证/越权/可重放/吊销后执行 | A2 IPC 证据维持（NAT-L1-20…31），CI 复跑；A5 未新增 IPC 面 | 未触发 |
| HF-21 | IPC/脚本失败静默吞 | 原生失败具名（RENDER_NO_ADAPTER 等）且不污染权威（a5_integration failure isolation）；回退脚本 native spawn 失败显式记录 | 未触发 |
| HF-22 | 卸载后悬空引用/状态污染 | LOAD GAP 拒绝零污染维持（CI 金标）；A5 restore 后账本重建、idempotency 连续（终局哈希等价证明） | 未触发 |
| HF-23 | 无预登记阈值宣称性能档 | Q-07 预登记目标保留原文；A5 只报 CPU 分量实测+原始样本，GPU 档位不宣称通过（见 PERF_Q07.md） | 未触发 |
| HF-24 | 格式升级静默损坏旧数据 | VN 存档/场景版本拒绝双侧一致维持（CI 金标）；M18 新线拒绝守卫维持（versioning 测试）；A5 未升 formatVersion | 未触发 |

## A5 专项硬失败检查

- 回退安全（Q-08）：native 禁用/失败时 TS 路径全可用且哈希连续
  （recovery-fallback.json fallbackTsPathIntact PASS）；无安全回退的
  不稳定原生不发布——native 当前未接线、EXPERIMENTAL、永不默认。
- 权威不一致/存档损坏/权限绕过：A5 全流程未检出；M28 恢复权限墓碑
  语义由 versioning 既有测试覆盖（A5 脚本未重复墓碑断言，如实登记）。
- 性能未达标处置（Q-08）：GPU 性能未评估（非未达标证明），发版建议
  为 native EXPERIMENTAL 登记、不进默认路径，TS 路径保持全可用。
