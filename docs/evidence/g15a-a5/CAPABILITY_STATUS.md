# A5 能力状态清单（能力登记更新）

状态词表：VERIFIED 须有可复现证据。本清单为 A5 阶段登记，承接
docs/evidence/g15a-a4/CAPABILITY_STATUS.md。Rust 独立权威租约仍
NOT APPROVED（#51）；TS Core Host 唯一权威写入者。native 后端
EXPERIMENTAL、永不默认、未接线进 TS 导出/播放器路径。两项许可证
（LLVM-exception 白名单、self_cell OR-选举）PENDING OWNER APPROVAL，
未批准、对外许可声明不改。

## A5 新增已验证（软件路径，Linux）

- 三切片全流程：3D 冒险 / Harbor Loop / VN《潮汐信》load→play→
  save(WAL 落盘/VN 存档)→restore→continue→settle/end，终局哈希与
  不间断跑逐字一致（a5_integration 4/4）—— VERIFIED（headless 口径）
- native 产出状态 TS 接管：跨运行时哈希连续 + TS 继续结算哈希与
  Rust 终局逐字一致（20bc1229…）—— VERIFIED
- M18 版本恢复 / M28 备份恢复涉及 native 产出状态（经 TS 权威路径
  M0/WAL，无第二写入者）—— VERIFIED（recovery-fallback.json）
- 回退验证：native 禁用/失败时 TS 路径全可用、哈希连续；native
  未接线导出/播放器（源码扫描 0 命中）—— VERIFIED
- TD-049(4) release 构型双 clean-build 字节可复现（§5 可复现配置，
  自有 crate 集）—— 见 td049-4-release-repro.log
- TD-049(6) vendor tarball 通道实测（打包→干净目录解包→离线构建）
  —— 见 td049-6-vendor-tarball.log；未对外发布任何产物
- Q-07 CPU 分量性能实测（加载/镜像构建/物理步/VN 帧/shaping，
  原始样本 perf-raw.json）—— CPU 口径 VERIFIED，GPU 帧 NOT VERIFIED

## NOT VERIFIED（不变 + A5 明示）

- 真实 GPU 渲染（L3）与 1080p 帧性能（L4/Q-07 GPU 目标）：无 GPU
  主机，目标不可评估；SwiftShader/软件路径永不作 GPU 证据
- 真实窗口/surface 呈现、真实输入设备、真实音频设备：NOT VERIFIED
- Windows 整体 EXPERIMENTAL：F2（第二机远程拒绝）/F6（休眠恢复）
  PARTIAL OPEN；authority flock 等价未独立验证；TD-010 仅限定
  Win32 WAL helper transport/rebind/fencing path CLOSED
- Android 构建与最低启动：NOT VERIFIED（未构建）
- VN 原生表现层、glTF/PNG/WebP 解码、法线贴图/graph/地形 splat、
  MiSans 接入、WASM stdio 字节级写入：NOT VERIFIED（同 A4）
- 命令层深校验：NOT PORTED / OPEN（加载层 TD-050(3) 已 CLOSED）
- TD-050(2) 熵 fail-closed：IMPLEMENTED+TESTED，待 #52 关闭裁决

## 能力清单（manifest）登记说明

docs/ai-authoring/capability-manifest.json 由真实注册表生成；A5 未
新增/变更命令、节点、路由（native 未接线产品路径），故 manifest
无需重生；--check 与 verify-agent-guide 复跑结果见 A5 报告。
native 能力以本清单 + 平台矩阵登记，不进 AI 创作指南 API 面。

## 发版建议（Q-08 口径，待 #52 裁决）

功能正确、数据安全、无 HF 硬失败；GPU 性能未评估（非已证明未达标）。
建议：2.3.0 以 TS 路径为唯一默认/导出路径发版；native 登记为
可选 EXPERIMENTAL 后端（未接线、永不默认、永不替代已验证 TS
Runtime）；任一权威不一致/存档损坏/权限绕过/HF 硬失败出现即禁止
纳入正式发版。许可证两项与 Rust 租约不随发版自动批准。
