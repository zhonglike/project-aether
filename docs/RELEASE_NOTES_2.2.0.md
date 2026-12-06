# Project Aether 2.2.0 — Release Notes

> Status: reviewed (bridge #28, PASS WITH ACTIONS, 2026-12-07);
> prepared for owner-approved public release.
>
> 状态：已经独立审查（桥接第 28 条，PASS WITH ACTIONS，
> 2026-12-07）；待所有者批准后公开发布。

## Platform verification status

| Platform | Status | What is verified |
|---|---|---|
| Web (static server) | VERIFIED | Sample game completes end-to-end (automated E2E) |
| Web (`file://`) | VERIFIED | Sample game completes from local files (automated E2E) |
| Windows portable | EXPERIMENTAL | Package structure verified; real Windows run NOT VERIFIED |
| Android | EXPERIMENTAL | Wrapper project verified; APK build NOT VERIFIED (no Android SDK in the build environment), real-device run NOT VERIFIED |

The visual-novel feature surface is mapped against Kirikiri2/KAG in
`docs/VN_KIRIKIRI_PARITY.md`. This is a feature-parity mapping, not
compatibility: TJS2, XP3/TLG formats, native plugins and Live2D are
not supported.

## English

**Project Aether 2.2.0 — Visual Novel support + sample game**

Aether can now make 2D visual novels (galgames), end to end:

- **Story format & runtime** — JSON stories with scenes, sprite
  placements and expression swaps, choices with flag conditions,
  multiple endings and CG unlocks. A validator rejects broken stories
  with located errors; the deterministic runtime provides backlog
  (recording chosen options), skip-read/skip-all with persisted
  read-tracking, and integrity-hashed save snapshots that restore
  flags exactly — including mid-choice saves. Scripting covers
  variables, conditionals, labels, call/return and macros.
- **Player** — a Kirikiri2-class presentation surface: crossfade /
  universal rule-image / scroll / mosaic transitions, layered
  characters with blink, layer motion, quake/flash, image filters,
  weather particles, movie layers, ruby annotations and inline text
  effects, voice-aware auto mode and Ctrl-hold skip, 12 save slots
  with thumbnails, CG gallery with scene recollection, image-button
  choices and clickable regions, per-line voice playback, procedural
  ambient music (labeled as procedural in settings), and live
  Chinese/English switching. The full parity mapping is in
  `docs/VN_KIRIKIRI_PARITY.md`.
- **Editor & export** — a visual-novel panel with scene/line/choice
  editing, live validation, an embedded preview, and a platform
  choice (HTML / Windows / Android) wired to the governed export
  pipeline, license gate included. Web exports run from a static
  server and directly from local files; Windows portable packages
  and Android wrapper projects are generated with their verification
  status stated plainly (see boundaries).
- **Sample game: 《潮汐信 / Letters of the Tide》** — a complete
  original visual novel (16 scenes, 2 endings, 1 CG, bilingual,
  voiced): a lighthouse keeper's daughter receives letters that
  arrive one day early.

Honest boundaries:

- Sample art is AI-generated with unverified license terms. It is
  registered in quarantine; the sample is non-commercial, and
  commercial export of it is blocked by the license gate.
- Sample voices are local text-to-speech (espeak-ng) — intelligible
  but robotic. The voice playback path accepts real recordings.
- Background music is a procedural WebAudio loop, not recorded
  music.
- Sprites are static layered images (no Live2D/rigs). Sprite
  transparency is extracted from plain white backgrounds (flood
  fill from the border; interior white is preserved). Blinking is a
  two-frame toggle; the male lead ships with a single expression;
  the editor's embedded preview does not render presentation
  effects (transitions/particles/movie are player-only).
- Windows portable packages are structure-verified only; a real
  Windows run is not yet verified. Android exports generate a
  complete wrapper project; building the APK requires an Android SDK
  and is not yet verified.
- Verification evidence is from automated tests and headless-browser
  playthroughs on Linux; real-device and GPU performance checks are
  not claimed.

## 简体中文

**Project Aether 2.2.0 — 视觉小说支持 + 示例游戏**

Aether 现在可以端到端制作 2D 视觉小说（galgame）：

- **故事格式与运行时** — JSON 故事：场景、立绘位置与表情切换、带
  旗标条件的选项、多结局与 CG 解锁。校验器以带位置的错误拒绝
  损坏的故事；确定性运行时提供回想（记录所选选项）、已读快进/
  全快进与持久化已读记录、带完整性哈希的存档快照（旗标精确
  恢复，含选项中途存档）。脚本能力含变量、条件、标签、调用/
  返回与宏。
- **播放器** — Kirikiri2 级别的呈现面：交叉淡化/通用规则图/
  卷轴/马赛克转场、分层立绘与眨眼、图层运动、震屏/闪光、图像
  滤镜、天气粒子、影片层、注音与行内文字效果、语音感知的
  自动模式与 Ctrl 快进、12 个带缩略图的存档位、CG 鉴赏与场景
  回想、图片按钮选项与可点击区域、逐句语音播放、程序化环境
  音乐（设置内明示）与中英双语运行时切换。完整对标表见
  `docs/VN_KIRIKIRI_PARITY.md`。
- **编辑器与导出** — 视觉小说面板：场景/台词/选项编辑、实时
  校验、内嵌预览，以及接入同一治理导出流水线的平台选择
  （HTML / Windows / Android），含许可门。网页导出可在静态
  服务器与本地文件（file://）两种方式运行；Windows 便携包与
  Android 封装工程随包生成，验证状态如实标注（见边界）。
- **示例游戏《潮汐信 / Letters of the Tide》** — 完整的原创视觉
  小说（16 场景、双结局、1 张 CG、双语、全配音）：灯塔守望人的
  女儿收到提前一天送达的信。

诚实边界：

- 示例美术为 AI 生成、许可未核实，已隔离登记；示例为非商用，
  其商用导出被许可门阻断。
- 示例语音为本地合成语音（espeak-ng）——可懂但机械。语音播放
  路径可直接换用真人录音。
- 背景音乐为程序化 WebAudio 循环，非录制音乐。
- 立绘为静态分层图（无 Live2D/骨骼绑定）；透明提取为白底边框
  洪泛（内白保留）。眨眼为两帧切换；男主只有一个表情；编辑器
  内嵌预览不渲染呈现效果（转场/粒子/影片仅播放器）。
- Windows 便携包仅做结构验证，真实 Windows 运行尚未验证；
  Android 导出生成完整封装工程，APK 构建需 Android SDK、尚未
  验证。
- 验证证据来自自动化测试与 Linux 无头浏览器通关记录；不宣称
  真机与 GPU 性能结论。
