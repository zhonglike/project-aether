# G15-A 深校验矩阵 — Rust 已移植范围 / 未移植范围 / 拒绝行为

状态：TD-050 修复交付（2026-12-09）。对照基线：TS
`packages/engine-core/src/commands.ts`（各命令 def.validate）、
`scene.ts`（ComponentRegistry.validate + builtinRegistry schema 表）、
`serialize.ts`（validateSceneData 加载时深校验）、`animation.ts`、
`racing.ts`、`rpg.ts`、`cards.ts`、`twod.ts`（逐文件读代码核对）。
Rust 对应：`native/crates/aether-authority/src/commands.rs`、
`racing.rs`、`native/crates/aether-scene/src/lib.rs`。

## 0. 口径

- **VERIFIED**：有金标/测试逐字锁定（a2-parity 金标、td050 金标、
  crate 单元测试），可复现。
- **IMPLEMENTED**：代码已移植且经代码对照，但无逐项金标锁定；
  不得表述为已验证。
- **NOT PORTED（具名拒绝）**：Rust 以具名拒绝码拒绝，零状态变化；
  具名拒绝**不等于等价**——TS 接受的合法输入在 Rust 被拒，属
  已登记分叉，须随对应命令移植逐项解除（TD-050(3)）。
- **LOAD GAP（加载缺口）**：Rust 加载时接受 TS 加载时拒绝的输入。
  这是本矩阵最危险的一类：未覆盖范围不得写成已验证，A3 独立
  租约前必须关闭或以具名拒绝 fail-closed（见 §4）。

通用拒绝码：参数/深校验失败 `VALIDATION_ERROR`；实体不存在
`UNKNOWN_ENTITY`；实体已存在 `ENTITY_EXISTS`；未移植命令（96 条）
`UNKNOWN_COMMAND`（终局入账）；场景结构问题 `VALIDATION_ERROR`；
版本过新 `MIGRATION_FAILED`；WAL 帧不可解析/哈希不符
`CORRUPTION_DETECTED`（写阻断）。

## 1. 命令层矩阵（21 条移植命令）

| 命令 | TS 校验范围 | Rust 范围 | 差异与拒绝行为 | 证据 |
|---|---|---|---|---|
| entity.create | str(entityId)（注入后恒 string）、ENTITY_EXISTS、str(name)、parentId string 时 mustEntity；components 中 RpgActor/RpgBattle/RpgNpc/RpgEnemy 经 registry.create 合并后深校验（validateRpgActor/Battle/Npc/Enemy，依赖 settings.rpg 数据库与实例注册表） | 注入语义 TD-050 已对齐（§2.2 协议文档）；ENTITY_EXISTS/name/parent 同 TS；Rpg 四组件**具名拒绝**（命中即 VALIDATION_ERROR "deep validation is not ported"），不做深校验 | TS 接受合法 Rpg 组件创建，Rust 全拒（NOT PORTED）；其余组件 TS 在 create 路径不做字段校验（registry.create 仅合并默认值），Rust 同（registry_create 不校验）——此子集等价 | td050 金标（注入/显式/重复/非 string/事务）；a2 金标（接受/重复/缺父）VERIFIED；Rpg 拒绝路径 IMPLEMENTED（无金标） |
| entity.delete | mustUnlocked（存在+未锁定） | 同 | 无 | a2 金标 VERIFIED |
| entity.rename | mustUnlocked、str(name) | 同 | 无 | a2 金标 VERIFIED |
| entity.setParent | mustUnlocked、parentId string\|null、string 时 mustEntity + 环检测 | 同 | 无 | a2 金标 VERIFIED |
| entity.setTags | mustEntity（不查锁定）、tags 为 string[] | 同 | 无 | a2 金标 VERIFIED |
| entity.setFlags | mustEntity、visible/locked 布尔、layer 非空 string、至少一项 | 同 | 无 | a2 金标 VERIFIED |
| component.set | mustUnlocked、fields 为对象、registry.validate（schema 字段类型/范围/颜色/资产引用）、合并后深校验：Animator→validateAnimatorComponent；SpriteRenderer→validateSpriteRenderer；Camera2D→validateCamera2D；Collider2D→validateCollider2D；Rpg 四组件→validateRpg*（依赖数据库）；Tilemap→validateTileset+validateTilemapData | mustUnlocked、fields 对象、registry_validate（schema 表逐字照 scene.ts，含 min/max）已移植；Animator 深校验全移植（validate_animator_component + validate_state_machine）；SpriteRenderer/Camera2D/Collider2D/Tilemap/Rpg 四组件**具名拒绝**（VALIDATION_ERROR，矩阵限制） | 8 类组件 TS 接受合法载荷、Rust 全拒（NOT PORTED）；未知组件类型双侧均放行（registry.validate 返回空、create 保留未知字段）等价；未知字段双侧保留等价 | a2 金标：Transform vec3 拒绝、MeshRenderer 接受、Animator 路径 VERIFIED；schema 表其余组件 IMPLEMENTED（逐字对照、无逐项金标）；8 类拒绝 IMPLEMENTED |
| component.remove | mustUnlocked、str(componentType)；删除不存在组件为提交成功的 no-op | 同 | 无 | a2 金标 VERIFIED |
| scene.setSetting | str(key)；key=rpg→validateRpgSettings；key=cards→validateCardsWorld（整包世界替换深校验） | str(key)；key=rpg/cards**具名拒绝**（VALIDATION_ERROR，矩阵限制） | TS 接受合法 rpg/cards 整包替换，Rust 全拒（NOT PORTED）；其余 key 双侧均不校验值（settings.racing 整包替换 TS 亦不深校验）等价 | a2 金标普通 key VERIFIED；rpg/cards 拒绝 IMPLEMENTED |
| scene.incrementCounter | str(key)；现值非 number 拒绝；by 非 number 时按 1 | 同（by 处理同 TS） | 算术溢出残留：TS 现值 Infinity（仅经 1e999 文本或溢出算术产生）再增仍提交 Infinity（canonical 为 null）；Rust Value 域溢出存 Null，再增时以「not a number」VALIDATION_ERROR 拒绝。canonical/哈希在溢出步等价，**后续步分叉**（TD-050 残留，见 §5） | a2 金标 VERIFIED（常规路径）；溢出残留无金标（登记） |
| terrain.setHeight | 足迹 num(x0/z0/x1/z1)、validate num(height) | 同 | 无 | a2 金标 VERIFIED |
| animation.setState | mustUnlocked、Animator 存在、str(state)；有状态机时 state 须已定义；无状态机时须有非空 clip | 同 | 无 | a2 金标 VERIFIED |
| animation.setParameter | mustUnlocked、Animator 存在、str(name)、value 为有限 number 或 boolean；有状态机时参数须已定义且类型匹配（float→number、其余→boolean） | 同 | 无 | a2 金标 VERIFIED |
| animation.setPlayback | mustUnlocked、Animator 存在；合并 playing/speed/rootMotion/clip 后 validateAnimatorComponent | 同（validate_animator_component） | TS validateAnimatorComponent 的 clips 参数在 M0 命令路径恒缺省，Rust 未移植 clips 入参——命令路径等价；编辑器侧 clips 校验不在 M0 范围 | a2 金标 VERIFIED |
| racing.setDatabase | validateRacingDatabase（轨道/车辆/调校范围/规则全量） | validate_racing_database 全移植（TUNING_BOUNDS 逐字） | 无（命令层） | a2 金标（非法调校拒绝/接受）VERIFIED |
| racing.startRace / checkpointPass / pause / resume / respawn / settle | racing.ts 状态机校验（阶段/顺序/步单调/车手与检查点存在等，RACING_ERR 码包装为 VALIDATION_ERROR） | racing.rs validate_command + 状态机移植，拒绝码前缀对齐 | 无（命令层，金标覆盖子集）；状态机未覆盖分支 IMPLEMENTED | a2 金标 VERIFIED（金标覆盖路径） |

未移植 96 条命令：Rust 统一 `UNKNOWN_COMMAND` 终局拒绝、零变化
（NAT-L1-11 VERIFIED）。其中 rpg.*/cards.*/twod.*/voxel.*/rts.*/
rhythm.* 等命令族的深校验随命令移植逐项进入本矩阵，现阶段不得
表述为已覆盖。

## 2. 组件深校验矩阵

schema 字段校验（registry.validate）：TS 与 Rust 共用同一 schema
表（34 个内置组件类型，字段序/类型/默认值/min/max 逐字对照
scene.ts）。Rust registry_validate 覆盖 Number（有限+范围）、
Str、Boolean、Vec3、Color（#rrggbb[aa]）、AssetRef、Any 七类，
与 TS 逐项同义。证据等级：Transform/MeshRenderer/Animator/
RacingEntry 经 a2 金标锁定 VERIFIED；其余 30 类 IMPLEMENTED
（表逐字对照 + 单元测试抽查，无逐项金标）。

深校验器（schema 之外）：

| 组件 | TS 深校验器 | Rust 状态 | 命令层行为 | 加载层行为 |
|---|---|---|---|---|
| Animator | validateAnimatorComponent + validateStateMachine | **全移植** | component.set/animation.setPlayback 合并后深校验，失败 VALIDATION_ERROR | TS 加载时不深校验 Animator（validateSceneData 无 Animator 段）；Rust 同——等价 |
| SpriteRenderer | validateSpriteRenderer（图集帧/动画引用等） | NOT PORTED | component.set 具名拒绝；entity.create 双侧均不深校验（等价） | TS 加载不深校验；Rust 同——等价 |
| Camera2D | validateCamera2D | NOT PORTED | 同上 | 同上 |
| Collider2D | validateCollider2D | NOT PORTED | 同上 | 同上 |
| Tilemap | validateTileset + validateTilemapData | NOT PORTED | 同上 | 同上 |
| RpgActor / RpgBattle / RpgNpc / RpgEnemy | validateRpgActor/Battle/Npc/Enemy（数据库引用/实例唯一/任务状态一致性） | NOT PORTED | component.set 与 entity.create 均具名拒绝 | **LOAD GAP**：TS 加载深校验（见 §3），Rust 不校验 |
| CardsSeat | validateCardsSeat + deck 引用（仅加载层） | NOT PORTED | component.set 双侧均仅 schema 校验——等价 | **LOAD GAP** |
| RacingEntry | validateRacingEntry + vehicle 引用（加载层）；命令层经 racing 状态机 | entry 校验已移植（validate_racing_entry，命令层使用）；加载层仅浅层守卫 | 命令层等价（金标） | **部分 LOAD GAP**：Rust 加载只查结构一阶项（见 §3） |
| RtsMatch | validateRtsMatchComponent（账本守恒/注册表唯一/终局不可逆/路线合法全量重算 + 单锚点） | NOT PORTED | component.set 双侧均仅 schema 校验——等价 | **LOAD GAP**（含双锚点不拒绝） |
| VoxelWorld | validateVoxelWorldComponent（种子指纹/载荷 canonical/SHA-256 校验和/调色板/会话账本全量重算 + 单锚点） | NOT PORTED | 同上等价 | **LOAD GAP** |
| 其余 21 类（Transform/MeshRenderer/Light/Camera/Collider/Rigidbody/Prefab*/Road/River/Bridge/Building/WaterBody/PlayerStart/Interactable/Item/Npc/Quest/Trigger/CharacterController2D/MovingPlatform2D 等） | 无深校验器（仅 schema） | schema 已移植 | 等价（证据等级见上） | TS 加载不深校验；Rust 同——等价 |
| 未知组件类型 | registry.validate 返回空（保留） | 同 | 等价 | 等价（未知字段往返保留，迁移金标锁定） |

## 3. 加载时深校验对照（validateSceneData）

TS 加载路径（deserializeScene → validateSceneData）在结构校验与
迁移（0→1→2）之外，对六个领域做深校验，任一失败整场景拒绝
（VALIDATION_ERROR，fail-closed）：

1. **RPG**：settings.rpg 存在或任一 Rpg 组件存在时，
   validateRpgWorld + 每实体 validateRpgActor/Battle/Npc/Enemy。
2. **Cards**：settings.cards 或 CardsSeat 存在时，
   validateCardsWorld + validateCardsSeat + deck 引用检查。
3. **Racing**：settings.racing 或 RacingEntry 存在时，
   validateRacingWorld（数据库全量 + 比赛状态逐项重算：圈速算术、
   名次、检查点进度一致性）+ validateRacingEntry + vehicle 引用。
4. **RTS**：RtsMatch 锚点至多一个；validateRtsMatchComponent
   全量重算。
5. **Voxel**：VoxelWorld 锚点至多一个；validateVoxelWorldComponent
   全量重算。
6. **Rhythm**：settings.rhythm 存在时 validateRhythmWorld
   （判定与结算由输入日志重算）。

Rust 加载路径（aether-scene validate_scene_typed，A4 LOAD GAP
工作包按路径 (a) 逐域移植后）：

- 结构校验 + 迁移链与 TS 逐字对齐（迁移金标 VERIFIED：
  v0/v1/v2 canonical+hash 一致、>2 MIGRATION_FAILED、实体
  id/name/parentId/tags/components 结构项、未知字段保留）。
- 六域深校验全量移植（`crates/aether-scene/src/deep/`）：
  RPG（数据库/实例注册表/Actor 派生重算/Battle/Npc/Enemy）、
  Cards（数据库/对局区域与注册表一致性/Seat）、Racing
  （authority 实现下沉 scene 单一事实源）、RTS（数据库含
  A* 可达性/账本守恒/终局不可逆/spawn 计划重算）、Voxel
  （chunk codec 规范性/seedFingerprint/checksum 重算/session
  账本）、Rhythm（judgeChart 全量重算/结算哈希绑定）。
  编排顺序、错误累积顺序、拒绝码与消息与 TS 逐字对齐
  （域内码嵌消息前缀，场景级 VALIDATION_ERROR /
  MIGRATION_FAILED）。
- validate-then-swap：`load_scene_into` 全量校验通过才换入
  活场景，拒绝零部分加载、活场景逐字节不变。
- 机器可读矩阵 `native/validation-matrix.json`（676 项：
  structure 13 / rpg 212 / cards 74 / racing 105 / rts 164 /
  voxel 57 / rhythm 51，0 缺失；2 项 voxel decodeChunk 守卫
  登记 load-unreachable 及理由）；漂移检查
  `check-validation-matrix.mts` 入 CI（TS 新增校验项未更新
  矩阵/未移植即失败）。
- 负向金标 `native/golden/load-gap/`（37 例：接受 8 +
  伪造 5 / 截断 4 / 越界 4 / 非法引用 4 / 错误版本 4 /
  循环引用 2 / 跨域不一致 6）：TS 基线与 Rust 判定逐字
  一致（接受比 stateHash、拒绝比 code+message），28 例
  值域拒绝逐例证明零污染（1 例截断文本在解析层拒绝）。

结论（LOAD GAP 已关闭，加载层 VERIFIED）：Rust 加载不再
接受 TS 加载拒绝的六域伪造场景，关闭口径为金标覆盖范围
（37 例 + 676 项矩阵逐项有 Rust 对应实现）。已知边界：
TS 对个别畸形形状抛裸 TypeError（非 AetherError）的输入，
Rust 一律 fail-closed 具名拒绝（严于 TS、双侧均拒绝，
不纳入逐字金标，登记于证据目录）；命令层深校验
（entity.create 的 Rpg 四组件等）仍 NOT PORTED（§1），
TD-050(3) 命令层部分维持推进中。

## 4. Value 域与协议边界（TD-050(1)/(4) 结论）

| 边界 | TS 行为 | Rust 行为 | 结论 |
|---|---|---|---|
| 浮点文本解析 | JSON.parse 正确舍入（最近偶数） | core-types parse_json（Rust f64 解析同为正确舍入）；serde_json 文本解析禁止进入权威路径（CI grep 守卫） | 等价，td050 金标 62 向量 + 16 拒绝向量 + 23 位级向量 VERIFIED；原 serde_json 1-ulp 样本（1.5e-300 等）作回归锚 |
| 溢出文本（1e999） | 解析为 ±Infinity，canonical 为 null | Value 域映射 Null（canonical 等价）；文本路径同 null | 解析→canonical→哈希三一致 VERIFIED；算术残留见 §5 |
| NaN/Infinity 字面量 | JSON.parse 拒绝（非 JSON 数字） | 双路径具名拒绝 | 等价 VERIFIED |
| 次正规数/舍入边界/负零/指数形式 | 按 CANONICAL_FLOAT_SPEC §2 | 同 | VERIFIED（金标含 5e-324、最大次正规、tie-to-even、1e21/1e-6 记法边界） |
| 孤代理（字符串值/键/数组元素） | JSON.parse 接受并保留代码单元，canonical 输出 \udXXX 转义 | 文本 canonical 路径逐字保真（与 TS 同输出）；Value 路径具名拒绝（"lone surrogate ... fail-closed"）；WAL 帧含孤代理时扫描判 CORRUPTED_RECORD 写阻断 | 文本路径等价 VERIFIED；Value/WAL 路径 fail-closed（登记分叉：TS 可往返的含孤代理场景/帧 Rust 拒绝加载，永不静默改写哈希）；td050 金标 10 向量 + TS 编码 WAL 帧向量 VERIFIED |
| IPC 入口字符串 | （TS 侧 JSON.parse 接受配对/孤代理） | aether-ipc 自有解析器：\u 代理对与孤代理均解析失败（char::from_u32 对代理区返回 None）→ 帧级拒绝 | fail-closed 但严于 TS（合法星平面转义亦拒）；IPC 为预览通道非权威数值路径，登记为已知限制，A3 IPC 评审时处理 |
| precondition 对象等值 | JSON.stringify 键序敏感 | canonical 比较键序不敏感 | 标量一致；对象键序分叉登记（TD-050(5) 未关闭，金标未覆盖键序敏感样本） |
| checkpoint createdAt | ISO 时间字符串（仅要求 string） | 写 `unix:{secs}` | 元数据不入哈希；格式分叉登记（TD-050(6)） |

## 5. 残留登记（TD-050 后续）

1. **TD-050(1) 关闭**：权威路径解析入口已审计（WAL 帧、checkpoint
   快照/manifest、金标比较器、场景反序列化、checkpoint_tool 全走
   parse_json；grep 证据见 TD050 报告），CI 增加 grep 守卫，
   浮点金标扩围完成。关闭口径：金标通过不等于全部数值输入已
   验证——向量覆盖类别见 §4，未覆盖的长尾十进制文本依赖
   Rust/JS 双侧正确舍入实现的一致性（IEEE 最近偶数），非逐值验证。
2. **TD-050(2) 注入语义关闭；熵残余 IMPLEMENTED+TESTED 待 #52**：
   注入语义定版（协议 §2.2）+ td050 金标（缺省/显式/重复/
   非 string/幂等/事务/重放/崩溃恢复全覆盖）。熵 fail-closed
   已于 2026-12-17 双侧对齐实施（TS 删 `Math.random` fallback，
   瞬时 `PERSISTENCE_FAULT`；金标 t015–t020 熵失败步双侧逐字
   一致），迁移说明 `docs/g15a/ENTROPY_FAILCLOSED_MIGRATION.md`；
   关闭待桥接 #52 裁决，未 CLOSED。
3. **TD-050(3) 推进中**：本矩阵即其交付物；加载层 LOAD GAP
   已关闭（A4，路径 (a) 全移植 + 676 项矩阵 + 37 例负向
   金标，§3）；命令层 8 类组件深校验 + rpg/cards 整包校验
   仍 NOT PORTED（具名拒绝），随对应命令移植逐项解除。
   TD-050(2) 熵残余：Rust 侧 fail-closed 注入测试已补齐
   （单命令/事务/非 string ID 三路径）；TS `Math.random`
   fallback 已改 fail-closed 并测试（2026-12-17，见上条与
   迁移说明），待 #52 关闭裁决。
4. **TD-050(4) 定版为永久 fail-closed**（Value 域）：文本路径
   等价保真；Value/WAL 路径具名拒绝。关闭条件原为「JVal 域哈希
   复算落地或登记为永久 fail-closed」——取后者：权威 Value 域
   不承载孤代理，含孤代理的外部输入在入口具名拒绝；若未来
   Value 域改为 UTF-16 承载字符串，须重开此项并补金标。
5. **溢出算术残留**（新登记）：scene.incrementCounter 对溢出
   设置的后续步分叉（§1）；同类算术（racing 调校等命令层均有
   有限性校验，不受影响）。关闭路径：Value 域引入 Infinity
   表示或命令层对溢出结果具名拒绝（须与 TS 兼容性提案一并评审，
   不得单侧静默改 TS 语义）。
6. TD-050(5) precondition 键序、(6) createdAt、(7) Windows 真机、
   (8) 租约批准：维持 OPEN（不在本子任务范围）。

## 6. 证据索引

- 金标：`native/golden/a2-parity/`（96 步 + 38 canonical 向量）、
  `native/golden/td050/`（14 步 + 62 浮点向量 + 16 拒绝向量 +
  23 位级向量 + 10 孤代理向量 + WAL 孤代理帧向量）、
  `native/golden/load-gap/`（37 例加载双侧判定 + 零污染）。
- 生成器：`native/tools/golden/generate.mts`、
  `native/tools/golden/generate-td050.mts`（双跑自检，--check 入 CI）、
  `native/tools/golden/generate-load-gap.mts`（--check 入 CI）。
- 比较器：`aether-golden` run_parity_suite / run_td050_suite /
  run_load_gap_suite。
- 校验矩阵：`native/validation-matrix.json` +
  `native/tools/gen-validation-matrix.mts` /
  `check-validation-matrix.mts`（漂移入 CI）。
- LOAD GAP 证据：`docs/evidence/g15a-a4/load-gap/`。
- 单元/边界测试：aether-core-types（td050_* 三组）、
  aether-authority executor（td050_* 七组）、boundary_skeleton
  td050_default_id_crash_recovery（真 SIGKILL）。
- 协议文档：`docs/g15a/M0_WAL_PROTOCOL.md` §2.2/§3；
  浮点规范：`docs/g15a/CANONICAL_FLOAT_SPEC.md`；
  命令矩阵：`native/command-matrix.json`（entity.create 条目含
  TD-050 notes）。
