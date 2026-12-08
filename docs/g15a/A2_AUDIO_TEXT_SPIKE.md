# G15-A A2 音频/文本尖峰续行（Q-05，未定版）

状态：A2 最小行为尖峰结论登记。承接 `A1_AUDIO_TEXT_SPIKE.md`（候选只读评估）；本文件记录 A2 在本机（无音频设备 VM）可实测的行为与不可测项。**不定版、不焊进架构**；候选定版留 A3 以三切片实际资产与真机环境复核。

## 方法

- 音频：核查本机音频子系统存在性（`/dev/snd`、`/proc/asound/cards`、ALSA 配置），据此界定 cpal 类设备枚举在本机的预期行为与不可测边界。未引入 cpal 依赖（vendor 无 cpal/alsa crate，离线环境不可新增未审计依赖）。
- 文本：离线字体加载与中文覆盖实测（fontTools 解析系统 Noto Sans CJK TTC 与 DejaVu Sans 的 cmap），验证 cosmic-text 类「字体加载 + 中文回退」所需的底层事实（字体可解析、CJK 字形覆盖、拉丁字体缺 CJK 时回退链必需）。证据：`docs/evidence/g15a-a2/audio-text-spike.log`。

## 音频结论

| 项 | 结果 |
|---|---|
| 本机音频设备 | 无（`/dev/snd` 不存在、`/proc/asound/cards` 不存在、无 ALSA 配置） |
| cpal 类设备枚举预期行为 | ALSA 后端枚举返回空设备集；打开默认输出流应具名失败（无设备），不得 panic、不得伪造静默成功 |
| 本机可验证 | 仅环境事实（无设备）；枚举代码路径本身未运行（未引入依赖） |
| 不可测（登记 NOT VERIFIED） | 设备枚举实测、缓冲/时钟漂移、设备丢失/重连、WASAPI 行为——全部待真机（A3/A5 所有者 PC） |

A2 判定：cpal 类保持首选候选（A1 结论不变）；音频时钟逻辑（单调钟 + 漂移计数）可在 A3 以注入时钟单测，设备侧一律真机门。VN 切片「音频状态不入剧情哈希」隔离口径继续有效。

## 文本结论

| 项 | 结果 |
|---|---|
| CJK 字体离线加载 | Noto Sans CJK TTC 解析成功（unitsPerEm 1000、65535 字形） |
| 中文覆盖 | 「以太引擎潮汐信中文回退测试」13 字全部命中 cmap |
| 回退链必需性 | DejaVu Sans 缺 CJK 字形（「以」不在 cmap），单字体方案不可行，回退链为必需 |
| 不可测（登记） | cosmic-text shaping/回退实际行为、MiSans 集成与子集、wgpu 字形渲染——待 A3 引入候选依赖后实测 |

A2 判定：cosmic-text 类保持首选候选；字体资源生命周期须与 aether-assets 对齐（A3 设计点）。MiSans 为所有者长期字体口径，集成验证在 A3 以真实 MiSans 文件做覆盖与子集测试。

## 未定版声明

本尖峰不构成依赖选型定版。cpal/cosmic-text 均未进入 Cargo.lock；引入时须过供应链审计（cargo audit + 许可证清单，见 `VENDOR_POLICY.md`）并在 A3 报告登记。
