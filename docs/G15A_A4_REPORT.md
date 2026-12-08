# G15-A A4 报告 — Rendering / Input / Audio / WASM Component / Native VN Runtime

- 阶段：A4（桥接 #50 有条件准入，TS Core Host 单一权威模式）
- 分支：g15-native-design，基线 580f725（#50 存档）
- 状态：IMPLEMENTED + 软件路径验证完成，待桥接 #51 裁决；Rust 独立租约仍 NOT APPROVED
- 证据：docs/evidence/g15a-a4/（load-gap / render / input / audio / text / wasm / vn / HF 清单 / 能力清单）

## 1. TD-050(3) LOAD GAP 关闭（P0 租约阻断）

加载层按路径 (a) 全移植关闭，状态 VERIFIED（金标锁定口径）：

- 校验矩阵 native/validation-matrix.json：676 项（structure 13 / rpg 212 / cards 74 / racing 105 / rts 164 / voxel 57 / rhythm 51），每项含域、校验名、TS 拒绝码（场景级 + 域内码）、消息模板、TS 位置、Rust 实现位置，0 缺失。2 项 voxel decodeChunk 守卫登记 load-unreachable 并注明理由。
- 生成器 native/tools/gen-validation-matrix.mts 从 TS 六域校验函数提取；漂移检查 check-validation-matrix.mts 入 CI（TS 新增校验项未更新矩阵/未移植即失败）。
- Rust 六域深校验全量移植（aether-scene/src/deep.rs + deep/{rpg,cards,racing,rts,voxel,rhythm}.rs）：编排/错误累积顺序/拒绝码/消息与 TS 逐字对齐，含 RTS A* 可达性、账本守恒、Voxel checksum/seedFingerprint 重算、Rhythm judgeChart 全量重算、RPG 派生属性重算。Racing 校验下沉 scene 为单一事实源。
- load_scene_into validate-then-swap：37 例金标（接受 8 + 伪造 5 / 截断 4 / 越界 4 / 非法引用 4 / 错误版本 4 / 循环引用 2 / 跨域不一致 6）TS/Rust 双侧 37/37 一致（接受比 stateHash，拒绝比 code+message）；28/28 值域拒绝后活场景 canonical 逐字节不变。
- 边界：命令层深校验仍 NOT PORTED，未越界宣称；对 TS 抛裸 TypeError 的畸形形状，Rust fail-closed 更严，此类分叉登记于 load-gap 证据。

TD-050(2) 熵失败残余：Rust 补 2 条注入测试（事务路径、非 string ID/非对象 params 路径），均 PERSISTENCE_FAULT 具名拒绝、零 WAL、hash 不变、可重试；决策文档 docs/g15a/ENTROPY_FAILCLOSED_PROPOSAL.md 建议 TS Math.random fallback 改三级 fail-closed（含影响面/迁移/回归清单），未改 TS 代码，残余差异 OPEN 待裁定。

## 2. Rendering（aether-render）

管线：ECS 镜像（只读）+ A3 场景资产租约 → RenderScene::build（uuid 序确定性绘制表）→ Renderer::upload（上传前全句柄校验、validate-then-swap）→ wgpu 管线（阴影 pass 1024² PCF 3×3 → 不透明 → 透明远到近，GGX+半球光+ACES）→ 离屏读回（Rgba8UnormSrgb+Depth32Float，map_async 10s 超时）。

- 材质对齐 TS PBR 基础面（baseColor/metalness/roughness/emissive/emissiveIntensity/opacity/map/roughnessMap + 预设表 + legacy color）；未知字段 extra 往返保留；损坏字段具名 RENDER_MATERIAL_INVALID 回退；graph/normalMap 保留+具名未支持码。
- 资源生命周期经 A3 generation 句柄解析，卸载后句柄具名拒绝。发现：材质纹理字段不在 A3/TS closure ASSET_FIELDS 收集面内，渲染层经 store.load 补载并持有句柄（release_assets 释放），generation 语义不变——登记为后续项。
- 设备丢失恢复：三切片各独立证明——丢失时 RENDER_DEVICE_LOST 具名拒绝，恢复后帧逐字一致，ECS authoritative_hash 前后不变。
- 离屏对照（640×360，SwiftShader ICD，预登记容差 MAD≤25 / ≤16 占比≥60% / 角点≤8）：冒险 MAD 4.213 / 88.644% / 0；Harbor Loop 5.158 / 88.954% / 0；VN 背景 3.894 / 92.103% / 0——三切片全在带内。切片 A 的 hero/robot glb 网格具名 RENDER_MESH_ASSET_UNSUPPORTED 洋红回退（glTF 解码未实现，如实登记）。
- 四层证据分界成文 docs/g15a/RENDER_EVIDENCE_LAYERS.md：L3 真实 GPU、L4 性能 NOT VERIFIED；window-smoke 已备，本机无显示报错原文保留。

## 3. Input（aether-input）

分层：RawEvent（DOM e.code 键码）→ 映射（9 玩家动作对齐 TS input.ts + 编辑器动作）→ 焦点隔离（Player/Editor/None）→ 快照（held/pressed 边沿，poll 清边沿；失焦释放全部按键并丢弃未 poll look——与 TS releaseAll 差异已登记）→ 意图（纯函数，只读 WorldView）→ A2 信封经 CommandSink 提交。api_review 测试扫描源码拦截权威直写（库依赖无 authority 边）。

重放确定性：36 步/14 事件两跑逐字一致，intentHash 1bccaf8a…、authorityHash 06f4b740…，提交 37、拒绝 0、revision 37。input-smoke 已备，无显示报错保留；真实设备与 winit 真实事件投递 NOT VERIFIED。

## 4. Audio（aether-audio）

cpal 0.18.2（Apache-2.0）落地为真实后端（rodio 因遮蔽时钟细节维持淘汰）。后端 trait 统一真实/虚拟后端。

- 本机实测：枚举仅得 ALSA null 插件设备，默认设备为幻影 alsa:default，建流具名 AUDIO_NO_DEVICE（ALSA 报 card 0 缺失）；无 panic、无伪造成功。
- 输出缓冲时钟（帧数唯一位置源、欠载只计数不回退、注入墙钟测漂移）、设备状态机（NoDevice/Ready/Streaming/Lost/Reconnecting 指数退避封顶+最大尝试，耗尽具名 AUDIO_DEVICE_LOST）、场景切换整组释放 voice/缓冲并报告计数。
- 播放/剧情分离：故障注入全流程（欠载→设备消失→重连耗尽→场景切换）前后剧情 state_hash 逐字不变（afaf3a4b…），音频快照哈希同时变化证明非空转。
- 真实设备 NOT VERIFIED；平台/许可证成文 docs/g15a/A4_AUDIO_PLATFORM.md（Windows/macOS 未构建）。

## 5. Text（aether-render::text）

cosmic-text 0.19.0（MIT OR Apache-2.0）最小落地于 render 呈现层（VN 只产字符串，经 player 组合消费；依赖方向未改）。仓库内无 MiSans 文件，用系统 Noto Sans CJK（SIL OFL 1.1）+ DejaVu Sans（DejaVu Fonts License），来源与许可证入证据；MiSans 待真实文件同路径接入。

Shaping 证据：「以太引擎潮汐信」7 字形全 CJK SC、missing=0；「A以太B」Han 两字回退 Noto Sans CJK SC、拉丁保持 DejaVu；双跑确定性一致。字形缓存有界 LRU（条目+字节双上限），淘汰轨迹落盘。

## 6. WASM Component（aether-script）

wasmtime/wasmtime-wasi 51.0.1（Apache-2.0 WITH LLVM-exception）Component 宿主。隔离结论：可证，脚本能力保持启用（未降级 Rhai，Rhai 具名拒绝）。

- Host API 仅 aether:host/commands（submit/state-hash-lo/revision/log）；submit 经命令码表构造 M0 信封走 Executor::submit，脚本 actor 仅 scene.edit。良性脚本真实落账（计数器=5、revision+1、审计 SCRIPT_COMMAND_COMMITTED）；越权 delete → SCRIPT_CAPABILITY_DENIED、未知码 → SCRIPT_UNKNOWN_COMMAND、执行器拒绝原样入审计，均哈希不变。
- 逃逸：fs/env/socket 导入在默认与授予 clocks/random/stdio 后均 SCRIPT_MISSING_IMPORT（接口未链接）；伪造 write-state 同拒；WASI filesystem/environment/network 置 true 具名 SCRIPT_WASI_NOT_GRANTABLE；clocks/random/stdio 逐接口授予后可运行（guest 返回 42）。
- 五项配额具名终止且权威哈希不变：fuel → SCRIPT_FUEL_EXHAUSTED、epoch 时间 → SCRIPT_TIME_QUOTA、内存炸弹 → SCRIPT_MEMORY_QUOTA、递归 → SCRIPT_STACK_QUOTA、实例 → SCRIPT_INSTANCE_QUOTA_EXCEEDED（释放后恢复）；配额终止后宿主重建 Store 恢复可用，旧实例句柄失效具名 UNKNOWN_INSTANCE。
- 宿主语义：ScriptHost 构造时接管 Executor 的 uuid 生成（换 OS 随机源）并要求显式传入 Send fence 闭包（None=恒真），以封闭满足 wasmtime 的 Send 前提（未改 aether-authority）；stdio streams.write 字节级写入未以 guest 夹具实证，登记 NOT VERIFIED。

## 7. Native VN Runtime（aether-vn）

语义逐项对齐 TS：场景/行状态机、next 跳转、scene:label 目标、label、选择项 effects（set/add）与条件门控（信任 trust>=1）、when/elseOf/condGroup、宏 ${param} 展开、movie 阻塞+endMovie、可点击 region 跳转、立绘状态（场景+逐行、恢复确定性重算）、CG 解锁、backlog（含选项记录、上限 500）、已读追踪、多结局结算（visitedEndings）、存档 SHA-256 canonical 完整性、选项屏存档恢复重呈。另实现+单测：call/return 栈（上限 32）、skip off/read/all（含 TS 忠实怪癖：skip 循环中途不复查 moviePending）、startAt 回想、BGM null 停乐、voiceFor locale 回退、autoDelayMs、slotMeta、条件组合子与完整标志真值表。

- 《潮汐信》双结局真实运行：好结局 open_now→tell(trust+1)→together（门控可见）→good，75 步，终局哈希 1c397ec8…45879；普通结局 wait→secret→silent→alone，trust=0 时 together 被门控隐藏（可见 [0,2]）→normal，70 步，终局哈希 813d638f…7181ca。两条路径均含 movie 解封、region 跳转、when/else、宏展开、中途 save→restore 续跑。
- TS/Rust 金标：同一自动输入双跑逐步比对剧情权威状态，canonical 序列化后逐字一致（75/70 步 diff 干净）。
- 存档双向：TS 写→Rust 读、Rust 写→TS 读完整性哈希一致（5d23c460…b35d38），续跑至 good 且终局哈希与金标一致；损坏/版本拒绝双侧同码同文案（SAVE_INTEGRITY/SAVE_FORMAT/SAVE_STORY_MISMATCH/SAVE_SCENE/SAVE_LINE）。
- 音频/剧情分离：切设备/推进 BGM 时钟/暂停/换语音通道后剧情哈希与存档完整性不变、存档无音频字段。
- 资源具名拒绝镜像 TS 全部错误码，另加原生资产文件门 ASSET_FILE_MISSING（样本全部资产文件实测存在）。
- UNSUPPORTED（不冒充）：原生表现层（转场/粒子/立绘 motion/filter/quake/flash/分层眨眼/选项图片按钮/打字机速度/BGM-SE-语音实际播放/movie 解码）数据原样携带、渲染 NOT VERIFIED；12 存档槽磁盘持久化仍为播放器层。TS 剧情语义无未实现项。

## 8. 三切片集成（aether-player/tests/a4_integration.rs）

同一原生栈 headless 自动化证据，3/3 通过：

- A 冒险：深校验加载 → ECS 镜像 → 物理 120 步两跑逐字一致且玩家落地面 → 输入意图经 M0 两跑权威哈希一致 → 离屏渲染（无适配器具名跳过）。
- B Harbor：深校验加载 → 车辆物理 240 步两跑逐字一致 → racing.setDatabase/startRace/checkpointPass 经 M0（乱序 cp2 具名拒绝、cp1→cp2→cp0 顺序穿越提交）。
- C 潮汐信：VN 双结局自动走通 → 文本 shaping 中文零缺失 → 音频虚拟故障后剧情哈希不变。

## 9. 依赖与许可证

新增依赖（crates.io 核查 2026-12-09，详见 docs/g15a/A4_DEPS.md）：cpal 0.18.2（Apache-2.0）、cosmic-text 0.19.0（MIT OR Apache-2.0）、wasmtime/wasmtime-wasi 51.0.1（Apache-2.0 WITH LLVM-exception）、winit 0.30.13（Apache-2.0）、unicode-script 0.5。Cargo.lock 186→380 条目（新增 275 个 (name,version)，既有包无一顶替）；vendor 480MB→745MB。替代评估：wasmi 2.0.5 无 Component Model 正式支持，不满足 Q-06，未采用。

两项许可证处理待追认（脚本中透明登记）：① Apache-2.0 WITH LLVM-exception（47 个 crate，宽松许可附加权限）加入 third-party-licenses.py 允许集，VENDOR_POLICY.md §1 散文待同步；② self_cell 双许可按 SPDX OR 选举语义修正脚本判定（选举 Apache-2.0 一侧，AND 含非允许许可仍失败）。native/Cargo.toml 对 cranelift/wasmtime 等第三方重型依赖加 per-package profile 覆盖（codegen-units 16+opt-level 1）——workspace codegen-units=1 在本 VM 不可行；自有 crate 可复现配置不变（CI 双 clean build 哈希相等 9c0e293e…）。

## 10. 验证

- native/tools/ci.sh 全量 PASS：fmt、clippy -D warnings（workspace all-targets）、cargo test 251 passed / 0 failed、check-deps PASS、serde 文本解析禁令 PASS、cargo audit --no-fetch（12 allowed warnings）、drift-check PASS、command-matrix PASS（117/21）、金标 96 步 PASS、TD-050 金标 PASS、validation-matrix PASS（676 项）、load-gap 金标 PASS（37 例）、双 clean build 可复现 PASS。
- TS 回归：engine-core 530/530、visual-novel 42/42、capability manifest --check OK（117/34/64/122）；TS 产品代码零 diff（packages/apps/services 工作区干净）。
- HF-11…24 全量映射：docs/evidence/g15a-a4/HF_11_24_CHECKLIST.md，全部未触发。
- 能力状态清单：docs/evidence/g15a-a4/CAPABILITY_STATUS.md。

## 11. 失败记录（保留）

- CI 首轮 FAIL 三项：aether-vn 2 条 clippy lint（derivable_impls、needless_range_loop）+ aether-render 7 条（should_implement_trait×3、chunks_exact×2、manual_is_multiple_of、too_many_arguments）+ aether-input 1 条（unneeded_wildcard_pattern）——集成时逐项修复（Vec3f/Mat4 改实现标准 ops trait、render_passes 参数收束为 PassTarget、VN derive Default + enumerate 迭代），未用 allow 掩盖。
- cargo audit 联网 yanked 核查在 461 依赖下全超时导致 CI FAIL：改 --no-fetch 用本地 advisory-db/索引缓存确定性核查（exit 0，12 allowed warnings），ci.sh 已注明理由。
- 集成测试首版 API 误用 9 处编译错误（PhysicsWorld::new 需重力参、body_position 不存在、VnView.ending_id、TextEngine::from_font_files、VirtualBackend::with_device、serde_json dev-dep 未登记）——逐项按真实 API 修正；check-deps 为 aether-player 登记 serde_json（dev-dep，仅测试）。
- Harbor 切片首版 racing 命令序列错误（未先 setDatabase、startRace 缺 RacingEntry、检查点顺序假设错）——按 A2 金标真实语义修正（setDatabase→startRace→cp2 乱序拒绝→cp1→cp2→cp0）。
- LOAD GAP 金标首跑零污染断言 29→28 为口径修正（截断例解析层拒绝）；熵测试首跑失败为测试自身 UUID 复用 bug，均已修正并记录（load-gap 证据 §7）。
- VN 工具脚本初版用 as_u64() 解析脚本数字全得 None（core 严格 JSON 解析器按 JS Number 语义存 f64），已改 as_f64 并注释标明。
- 文本包 text.rs 在 cosmic-text 0.19 下 cosmic_text::Script 未解析（根不重导出），渲染包做三处最小修复（unicode-script 直连依赖等），已登记。

## 12. 边界与未验证

GPU/Windows/Android/窗口/真实音频设备/真实输入设备 NOT VERIFIED；Windows F1–F6 + TD-010 W1–W6 真机结果未到（所有者 tongyong 服务器/PC 提供，不在本阶段范围）。Rust 独立租约仍未批准——前置：Windows 真机 fencing 证据、命令层深校验评估、熵失败语义定版。TD-050(3) 加载层关闭不等于租约资格完备。

申请桥接 #51 裁决：A4 出口、TD-050(3) 关闭与熵提案处置、许可证两项追认、是否批准进入 A5（金标+真机门+发版建议）。
