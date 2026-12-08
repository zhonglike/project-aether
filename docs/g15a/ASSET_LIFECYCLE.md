# 资产运行时生命周期（aether-assets）

状态：A3 实现（桥接 #49 非租约准入）。实现：
`native/crates/aether-assets/`。TS 对齐源：
`packages/engine-core/src/assets.ts`（AssetRegistry）、
`errors.ts`、`packages/build-export/src/closure.ts`。

## 1. 边界：只做运行时生命周期，不做许可治理

本 crate 负责已发布资产在原生运行时的**加载/引用/卸载**簿记：
字节在内存中的驻留、引用计数、句柄有效性、场景切换时的
批量加载与释放、悬空引用防护。

不在本 crate 的事（仍走权威路径）：

- 资产发布门（stage → verify → publish）与发布登记：
  TS `AssetRegistry`（`ASSET_NOT_PUBLISHED` 语义归权威侧）。
- 许可/商用治理（M16）：资产能否商用、导出阻断
  （`ASSET_LICENSE_BLOCKED`）由权威治理判定；本 crate 加载的
  字节应来自已通过治理的已发布资产，加载本身不授予任何
  许可结论。
- 资产内容解析（glTF/KTX2 解码等）：消费方（render 等）按
  assetId 取字节后自行解析；本 crate 只保证字节完整性
  （contentHash 复验）与生命周期正确性。

## 2. 模型

```
AssetStore
├─ catalog: assetId → { contentHash (sha256Hex), size }   登记簿
├─ backend: AssetBackend（现行 MemoryBackend；文件后端同 trait 预留）
└─ slots:   Vec<Slot { assetId, generation, refcount, bytes? }>
            + slot_by_asset 索引 + free_slots 自由表
```

- `register(assetId, bytes)`：计算 contentHash 登记并写入后端。
  同 id 同字节幂等；同 id 异字节 → `ASSET_HASH_MISMATCH`
  （内容寻址完整性，目录不变）。`register_with_hash` 额外复验
  期望哈希（场景 assetRef.contentHash 路径），不符不登记。
- `load(assetId)` / `load_ref(assetId, expectedHash?)`：
  已加载 → refcount+1 返回同一句柄（幂等，不重复装字节）；
  未加载 → 后端取字节 → sha256 复验登记哈希 → 全部通过才
  建/复用槽位。失败（`ASSET_MISSING` / `ASSET_HASH_MISMATCH`）
  时 store 零变化（不建槽位、不动计数）。
- `bytes(handle)`：借用 store 返回字节切片——借用期间无法
  unload，悬空在类型层不可表达；卸载后旧句柄访问具名拒绝。
- `release(handle)`：refcount-1；归零即卸载（释放字节、
  generation 递增、槽位回自由表）。

## 3. 句柄与 generation 规则

`AssetHandle { slot: u32, generation: u32 }`（字段私有，
`slot()` / `generation()` 只读）。

- 新槽位 generation 自 1 起；每次卸载 generation+1。
- 句柄校验：槽位不存在 / generation 不符 / 槽位已退役 →
  `ASSET_STALE_HANDLE`；generation 相符但未加载 →
  `ASSET_NOT_LOADED`（正常路径下卸载即递增 generation，
  此码为防御性兜底）。
- ABA 防护：槽位被新资产复用后，旧句柄 generation 不符，
  永不误指新资产（测试：
  `stale_handle_after_unload_named_rejection`）。
- generation 到 u32::MAX 时槽位永久退役（不再进自由表），
  句柄永不回绕复用。
- 重复 release 旧句柄 → `ASSET_STALE_HANDLE`，refcount 不被
  破坏（无下溢）。

## 4. 场景级批量加载/卸载

- `collect_scene_asset_refs(scene)`：递归收集
  (a) assetRef 形对象 `{assetId, contentHash?}`；
  (b) 已知资产字段字符串（`modelAssetId` / `textureAssetId` /
  `materialAssetId` / `audioAssetId` / `meshAssetId`，
  对齐 TS closure.ts ASSET_FIELDS）。
  空 assetId 跳过（注册表默认 `{assetId: ""}` = 内置图元/无资产）。
  同 assetId 去重合并。
- `load_scene_assets(scene) -> SceneAssetLease`：全有或全无。
  先做同 assetId 的 contentHash 冲突扫描（冲突 →
  `ASSET_HASH_MISMATCH` 整批拒绝）；逐个 load_ref，中途任一
  失败回滚本批已加载引用，store 回到调用前状态。
  重复调用幂等（共享资产只增引用）。
- `unload_scene(lease)`：消费租约逐个 release；共享资产只减
  引用不误卸。租约 move 语义使重复卸载在类型层不可表达；
  租约句柄被外部破坏时具名 `ASSET_LEASE_INVALID`（已释放
  部分如实完成，不静默吞错）。
- 场景值应为已校验权威场景（本 crate 依赖边界仅 core-types，
  不做场景校验）；sceneId 仅作租约标识。

场景切换 A→B→A 引用正确性与 1000 次循环泄漏证据见测试
`scene_switch_a_b_a_refcounts_correct`、
`leak_evidence_1000_cycles_return_to_baseline`
（循环后 live=0、total_refcount=0、loaded_bytes=0、
槽位表 ≤3 有界复用）。

## 5. 错误码

| 码 | 来源 | 触发 |
|---|---|---|
| `ASSET_MISSING` | TS 同名同义 | 未注册资产 load；后端内容字节缺失 |
| `ASSET_HASH_MISMATCH` | TS 同名同义 | 注册异字节、期望哈希不符、后端字节损坏、场景引用哈希冲突 |
| `ASSET_NOT_LOADED` | 运行时新增 | generation 相符但资产未加载时访问（防御兜底） |
| `ASSET_STALE_HANDLE` | 运行时新增 | 卸载后旧句柄访问/release、槽位复用后旧句柄 |
| `ASSET_LEASE_INVALID` | 运行时新增 | unload_scene 时租约句柄已被外部 release 破坏 |

TS 侧 `ASSET_NOT_PUBLISHED`（发布门）不映射到本 crate：
运行时 store 只应收到已发布资产，未发布资产在权威路径被拒，
不进入运行时加载。

## 6. 泄漏证据面

`live_asset_count()` / `total_refcount()` / `loaded_bytes_total()` /
`slot_count()` / `registered_count()` 供测试与运行时诊断读取。
验收口径：任意 load/unload 与场景切换序列后，三项 live 指标
回到基线、槽位表大小有界（≤ 历史最大并发加载数）。
