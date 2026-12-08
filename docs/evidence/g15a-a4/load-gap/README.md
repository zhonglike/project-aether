# A4 LOAD GAP 证据（TD-050(3) 加载层）

日期：2026-12-09。基线：分支 `g15-native-design` @ `580f725`。
状态词：加载层深校验 **VERIFIED**（金标锁定口径，见下）；
命令层深校验仍 NOT PORTED（见 DEEP_VALIDATION_MATRIX §1/§5）。

## 1. 交付物

| 项 | 路径 |
| --- | --- |
| 机器可读校验矩阵 | `native/validation-matrix.json`（676 项） |
| 矩阵生成器 | `native/tools/gen-validation-matrix.mts` |
| 漂移检查（入 CI） | `native/tools/check-validation-matrix.mts` |
| Rust 六域深校验 | `native/crates/aether-scene/src/deep.rs` + `deep/{rpg,cards,racing,rts,voxel,rhythm}.rs` |
| validate-then-swap | `aether_scene::load_scene_into` |
| 负向金标 | `native/golden/load-gap/cases.json`（37 例）+ 生成器 `native/tools/golden/generate-load-gap.mts` |
| Rust 双侧对照 | `aether-golden::run_load_gap_suite`（测试 `nat_a4_load_gap_suite`） |
| 熵失败提案 | `docs/g15a/ENTROPY_FAILCLOSED_PROPOSAL.md` |
| 熵注入测试 | `td050_transaction_entropy_failure_fail_closed`、`td050_nonstring_id_entropy_failure_fail_closed` |

## 2. 矩阵覆盖

676 项（TS 校验项 → Rust 实现位置，0 缺失）：
structure 13 / rpg 212 / cards 74 / racing 105 / rts 164 /
voxel 57 / rhythm 51。

2 项 voxel `decodeChunk` 守卫（`encoded chunk must be an object`、
bits 宽度）登记为 load-unreachable：`validateChunkRecord` 以
构造对象 + `bits = paletteBits(palette.length)` 调用，
加载路径不可达；矩阵中显式记录理由，未隐藏。

漂移检查：`check-validation-matrix.mts` 重提取 TS 校验项与
已提交矩阵比对，TS 新增校验项而矩阵未更新、或任一项无 Rust
对应实现即非零退出；已接入 `native/tools/ci.sh`。

## 3. 双侧一致性结果（37/37）

TS 基线由真实 `deserializeScene` 生成；Rust 由
`validate_scene_typed`（`deserialize_scene` 等价路径）重放。
接受比 stateHash，拒绝比 (code, message) 逐字。

| case | 类别 | 域 | TS 判定（= Rust 判定） | 拒绝消息（截断） |
| --- | --- | --- | --- | --- |
| accept-structure-plain | accept | structure | accept `d00dde362fd5…` |  |
| accept-rpg | accept | rpg | accept `0ad31dbfe89d…` |  |
| accept-cards | accept | cards | accept `2b7324a13ef5…` |  |
| accept-racing | accept | racing | accept `36d17bfc4808…` |  |
| accept-racing-finished-race | accept | racing | accept `30d15a3498f6…` |  |
| accept-rts | accept | rts | accept `3ec88c34810b…` |  |
| accept-voxel | accept | voxel | accept `89e5591b7483…` |  |
| accept-rhythm | accept | rhythm | accept `bb6d37480ae0…` |  |
| forged-rts-gold | forged | rts | reject `VALIDATION_ERROR` | invalid rts state: entity rts-anchor: RTS_LEDGER_MISMATCH: gold 999 != startGold + settlements 150 |
| forged-voxel-checksum | forged | voxel | reject `VALIDATION_ERROR` | invalid voxel state: entity voxel-anchor: VOX_CHECKSUM_MISMATCH: chunk '0,1,0': chunk (0, 1, 0) checksum does … |
| forged-rhythm-score | forged | rhythm | reject `VALIDATION_ERROR` | invalid rhythm state: RHY_SETTLEMENT_FORGED: settlement does not recompute from the input log |
| forged-rpg-instance-count | forged | rpg | reject `VALIDATION_ERROR` | invalid RPG state: instance 'itm-1' count 150 exceeds maxStack 99 |
| forged-racing-lap-start | forged | racing | reject `VALIDATION_ERROR` | invalid racing state: racer 'r1' lapStartStep 405 != sum of lap times 400; racer 'r1' lastCheckpointStep prece… |
| truncated-json-text | truncated | structure | reject `VALIDATION_ERROR` | scene JSON is not parseable |
| truncated-entities-missing | truncated | structure | reject `VALIDATION_ERROR` | scene.entities missing |
| truncated-voxel-data | truncated | voxel | reject `VALIDATION_ERROR` | invalid voxel state: entity voxel-anchor: VOX_PAYLOAD_LENGTH: chunk '0,1,0': chunk (0, 1, 0) payload rejected:… |
| truncated-entity-name | truncated | structure | reject `VALIDATION_ERROR` | entity hero.name missing |
| oor-rpg-hp | out-of-range | rpg | reject `VALIDATION_ERROR` | invalid RPG state: RpgActor hp 9999 exceeds derived maxHp 110 |
| oor-racing-tuning-mass | out-of-range | racing | reject `VALIDATION_ERROR` | invalid racing state: vehicle 'car-a' tuning.mass 99999 outside 200..3000 |
| oor-cards-deck-total | out-of-range | cards | reject `VALIDATION_ERROR` | invalid cards state: deck 'deck1' total cards 3 outside 5..60 |
| oor-rts-tower-cell | out-of-range | rts | reject `VALIDATION_ERROR` | invalid rts state: entity rts-anchor: RTS_CELL_OUT_OF_BOUNDS: tower 'tower-1' cell 9999 outside the map |
| ref-rpg-quest-kill-target | illegal-ref | rpg | reject `VALIDATION_ERROR` | invalid RPG state: quest 'q1' kill target 'ghost' is not an enemy def |
| ref-cards-deck-card | illegal-ref | cards | reject `VALIDATION_ERROR` | invalid cards state: deck 'deck1' references unknown card 'ghost-card' |
| ref-rts-wave-enemy | illegal-ref | rts | reject `VALIDATION_ERROR` | invalid rts state: entity rts-anchor: RTS_UNKNOWN_ENEMY_REF: waves[0] groups[0] references unknown enemy 'ghos… |
| ref-voxel-palette-block | illegal-ref | voxel | reject `VALIDATION_ERROR` | invalid voxel state: entity voxel-anchor: VOX_BLOCK_NOT_IN_PALETTE: chunk '0,1,0': chunk (0, 1, 0) palette id … |
| ver-format-3 | wrong-version | structure | reject `MIGRATION_FAILED` | scene formatVersion 3 is newer than supported 2 |
| ver-format-1-5 | wrong-version | structure | reject `MIGRATION_FAILED` | no migration from formatVersion 1.5 |
| ver-voxel-chunk-2 | wrong-version | voxel | reject `VALIDATION_ERROR` | invalid voxel state: entity voxel-anchor: VOX_VERSION_UNSUPPORTED: chunk '0,1,0': chunk (0, 1, 0) version 2 is… |
| ver-voxel-generator-2 | wrong-version | voxel | reject `VALIDATION_ERROR` | invalid voxel state: entity voxel-anchor: VOX_VERSION_UNSUPPORTED: generatorVersion 2 is not supported (suppor… |
| cyc-rpg-skill-prereq | cyclic | rpg | reject `VALIDATION_ERROR` | invalid RPG state: skill prereq cycle involving 'slash-2'; skill prereq cycle involving 'slash-3' |
| cyc-rpg-quest-prereq | cyclic | rpg | reject `VALIDATION_ERROR` | invalid RPG state: quest prereq cycle involving 'q2'; quest prereq cycle involving 'q3' |
| xdom-cards-seat-deck | cross-domain | cards | reject `VALIDATION_ERROR` | invalid cards state: entity seat-a: CardsSeat deck 'no-such-deck' not in cards database |
| xdom-racing-entry-vehicle | cross-domain | racing | reject `VALIDATION_ERROR` | invalid racing state: entity entry-1: RacingEntry vehicle 'no-such-car' not in racing database |
| xdom-rpg-actor-class | cross-domain | rpg | reject `VALIDATION_ERROR` | invalid RPG state: RpgActor classId 'no-such-class' does not exist in database |
| xdom-rts-database-hash | cross-domain | rts | reject `VALIDATION_ERROR` | invalid rts state: entity rts-anchor: RTS_DATABASE_MISMATCH: state.databaseHash does not match the database |
| xdom-rts-duplicate-anchor | cross-domain | rts | reject `VALIDATION_ERROR` | invalid rts state: RTS_DUPLICATE_MATCH: scene carries 2 RtsMatch components (rts-anchor, rts-anchor-2); exactl… |
| xdom-voxel-duplicate-anchor | cross-domain | voxel | reject `VALIDATION_ERROR` | invalid voxel state: VOX_DUPLICATE_WORLD: scene carries 2 VoxelWorld components (voxel-anchor, voxel-anchor-2)… |

## 4. 拒绝零污染证据

- `run_load_gap_suite` 逐例执行 `load_scene_into`：28 例值域
  拒绝后活场景 canonical 逐字节不变（zeroPollution=28）；
  1 例截断 JSON 文本在解析层拒绝（无 Value 可换入，活场景
  由构造不变）；8 例接受均成功换入且 stateHash 与 TS 一致。
- scene 单元测试 `deep_domains_reject_forged_and_load_into_zero_pollution`：
  双锚点拒绝含 `RTS_DUPLICATE_MATCH`、拒绝后 canonical+hash
  不变、合法场景换入、伪造 rhythm 零污染。

## 5. 已知分叉登记（不纳入逐字金标）

TS 对个别畸形形状在加载路径抛裸 `TypeError`（非
`AetherError`），例如 cards `deckOrder` 缺失时迭代、rpg
`status: null`、voxel/rts 非数组 effects 迭代。Rust 对这些
形状一律 fail-closed 返回 `VALIDATION_ERROR` 具名拒绝。
双侧均拒绝、Rust 形式更严（具名码 vs 裸异常）；金标生成器
对非 AetherError 抛错大声失败，确保此类形状不混入逐字金标。
JS 语义细节：字符串长度按 UTF-16 码元（voxel name 长度已
按此口径）；星平面字符样本未纳入本批金标。

## 6. 验证记录（2026-12-09 实测）

| 检查 | 结果 |
| --- | --- |
| `cargo test -p aether-scene` | 12 passed |
| `cargo test -p aether-authority` | 50 passed（含 2 条新熵注入测试） |
| `cargo test -p aether-golden` | 4 passed（含 load-gap 37/37、零污染 28） |
| `cargo clippy -p aether-scene -p aether-authority --all-targets -- -D warnings` | PASS |
| `cargo fmt -p aether-scene -p aether-authority -p aether-golden -- --check` | PASS |
| `check-validation-matrix.mts` | PASS（676 项） |
| `generate-load-gap.mts --check` | PASS（37 例） |
| `generate.mts --check` / `generate-td050.mts --check` | PASS |
| `drift-check.mts` / `command-matrix.mts --check` | PASS |
| `check-deps.py` / serde_json 文本解析禁令 grep | PASS |
| engine-core vitest（rpg/cards/racing/rts/voxel/rhythm/executor） | 264 passed |
| ci.sh 相关段 | 上列各段逐项 PASS；全量 ci.sh 的 workspace clippy/fmt/test 段受其他 A4 包在制代码影响（见 §7），集成时统一跑 |

构建环境：`CARGO_TARGET_DIR=.tmp/target-loadgap`（与同仓其他
A4 包的共用 target 锁隔离）、`-j2`、TMPDIR=`.tmp`。

## 7. 失败记录（保留）

1. **workspace clippy 被 aether-vn 阻断（非本包）**：
   `cargo clippy --workspace --all-targets -- -D warnings` 在
   `aether-vn/src/runtime.rs:279`（derivable_impls）与 `:845`
   （needless_range_loop）失败。`runtime.rs` 为 VN 包在制新增
   模块（基线 lib.rs 无此模块），不在 LOAD GAP 范围；本包三
   crate（scene/authority/golden 自身代码）clippy 干净，
   golden 的 clippy 因依赖 vn lib 失败而连带受阻。集成时由
   VN 包修复或协调者统一处理。
2. **金标首跑断言口径修正**：`nat_a4_load_gap_suite` 首跑
   37/37 判定一致，但零污染计数断言 29≠28——截断文本例在
   解析层拒绝、不经 `load_scene_into`。断言改为 28 并注明
   口径（非弱化：该例活场景不变由构造保证，另有 live 全程
   不变断言兜底）。
3. **熵测试首跑失败（测试自身 bug）**：第二条注入复用同一
   UUID 触发 `ENTITY_EXISTS` 而非预期 `VALIDATION_ERROR`；
   改用第二个 distinct UUID 后通过。产品代码无改动。
4. **生成器样本修正记录**（TS 基线自检拦截，均已修正）：
   racing tuning 字段以测试 TUNING 为准；RTS 塔位 cell 16
   会切断唯一通道改 cell 8；四域世界状态位置为
   `scene.settings.*`（非组件），生成器按 TS serialize
   真实口径修正——此修正同时证明 Rust 侧 settings 读取与
   TS 一致；CardsSeat 补 playerId、RacingEntry 补
   racerId/isAi、RacingWorld 补 enabled。
