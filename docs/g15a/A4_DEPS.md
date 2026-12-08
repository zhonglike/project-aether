# G15-A A4 新增依赖登记（Audio+Text+WASM 工作包）

状态：A4 引入登记。版本/许可证经 crates.io API 核查（2026-12-09），
传递依赖以 `native/Cargo.lock` 为准，许可证全量清单由
`native/tools/third-party-licenses.py` 生成至 `THIRD_PARTY_LICENSES.md`。

## 直接依赖

| Crate | 版本 | 许可证 | 用途 | 引入 crate | 特性（最小化） |
|---|---|---|---|---|---|
| cpal | 0.18.2 | Apache-2.0 | 音频设备枚举/输出流（ALSA/WASAPI/CoreAudio） | aether-audio | default-features=false（default 本为空）；不启用 jack/pipewire/pulseaudio/realtime/asio |
| cosmic-text | 0.19.0 | MIT OR Apache-2.0 | 字体加载/中文 shaping/回退/字形光栅化 | aether-render | std + swash + shape-run-cache；不启用 fontconfig（免系统 libfontconfig）、不启用 vi |
| wasmtime | 51.0.1 | Apache-2.0 WITH LLVM-exception | WASM Component 宿主（Q-06） | aether-script | std + runtime + component-model + cranelift + wat；不启用 gc/cache/pooling-allocator/profiling |
| wasmtime-wasi | 51.0.1 | Apache-2.0 WITH LLVM-exception | WASI p2 接口（allowlist 逐接口链接） | aether-script | 仅 p2（不启用 p1/p3） |

未采用的候选：rodio（A1 定为解码参考，播放器层遮蔽时钟细节，不引入）；
glyphon（wgpu 文本渲染层，本包只落 shaping+缓存，渲染集成归渲染包）；
wasmi 2.0.5（MIT/Apache-2.0，解释器；无 Component Model 正式支持，
不满足 Q-06 的 Component 方向，仅登记为评估过的替代）；
Rhai（Q-06 接口预留、永不启用，不得降级替代）。

## 传递依赖与体积

- Cargo.lock：186 → 380 包条目（新增 275 个 (name, version) 条目，
  含并行版本；既有包无一被顶替版本——`cargo update -p` 仅新增）。
- vendor 目录：480MB → 745MB（+265MB），主要为 cranelift/wasmtime 链
  与 cpal 的全平台后端链（windows/objc2/android 等目标专属 crate
  随 lock 一并 vendor，但不参与 Linux 构建）。
- lock 闭包（全平台含可选）：cpal 103、cosmic-text 40、
  wasmtime 138、wasmtime-wasi 178。
- Linux 实际构建树（`cargo tree` 唯一包数）：aether-audio 19、
  aether-render 112（含既有 wgpu 链）、aether-script 208。
- 构建可行性：workspace dev profile 的 codegen-units=1 对
  cranelift/wasmtime 巨型 crate 不可行，已在 `native/Cargo.toml`
  对第三方重型依赖做 per-package 覆盖（codegen-units 16 +
  opt-level 1）；自有 crate 可复现配置不变（TD-049(4) 口径）。

## 许可证处理（待协调者/GPT 追认两项）

1. **Apache-2.0 WITH LLVM-exception**（wasmtime/cranelift 链 47 个
   crate）：Apache-2.0 加一条附加许可（允许与 GPLv2 作品组合而不
   触发 copyleft），对本项目不施加 copyleft 义务，属宽松许可。
   已加入 `third-party-licenses.py` 允许集并注明理由；
   `VENDOR_POLICY.md` §1 散文清单未同步改动，待协调者定版措辞。
2. **self_cell 1.3.0（Apache-2.0 OR GPL-2.0-only）**：双许可按
   SPDX 选举语义处理——本项目选举 Apache-2.0 一侧，不引入 GPL
   义务。许可证脚本的 OR 判定已修正为选举语义（AND 含非允许
   许可仍失败）；修正前脚本对 OR 一律按全量检查误报。

`cargo audit`：本机未安装（CI 以 lockfile 复核替代，见 ci.sh）；
新增依赖均来自 crates.io 官方注册表，无 git/path 外部依赖，
无构建脚本网络下载（vendor 政策 §1）。

## 字体资源许可证（文本层）

| 字体 | 来源 | 许可证 |
|---|---|---|
| NotoSansCJK-Regular.ttc | 系统 `/usr/share/fonts/opentype/noto/` | SIL OFL 1.1（fonts-noto-cjk copyright 实测） |
| DejaVuSans.ttf | 系统 `/usr/share/fonts/truetype/dejavu/` | DejaVu Fonts License（宽松） |
| MiSans | 仓库内无字体文件（A4 find 全仓无 ttf/otf/woff） | 集成待真实文件；加载接口与字体无关 |
