# G15-A TD-050 修复报告 — 缺省 ID 注入 / 浮点解析金标 / 孤代理边界 / 深校验矩阵

状态：IMPLEMENTED+TESTED（Linux）。分支 `g15-native-design`，基线
`da9a733`（执行期间主聊并行提交 `6d40656` ECS/资产，本子任务提交
叠加其上、文件无重叠）。本报告对应桥接 #49 的 TD-050 裁决三项：
entity.create 缺省 ID 语义分叉（高优先）、serde_json 浮点解析
1-ulp 差异、深校验矩阵限制与孤代理边界。TS 产品代码零改动
（仅新增金标生成脚本 `native/tools/golden/generate-td050.mts`）。

## 1. entity.create 缺省 ID 注入（TD-050(2)）

TS 语义复核（读代码核对，非盲信任务简报）：`executor.ts`
processSubmit（注入在 canonicalize 之前、footprint 之前）与
processTransaction（逐命令注入）一致：`entityId` 非 string 时注入
`newUuid()`（ids.ts：`crypto.randomUUID`，fallback 为 Math.random
拼 v4、非密码学）；注入后 params 为 canonical params 并写入 WAL
记录；指纹在提交入口按**原始 params** 计算（事务
canonicalCommands 的 fingerprint 以 `c.params` 原始值计算）；幂等
以原始指纹判定；WAL 重放应用 delta、不重注入。协议文档
`docs/g15a/M0_WAL_PROTOCOL.md` 原「canonical 后参与指纹」表述与
实现不符，已更正并新增 §2.2 定版章节。

Rust 实现（`aether-authority` executor）：

- `canonicalize_params`：entity.create 且 entityId 非 string
  （缺失/null/数字/布尔/对象/数组）→ 注入 UUID v4 后再
  footprint/validate/apply；空字符串不注入（str 校验具名拒绝）。
  单命令与事务路径同构；WAL 记录存 canonical params。
- 指纹核对结论：Rust 原有指纹已按原始 params 计算
  （submit/submit_transaction 在 canonicalize 前计算），与 TS
  一致，无需修正；td050 金标以记录 fingerprint 逐字锁定，
  并以「同 commandId 改带显式注入 ID → IDEMPOTENCY_KEY_REUSE」
  步证明原始指纹口径。
- UUID 生成器可注入（`Executor::set_uuid_generator`）；默认
  `os_random_uuid`：Unix `/dev/urandom` 读 16 字节置 v4 位
  （密码学随机，与 `crypto.randomUUID` 同级）。熵源失败
  fail-closed：瞬时 `PERSISTENCE_FAULT` 拒绝（不入账本、不写
  WAL、不进 write-blocked，恢复后同 commandId 可重试）；
  **不用时间+计数冒充随机**——与 TS Math.random fallback 的
  差异为有意选择（拒绝优于降级随机质量），代码注释与协议
  §2.2 均明示。非 Unix 平台当前同样 fail-closed（BCryptGenRandom
  属 A3/A5 平台工作）。

金标（`native/golden/td050/`，TS 真实执行器生成、双跑自检；
Rust 比较器以确定性生成器喂 TS 捕获的 7 个 ID 序列逐字重演）：

| 项 | 覆盖 | 结果 |
|---|---|---|
| (a) 缺省 ID 重放 | TS 提交无 entityId → 捕获生成 ID 与 WAL 记录 → Rust `replay_records` 重放，resultingStateHash 逐字一致 | PASS |
| (b) Rust 新鲜提交 | 确定性生成器 → canonical params/WAL 含注入 ID、实体存在、记录 fingerprint/params/hash 与 TS 逐字段一致 | PASS（14 步全过） |
| (c) 显式 ID | 双侧一致 | PASS |
| (d) 重复显式 ID（含占用已生成 ID） | ENTITY_EXISTS 双侧一致 | PASS |
| (e) 幂等重放 | 同 commandId+同原始 payload → 记录结果、零新 WAL、ID 不变、生成器零再调用；改带显式 ID → IDEMPOTENCY_KEY_REUSE | PASS |
| (f) 崩溃恢复 | SceneStore 落盘丢弃重开（金标）+ 真 SIGKILL 子进程（boundary 测试 td050_default_id_crash_recovery）→ ID 与提交时一致、哈希一致、重试不产生第二实体 | PASS |
| (g) 非 string entityId | 42/null/true/object 双侧注入覆盖（金标）；数组与空字符串由单元测试覆盖 | PASS |

单元测试：executor td050_* 7 组（注入记录/幂等/非 string/
熵失败 fail-closed/事务/重放不重注入/OS UUID v4 格式与唯一性）。
旧测试 `cmd_entity_create_paths` 中「缺失 entityId →
VALIDATION_ERROR」断言为 A2 登记分叉，已按新语义更新
（断言注入提交成功，失败记录见 §5）。

## 2. 浮点解析金标扩围（TD-050(1)）

- 向量（TS 对照生成，`generate-td050.mts`）：62 条接受向量
  （整数/浮点/负零/指数形式/溢出/下溢/次正规/舍入边界/
  tie-to-even/>2^53，含 A2 serde_json 1-ulp 原始失败样本
  `1.5e-300`、`999999999999999900000` 回归锚）、16 条拒绝向量
  （NaN/Infinity 字面量、+1、.5、01、1e 等 TS JSON.parse 同样
  拒绝者）、23 条位级向量（NaN 载荷/sNaN/±Inf/最小次正规/
  最大次正规/tie 样本）。每条接受向量验三一致：文本路径
  canonical、Value 路径 canonical、SHA-256 哈希（+ 有限值位级
  bits 相等）。
- 语义修正一处：Value 路径溢出文本（1e999）原具名拒绝，
  改为映射 `Null`——canonical 规范 §2 定版 NaN/Infinity 与
  null 在 canonical 层面不可区分，映射后解析→canonical→哈希
  三一致；残留算术分叉登记 TD-050(9)（incrementCounter 对
  溢出设置的后续步）。原单元测试断言同步更新。
- 权威路径禁令 grep 证据（2026-12-09 实测）：

```text
$ grep -rn "serde_json::from_str\|serde_json::from_slice\|serde_json::from_reader\|serde_json::from_value" native/crates --include='*.rs'
(none)
```

  全部 JSON 文本入口走 `aether_core_types::parse_json`：
  WAL 帧（wal.rs:320）、checkpoint 快照/manifest（checkpoint.rs
  141/153/258/330/405）、场景反序列化（aether-scene lib.rs:460）、
  金标比较器与 checkpoint_tool。aether-golden 篡改测试原
  `serde_json::from_str` 已改走 parse_json。CI 新增 grep 守卫
  （ci.sh「TD-050(1) serde_json text-parse ban」段）防回归。
  主聊并行物理尖峰的 snapshot.rs 用 bincode 二进制序列化
  （f64 位级），不经文本解析，不触禁令。
- 口径：金标通过 ≠ 全部数值输入已验证。未覆盖的长尾十进制
  文本依赖 Rust `str::parse::<f64>` 与 JS 双侧 IEEE 最近偶数
  舍入实现的一致性（A2 已以 124 万随机 f64 格式化对照锁定
  输出侧；解析侧由本向量集覆盖类别与边界）。

## 3. 孤代理边界（TD-050(4)）

双侧对照结论（以 TS 实际行为为准）：

- TS：`JSON.parse` 接受孤代理字符串，canonical 输出保留并
  转义为 `\udXXX`（CANONICAL_FLOAT_SPEC §3 定版「保留并转义」）。
- Rust 文本路径（`canonical_stringify_json_text`，UTF-16 单元
  承载）：与 TS 逐字一致——td050 金标 10 向量（孤高/孤低/
  串中/双高/反序对/高+字符/数组/键/合法配对/嵌套）全过。
- Rust Value 路径：旧行为静默替换 U+FFFD 会与 TS 静默分叉
  （同输入异哈希），已改为**具名 fail-closed 拒绝**
  （`lone surrogate U+XXXX ... fail-closed`）。WAL 帧含孤代理
  时扫描判 `CORRUPTED_RECORD` 写阻断（TS 编码帧向量锁定：
  TS 侧可编码的帧 Rust 零帧接受）。即：TS 可往返的含孤代理
  场景/帧，Rust 拒绝加载而非改写——登记分叉、永不静默。
- 定版：TD-050(4) 以「永久 fail-closed」关闭；Value 域若改
  UTF-16 承载字符串须重开并补金标。IPC 自有解析器对代理对
  与孤代理均帧级拒绝（严于 TS），登记于深校验矩阵 §4。

## 4. 深校验矩阵（TD-050(3)）

`docs/g15a/DEEP_VALIDATION_MATRIX.md` 成文：21 条移植命令逐条
对照 TS validate 范围与 Rust 范围/拒绝码/证据等级；34 个组件
逐个列明 schema 校验与深校验器状态；加载层对照
validateSceneData 六域深校验。关键结论：

- 命令层：Animator 深校验全移植；8 类组件
  （SpriteRenderer/Camera2D/Collider2D/Tilemap/Rpg 四组件）
  与 scene.setSetting 的 rpg/cards 整包为具名拒绝
  （NOT PORTED，非等价）。
- **加载层 LOAD GAP**：Rust 加载仅结构+迁移+Racing 浅层守卫；
  TS 对 RPG/Cards/Racing 深重算/RTS/Voxel/Rhythm 六域
  fail-closed。Rust 接受 TS 拒绝的伪造场景——A3 独立租约前
  必须关闭（逐域移植或加载具名拒绝），矩阵 §3 给出关闭路径。
- 未覆盖范围一律标 IMPLEMENTED/NOT PORTED/LOAD GAP，
  未写成已验证。

## 5. 失败记录（保留）

1. 旧单元测试 `cmd_entity_create_paths` 断言缺失 entityId →
   VALIDATION_ERROR（A2 登记分叉）：注入落地后首跑失败，
   按 TD-050 新语义更新断言（注入提交成功），非弱化——
   新断言更强（校验注入 ID 存在且实体可查）。
2. core-types 新浮点测试首版期望 `2.2250738585072009e-308`
   的 canonical 写错（正确为 `2.225073858507201e-308`，Node
   实测核对后修正期望；实现无误）。
3. td050 金标生成器自检两轮失败：(i) entityIds 排序随随机
   UUID 变化、(ii) 携带生成 ID 的信封指纹嵌入 ID——归一化
   改为对象级替换（ID+状态哈希+指纹占位）后双跑一致。
4. 执行期间主聊并行物理尖峰一度使 aether-physics 编译失败
   （rapier ActiveEvents 导入），golden 构建被连带阻断约
   数分钟；主聊修复后全绿（非本子任务缺陷，记录备查）。
5. A2 既有失败记录（serde_json 1-ulp、/tmp 写满、SIGKILL
   竞态等）维持原登记，本报告 §2 的回归锚即其样本。

## 6. 验证结果

- `cargo test -j2 -p aether-core-types -p aether-authority
  -p aether-golden`：core-types 23、authority 48 单元 + 9 边界
  （含 td050 SIGKILL 恢复）、golden 3（a2-parity + td050 +
  篡改定位）全过。
- 工作区全量 `cargo test --workspace --offline`：独立全量跑
  exit 0（全部 crate 绿，含物理 17）；ci.sh 内复跑时仅
  `aether-player` 的 `slice_b_harbor_loop_vehicle_checkpoints_snapshot`
  失败 1 项——该测试与 aether-physics vehicle/world 均为
  主聊并行 A3 物理尖峰的未提交在途文件（两次运行间代码在变），
  与 TD-050 文件无交叠；TD-050 相关 crate 在两次运行中均全过。
- `generate-td050.mts --check` PASS；`generate.mts --check`
  （a2-parity）PASS；command-matrix --check PASS；
  drift-check PASS；TS engine-core executor 测试 35/35 PASS
  （TS 产品代码未改动，作回归 sanity）。
- ci.sh 全量执行（日志 native/.tmp/td050-ci.log）：fmt --check
  PASS、check-deps PASS、TD-050 grep 守卫 PASS、drift PASS、
  matrix PASS、双金标 --check PASS、双 clean build 可复现 PASS
  （3455551e… 两跑相等）；CI RESULT: FAIL 的唯二原因均为并行
  物理尖峰在途项——clippy 段 aether-physics 2 处 lint 错误、
  test 段上述 slice_b 1 项。TD-050 相关段全部 PASS。

## 7. TD-050 关闭口径

- (1) CLOSED：入口审计 + CI 守卫 + 金标扩围达成关闭条件。
- (2) CLOSED：注入策略定版（协议 §2.2）+ 金标全覆盖。
- (3) OPEN（矩阵成文）：深校验移植项与加载 LOAD GAP 待 A3。
- (4) CLOSED（永久 fail-closed 定版）。
- (5)(6)(7)(8) 维持 OPEN；(9) 溢出算术残留新登记。
