# G10 音乐节奏 — 实施计划（2.3.0，桥接 #29 批准、#45 准入）

基线 27a7362（G13 合并）。约束（#45）：M0/WAL、确定性、存档恢复、资源释放、跨运行时一致；不削弱 G13 安全边界。

## 核心设计

- **时间表示**：全部整数微秒（µs）。谱面以「拍」为作者单位（beatMilli = 拍×1000 整数），BPM 以 bpmMilli（BPM×1000 整数）表示；拍→µs 映射用 BigInt 有理运算 + 确定性四舍五入（half-up），Node/浏览器逐字一致。
- **谱面模型**：ChartDef { id, title, lanes(1..8), timing: [{beatMilli, bpmMilli}]（首段 beatMilli=0，严格递增）, stops: [{beatMilli, durationUs}]（停顿段：该拍之后时钟暂停 durationUs）, notes: [{id, lane, beatMilli, kind: tap|hold, endBeatMilli?}], lengthBeatMilli, musicKind: 'procedural-synth'（如实标注）, difficulty }。Database { charts[], rules }。
- **判定**：窗口 Perfect/Great/Good（µs，0<perfect<great<good），早/晚方向（delta 符号）；tap 取窗口内最近未匹配 down（平局取早）；hold 头同 tap、尾按松开时刻判定（提前松开=Miss，撑到尾后自动 Perfect）；无匹配 down 到窗口关闭=Miss。连击/分数（300/200/100/0）/血量（Miss 扣、命中回、≤0 失败）/过关（打完且血量>0）。判定序列按 (judgeTimeUs, noteId, part) 排序。
- **时钟分离**：判定只依赖谱面时间轴 + 输入日志（逻辑时间戳）；音频播放是表现层（WebAudio 调度），不参与判定。输入校准偏移 calibrationUs 显式登记于 play，judgedT = rawT + calibrationUs。
- **权威状态**：settings.rhythm { enabled, database, playSeq, play|null, settlements[] }（同 cards 模式）。play { playSeq, chartId, calibrationUs, inputs[], judgements[], score, combo, maxCombo, health, status, lastStep, settlementId? }。sessionStep 追加输入并以全量重算推进判定（谱面规模小，重算保证增量≡批处理）；步号单调、陈旧步拒绝；终局结算恰好一次（settlementId=sha256(chartId|playSeq|inputHash)），伪造结算以重算拒绝。
- **M0 命令**（6）：rhythm.setDatabase / upsertChart / deleteChart / startPlay / sessionStep / abandonPlay。场景加载深校验 fail-closed（重算判定与结算）。
- **包**：@aether/rhythm（view 模型、save 切片 SHA-256、autoBot、双样本谱面、程序化音乐合成调度+PCM 渲染哈希）；runtime RhythmSession（固定步 5000µs、输入打点、snapshot/restore 哈希校验、回放）。
- **双样本**：Ember Beat（4 轨电子风，含速度变化段）与 Frost Waltz（3/4 拍圆舞曲风，含停顿段与长按），零共享 id，均 bot 可通关；音乐程序化合成并标注。
- **编辑器/玩家**：RhythmPanel（谱面列表、BPM/停顿编辑、音符网格点击编辑、试听、难度）；玩家 HUD（轨道/判定线/连击/分数/结算屏，键盘 D/F/J/K + 触控按钮，WebAudio 合成播放）。

## 验收 RHY-01…

判定窗边界 ±1µs/±1ms、早晚方向、长按三段、连打、速度变化、停顿段、回放逐字一致、结算恰好一次+伪造拒绝、谱面伪造拒绝零变化、校准偏移等价、跨运行时哈希相等、双样本通关、M18/M28 精确恢复、SIGKILL 恢复、编辑器/浏览器 E2E+截图、回归 g1–g6/g8/g13/m34/vn、性能基线（污染标注）。

## 硬失败

判定依赖音频时钟致跨运行时不一致；判定窗边界错误；回放不一致；结算重复/伪造未拒；绕 M0；删失败记录/弱化断言；未验证标 VERIFIED；合成音乐冒充真人/商用音频。

## 单元序

U1 engine-core rhythm.ts+单测 → U2 M0 命令+加载校验 → U3 @aether/rhythm+runtime session → U4 E2E+恢复+基线 → U5 编辑器/玩家/浏览器 → U6 指南 ch26/清单/报告/TD-048/回归。
