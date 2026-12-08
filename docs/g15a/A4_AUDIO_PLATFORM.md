# G15-A A4 音频平台兼容与许可证（aether-audio）

状态：A4 落地登记。真实音频设备行为 **NOT VERIFIED**（构建 VM 无
`/dev/snd`、无 ALSA 声卡）；虚拟设备证据见
`docs/evidence/g15a-a4/audio/`。

## 后端选型结论

cpal 0.18.2（Apache-2.0）落地为真实后端，未淘汰。淘汰评估：
rodio 仅作解码参考（播放器层抽象遮蔽输出缓冲时钟细节，与
「音频时钟独立可测」冲突，A1 结论延续）；自研 ALSA/WASAPI
直连无必要（cpal 已覆盖三平台且许可证干净）。cpal 特性最小化：
default-features=false，不启用 jack/pipewire/pulseaudio/realtime/
asio 可选后端。

## 平台矩阵

| 平台 | cpal 后端 | 本包验证状态 |
|---|---|---|
| Linux (ALSA) | alsa 0.11 / alsa-sys 0.4（系统 libasound 1.2.11） | 编译通过；无声卡 VM 实测：枚举仅得 ALSA null 插件设备（alsa:null），默认设备为幻影 alsa:default，建流具名失败 AUDIO_NO_DEVICE（"requested audio device is not available"，ALSA 报 card 0 缺失；证据 virtual-device.log）；真实设备 NOT VERIFIED |
| Windows (WASAPI) | windows 0.62（cfg 目标依赖） | 未构建未运行（无 Windows 真机证据通道）；NOT VERIFIED |
| macOS (CoreAudio) | coreaudio-rs / objc2 链（cfg 目标依赖） | 未构建未运行；NOT VERIFIED（非 A4 目标平台） |
| Android | jni/ndk 链（cfg 目标依赖） | 不在 A4 范围；NOT VERIFIED |

构建依赖：Linux 构建需系统 ALSA 开发库（`libasound2-dev`，
pkg-config alsa）。VM 已具备（alsa 1.2.11 头文件实测）。
分发时 ALSA 为系统动态库，不随包分发；许可证为系统库自身
（LGPL-2.1，动态链接不构成静态分发义务）。

## 许可证

| 组件 | 许可证 | 说明 |
|---|---|---|
| cpal 0.18.2 | Apache-2.0 | 直接依赖 |
| alsa 0.11.0 / alsa-sys 0.4.0 | Apache-2.0/MIT | Linux 目标依赖 |
| dasp_sample 0.11.0 | MIT OR Apache-2.0 | 采样类型 |
| windows 0.62.2 / windows-core | MIT OR Apache-2.0 | Windows 目标依赖（未构建） |
| objc2 链 | MIT OR Apache-2.0 OR Zlib | macOS 目标依赖（未构建） |

全量清单见 `THIRD_PARTY_LICENSES.md`（脚本核对 PASS）。

## 行为口径（已实测，虚拟设备 + 无设备真实后端）

- 设备枚举：无声卡时枚举仅得 ALSA null 插件、默认设备为
  幻影 alsa:default；建流/打开不存在设备均具名
  AUDIO_NO_DEVICE，永不 panic、不伪造静默成功（A2 尖峰
  口径兑现；虚拟后端另证空集枚举路径）。
- 输出缓冲时钟：以累计渲染帧数为唯一位置源，位置 =
  frames/sample_rate；欠载只计数不回退；漂移以注入墙钟测量。
- 设备丢失/重连：Lost → 指数退避重连（100ms 起、封顶、最大
  尝试次数），耗尽具名 AUDIO_DEVICE_LOST；重连成功时钟累计
  保留、断连间隙不计入已渲染帧。
- 场景切换：旧场景 voice 与缓冲整组释放并报告计数；释放
  不存在场景具名 AUDIO_UNKNOWN_SCENE。
- 播放/剧情分离：Voice/PlaybackState 只含音频域字段；
  aether-audio 不依赖 aether-vn/aether-authority；故障注入
  全流程前后剧情文档 state_hash 逐字不变（集成测试证明，
  音频快照哈希同时变化证明非空转）。

## 未验证项（登记，不宣称）

真实设备枚举/切换、WASAPI 行为、真实回调时序与时钟漂移、
设备热插拔的后端事件时序、长时播放稳定性——全部待所有者
PC 真机（A5/发版门）。当前能力状态：虚拟设备路径 VERIFIED
（自动化测试），真实设备 NOT VERIFIED。
