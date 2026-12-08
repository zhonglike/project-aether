# G15-A A3 Rapier Rust 接入登记（RAPIER_RUST）

状态：A3 落地。适用 `native/crates/aether-physics` 的 Rapier 依赖与
快照封套版本策略。

## 1. 版本与来源

| 项 | 值 |
|---|---|
| crate | `rapier3d`（f32 域） |
| 版本 | **0.36.1**（2026-12-09 核实 crates.io 最新稳定版，2026-10-10 发布；rust-version ≥1.86） |
| 特性 | `serde-serialize`（快照序列化各 set + 相位状态）；其余默认特性 |
| 许可证 | Apache-2.0（crates.io 注册表核实） |
| 校验和 | `033e2edc815d61ab97bd74ed5d1cbea5ebe575218774a7cfedbd3551f0033317`（Cargo.lock） |
| 几何内核 | `parry3d` 0.31.1（Apache-2.0，传递依赖） |
| TS 对照基线 | `@dimforge/rapier3d-compat` 0.21.0（引擎 0.36.0，WASM 构建）——与 Rust 0.36.1 为补丁级版本差，分叉尖峰已量化其影响（见 `docs/evidence/g15a-a3/spike-comparison.md`） |
| 工具链 | rustc/cargo 1.100.1（rust-toolchain.toml 锁定） |

直接外部依赖（aether-physics，check-deps 外部登记表同步）：

| 依赖 | 版本 | 理由 |
|---|---|---|
| `rapier3d` | 0.36.1 | 物理引擎（f32；与 TS 侧同引擎代） |
| `serde`（derive） | 1.0.229 | 快照封套元数据序列化派生 |
| `bincode` | 1.3.3 | 封套与 RapierWorld 的二进制编码 |

## 2. 构建指纹

快照封套的 `buildFingerprint` 为下述描述串的 sha256（小写十六进制）：

```
rapier3d/0.36.1 aether-physics/0.1.0 linux/x86_64 serde-serialize f32
→ a9720c27f30d293adbd9c28f6e31455ff24709c7d6be7620c0b6f374101e4fa4
```

指纹构成：Rapier 版本 + aether-physics 版本 + 目标 OS/架构 +
特性集。任一变化都会使旧封套恢复返回
`PHYS_SNAPSHOT_VERSION_UNSUPPORTED`（同构建逐字连续性主张的边界）。

`native/Cargo.lock` sha256（A3 落地时）：
`ce17063c5af806cc7b00503af106e5393046300b13023ed0cd2b21646607dc6c`
（186 个包；锁文件随依赖变更更新，以仓库当前文件为准。）

## 3. 依赖许可证清单

完整清单由 `native/tools/third-party-licenses.py` 从 Cargo.lock +
vendor 元数据生成：`docs/g15a/THIRD_PARTY_LICENSES.md`（186 行，
许可证检查 PASS；允许集见 VENDOR_POLICY.md §1）。

Rapier 链主要条目（全量以生成清单为准）：

| Crate | 版本 | 许可证 |
|---|---|---|
| rapier3d | 0.36.1 | Apache-2.0 |
| parry3d | 0.31.1 | Apache-2.0 |
| bincode | 1.3.3 | MIT |
| serde | 1.0.229 | MIT OR Apache-2.0 |
| glam（多版本，传递） | 0.30–0.33 | MIT OR Apache-2.0 |
| simba / nalgebra | 0.10.2 / 0.35.0 | Apache-2.0 |
| spade / rstar / robust | 2.15.1 / 0.13.1 / 1.2.0 | MIT OR Apache-2.0 |
| wide / safe_arch | 1.7.1 / 1.2.0 | Zlib OR Apache-2.0 OR MIT |

`cargo audit`：本机未安装（A1 报告已登记的替代路线：cargo tree +
锁文件审查）；Rapier 链无已知 RUSTSEC 公告条目进入锁文件审查范围
（审查以锁文件版本为准，升级时复查）。构建脚本网络访问：Rapier/
parry 链无 build.rs 网络下载（vendor 树 grep 复核见 A3 报告）。

## 4. vendor 与离线构建

- `cargo vendor` 已按 VENDOR_POLICY 更新：vendor 体积 426M → 480M
  （+54M，Rapier/parry 链增量），171 个 vendor 目录。
- `.cargo/config.toml` 源替换保持不变；离线构建
  `cargo build -p aether-physics --offline` 已验证（A3 报告）。
- 特性最小化：rapier3d 仅启用 `serde-serialize`（快照必需）；
  未启用 `parallel`（VM 1.5 核且确定性优先）、`debug-render`、
  `enhanced-determinism`（跨平台逐位确定性非 A3 主张，见尖峰
  R-04 处置建议）。

## 5. check-deps 边界

内部方向不变：`aether-physics → {aether-core-types, aether-ecs}`。
外部依赖登记表（`native/tools/check-deps.py` 的 EXTERNAL_ALLOWED）
新增 `aether-physics: {rapier3d, serde, bincode}` 并注明理由；
脚本同时补登记了 A1 既有的 `aether-render: {wgpu}`（非 A3 新增，
仅使检查覆盖真实依赖面）。依赖方向检查 PASS。

## 6. 版本策略（快照兼容）

- 封套只承诺**同构建指纹内**逐字连续（恢复续跑 = 不间断跑，
  A3 测试证明）。
- Rapier 升级（哪怕补丁级）都会改变指纹，旧封套一律
  `PHYS_SNAPSHOT_VERSION_UNSUPPORTED` fail-closed；权威存档走
  A2 checkpoint（场景级），不依赖 Rapier 内部字节，故升级不
  影响存档兼容。
- 跨 TS↔Rust 运行时只承诺容差对等（尖峰 L1 裕量 ≥7 倍），
  不主张逐位一致（R-04 处置建议见尖峰报告）。
