# G15-A 共享规范 — canonical 序列化与浮点编码（定版）

状态：A2 定版（桥接 #47 Q-09 要求）。本规范是 TS 与 Rust 两侧
canonical 序列化的唯一权威定义：两侧实现必须逐向量一致，
`native/golden/a2-parity/` 金标包的 canonical 向量锁定本规范；
任一侧默认格式化输出仅在与本规范逐向量一致时可用。
TS 基线实现：`packages/engine-core/src/serialize.ts`
（`canonicalStringify` / `stateHash`）。本规范描述的是该基线
行为的精确语义，Rust 侧（`aether-core-types` / `aether-scene`）
必须复现同一语义，不得以 Rust 默认格式化替代。

## 1. canonical 结构规则

- 值域：`null`、布尔、字符串、数字（IEEE 754 binary64）、
  数组、对象（字符串键）。与 JSON 值域一致。
- 对象：键按 **UTF-16 代码单元序列**升序排列（JS
  `Object.keys().sort()` 默认序）。注意：这与 UTF-8 字节序在
  星平面字符（代理对）与 BMP 高位字符之间存在差异——例如键
  `"\u{1F600}"`（首代码单元 `0xD83D`）排在 `"\uFFFD"` 之前；
  UTF-8 字节序结论相反。定版为 UTF-16 代码单元序，金标包含
  锁定向量。Rust 侧必须按 UTF-16 代码单元比较，不得用
  `String` 的字节序 `Ord` 直接排序。
- 对象中值为 `undefined` 的键**跳过**（与 `JSON.stringify`
  一致，不编码为 `null`）；数组中 `undefined`/空洞编码为
  `null`。
- 数组顺序保留，不排序。
- 无空白字符；分隔符固定为 `,` 与 `:`；字符串键与字符串值
  均经 §3 的字符串编码。
- `stateHash(scene)` = SHA-256（小写十六进制）作用于 canonical
  字符串的 UTF-8 字节。WAL 记录哈希见 §5。

## 2. 数字（浮点）编码 — 定版表

所有数字均为 IEEE 754 binary64（f64）。canonical 编码是
ECMAScript `Number::toString(x, 10)` 的输出（最短往返
十进制），并按下表处理特殊值。两侧必须逐向量一致；实现
可用最短往返算法（Ryū/Grisu 等）生成有效数字，但记法选择
（定点/指数、指数符号与补零）必须按下述 JS 规则后处理，
不得直接输出算法库的默认记法（例如 Ryū 的 `1e21` 须改写
为 JS 的 `1e+21`）。

| 情形 | canonical 编码 |
|---|---|
| NaN（任意符号/载荷，含信号 NaN） | `null`（唯一编码，与 `JSON.stringify` 语义一致） |
| +Infinity | `null` |
| -Infinity | `null` |
| +0 | `0` |
| -0 | `0`（不区分正负零，唯一编码） |
| 次正规数（subnormal） | 保留，编码为其最短往返十进制（如最小次正规数 `5e-324`）；禁止冲刷为 0（no FTZ/DAZ） |
| 有限非零数 | 最短往返十进制，记法规则见下 |
| 解析溢出（文本数值超出 f64 范围） | 解析为 ±Infinity，随后按上行编码为 `null` |
| 解析下溢 | 渐进下溢至次正规数或 ±0，随后按上行编码（±0 均为 `0`） |
| 整数文本 > 2^53 | 按 f64 最近偶数舍入后编码（如 `9007199254740993` → `9007199254740992`） |

记法规则（`Number::toString`，x ≠ 0 且有限）：

- `1e-6 ≤ |x| < 1e21`：定点记法。整数不带小数点与尾随零；
  小数不带多余尾随零（最短往返）。
  例：`0.000001` → `0.000001`；`1e20` → `100000000000000000000`；
  `0.1` → `0.1`；`0.30000000000000004` → `0.30000000000000004`。
- `|x| ≥ 1e21` 或 `0 < |x| < 1e-6`：指数记法
  `d[.ddd]e±X`：首位为个位数字，小数部分仅在非零时出现；
  指数带符号（正指数写 `+`）、无前导零、无小数点。
  例：`1e21` → `1e+21`；`1e-7` → `1e-7`；
  `1.7976931348623157e308` → `1.7976931348623157e+308`。
- 负数前置 `-`。

解析规则（文本 → f64）：

- 十进制文本按 IEEE 754 最近偶数舍入（round-to-nearest-even）
  转为 f64；次正规结果保留（渐进下溢）。
- 溢出 → ±Infinity（不饱和、不拒绝）；下溢至零时符号保留
  为 -0 的文本（如 `-1e-999`）解析为 -0，但 canonical 编码
  仍为 `0`。
- 文本整数任意精度时同样按 f64 最近偶数舍入（>2^53 不保真，
  两侧一致即合规）。

算术规则（权威路径中出现的 f64 运算）：

- IEEE 754 binary64，最近偶数舍入；次正规数保留，禁止
  FTZ/DAZ；除零与无效运算按 IEEE 754 产生 Infinity/NaN，
  其 canonical 编码为 `null`。
- 禁止隐式 FMA 收缩（mul+add 不得融合为单次舍入的 FMA），
  除非两侧在同一位置显式使用 FMA 并以向量锁定。JS 无自动
  收缩；Rust 安全代码默认亦无自动收缩——两侧均须保持此
  性质，编译选项（如 fast-math 类开关）不得启用。
- canonical 相等性以 canonical 编码字符串相等为准：由此
  `-0` 与 `+0` 相等，NaN/Infinity 与 JSON `null` 在
  canonical 层面不可区分（与 TS `stateHash` 现行语义一致，
  为定版后果，校验逻辑不得依赖区分二者）。

## 3. 字符串编码

与 `JSON.stringify` 一致：

- `"` → `\"`；`\` → `\\`；控制字符 U+0000–U+001F 转义，
  其中 `\b`（U+0008）、`\f`（U+000C）、`\n`（U+000A）、
  `\r`（U+000D）、`\t`（U+0009）用短转义，其余用 `\u00XX`
  （小写十六进制四位）。
- 其余字符（包括非 ASCII、中文、星平面字符）原样输出其
  UTF-8 字节，不做 `\uXXXX` 转义。
- 孤代理代码单元（如 JSON 文本 `"\ud800"` 解析所得）：TS
  侧保留该代码单元，canonical 输出为 `\ud800` 转义形式。
  定版为「保留并转义」以匹配 TS 基线。Rust `String` 无法
  直接持有孤代理：Rust 侧解析/序列化路径必须以等价方式
  保留孤代理信息（如以 UTF-16 代码单元序列承载字符串或
  在解析层保存原始转义），不得静默替换为 U+FFFD——金标包
  含锁定向量，替换即逐向量不一致（L0 FAIL）。

## 4. 向量锁定

本规范的每一行规则均由 `native/golden/a2-parity/vectors.json`
的 `canonicalVectors` 锁定（浮点边界值经
`scene.setSetting` 存入后的 `stateHash` 步骤另行锁定端到端
哈希）。两侧实现必须逐向量一致：任一向量输出不同即 L0
FAIL，不得以容差解释（容差只适用于 L1 连续模拟层，见
`docs/g15a/GOLDEN_TESTS.md`）。

## 5. 附带常量（漂移防护对象）

以下常量与 canonical 语义同属协议面，由
`native/tools/drift-check.mts`（R-11）持续比对：

- `GENESIS_HASH` = 64 个 `0` 字符（`packages/engine-core/src/wal.ts`）。
- WAL 段名格式：`wal-` + 6 位零填充十进制段号 + `.log`
  （如 `wal-000001.log`）。
- `computeRecordHash(prevHash, logSeq, record, epoch?)`：
  - 无 epoch（遗留帧）：`sha256hex(prevHash + ":" + logSeq + ":" + canonical(record))`
  - 有 epoch：`sha256hex(prevHash + ":" + logSeq + ":e" + epoch + ":" + canonical(record))`
- CRC32 为 IEEE 多项式（`packages/engine-core/src/hash.ts`），
  金标包含校验向量（`"123456789"` → `0xCBF43926`）。
