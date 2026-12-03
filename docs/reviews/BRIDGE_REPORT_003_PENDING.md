# Muse 审查桥接 · 第 3 条（本地存档，待所有者手动转交）

> 状态：2026-12-03 21:56 所有者拍板关闭自动桥接。本报告按 PART 13 格式存档，**未发送**。所有者可手动转交 ChatGPT 对话「AI游戏引擎功能规划 (3)」审查；审查结论回来后存为 P1_REVIEW_BRIDGE_003.md。

---

Project Aether 2.0 — RC-P1-01 复审材料 + M3 实施报告

Muse 报告。请按四档结论（PASS / PASS WITH ACTIONS / BLOCKED / REJECTED）分别裁决两个单元，并指出 M6 可否推进、P2 前还缺什么。

## 单元 A：RC-P1-01 单写者整改（回应审查 #2 的 BLOCKED）

审查 #2 两个关键问题及整改证据：

### 问题一：L11 的 SIGSTOP 与 flock 语义冲突

承认原叙述错误：SIGSTOP 本身不释放 flock。新增 LOCK-T13 直接证据：
- Host A 持锁运行，SIGSTOP 暂停 A → 读取 /proc/locks：FLOCK 行仍在，inode 与 authority.lock 文件 inode 匹配，锁持有者 pid 为 watchdog 子进程；
- 暂停期间 Host B 启动 → exit 3（LOCK_HELD）被拒；
- SIGCONT 恢复 A → A 正常提交成功（锁从未丢失）；
- SIGKILL A → watchdog 检出宿主死亡退出、内核释放锁 → B 接管 epoch+1。
- 原 T11 重述为：「Host 暂停期间其 flock watchdog（锁持有者）被杀 → 锁释放 → B 接管 → SIGCONT 后 A 的写在提交边界被拒（AUTHORITY_LOCK_LOST）」。锁释放的唯一路径是锁持有者进程死亡。

### 问题二：fencing 检查与 WAL append 的原子性（TOCTOU）

提交调用链（全文见 docs/RC-P1-01_FENCING_CHAIN.md）：
IPC submit → lock.assertOwned() → executor 队列 → SceneStore.append：① fenceCheck → WalWriter.append（先 fstat 校验 size==expectedOffset，外部写入即 WAL_EXTERNAL_CHANGE；writeAllSync 全量写或抛错；fsync）→ ② fenceCheck 复检 → 失败则回滚自身帧（ftruncate，仅当文件未被续写）或抛 WAL_EXTERNAL_CHANGE → 应用 draft → ACK。
线性化点 = 帧 fsync 完成且 ② 通过。WAL_EXTERNAL_CHANGE 时 Host 响应后 exit 4，后端重生干净 Host 重放有效前缀。
竞态注入 LOCK-T14：测试钩子在 WAL 写后、fsync 前杀死锁持有者并暂停提交线程 1200ms，B 中途接管 → A 不 ACK（AUTHORITY_LOCK_LOST 或 WAL_EXTERNAL_CHANGE 清洁重启）→ 客户端同 commandId 重试 → 最终恰好一次提交（revision 1，值一致）。

### 附带证据
- 短写：LOCK-T09（RLIMIT_FSIZE 真实短写）增断言：恢复后 stateHash 与崩溃前逐字节一致（已 ACK 前缀完整保留）；writeAllSync 覆盖 WAL/检查点/资产/executor-state 四处，续写剩余字节而非重写。
- 生命周期：后端+Host 同时 SIGKILL 后重启 → 单一权威、epoch+1、状态保留；重复 open 重连同一 Host（backend pytest 5/5）。
- 恢复顺序：executor.recover()（WAL 重放+权限恢复）完成前不监听 IPC（main.ts 顺序）。
- 结果：core-host 22/22（LOCK-T01..T14 + CP 回归）、backend 5/5、engine-core 84/84。
- 状态声明：RC-P1-01 在本仓库台账中保持「BLOCKED→整改完成待复审」，未自称 VERIFIED。Windows 路径仍为 O_EXCL 降级回退（显式标注），LockFileEx 为 [WIN] 待办——请裁决该降级是否可接受为 P2 前的已知限制。

## 单元 B：M3 World Builder 实施报告

实现范围（全部消费 M1 地形接口、走 M0 命令管线，无直写权威状态）：
- 组件：Road / River / Bridge / Building / WaterBody。
- world-plan：道路剖面（坡度限制 26%）、河流水位（低于最低岸、高于河床）、桥面高度与桥墩、城镇规划（主街+两侧建筑，坡度/转角/重叠约束，种子确定性）。
- world-audit 空间质量检测器：BUILDING_FLOATING/BURIED/UNEVEN_PAD/OVERLAP、DOOR_BLOCKED、ROAD_STEEP(>38%)/PIERCE/TILT、RIVER_OVERFLOW/UPHILL/DRY、BRIDGE_END_FLOATING/BURIED、BRIDGE_BURIED（排除 4m 引道区）、BRIDGE_PIER_BURIED、LAKE_OVERFLOW、OBJECT_FLOATING/BURIED、VEGETATION_IN_BUILDING；每项含对象ID/类型/严重度/世界坐标/关联对象/检测依据/修复建议；OBB SAT 重叠检测。
- 命令：world.buildRoad（flattenPath）、buildRiver（carveChannel+计算水位）、buildLake（flattenBasin+岸线水位）、buildBridge（引道整平+桥台垫）、placeBuilding（整平垫+地基深度）、generateTown。全部 DETERMINISTIC、terrainRegion 足迹、可 Undo/恢复。
- 地形原语修复：flattenPath 重写（密采样剖面+坡度限制+段内插值）、carveChannel 重写（平滑单调河床+U 形断面+通顺强制）、flattenRect 分数边界 bug（原静默无效）。
- 渲染：world-mesh（道路贴地带+0.07、河流水面带、湖面盘、桥面+栏杆+落地桥墩、建筑地基/墙/双坡或平顶/门/窗）；桥面静态碰撞体；建筑盒碰撞。
- 编辑器：「世界」面板（道路/河流/桥/湖路径工具，视口点选收集、城镇生成、审计列表+一键修复）、视口点击接线（工具激活时禁用轨道控制）。

测试证据：
- WB-T01 道路坡度/横剖面；T02 河流两岸+河床单调下降；T03 桥端/桥墩落地；T04 斜坡建筑地基；T05 城镇确定性+审计干净；T06 审计检出注入悬空/重叠/植被入屋（含证据字段）；T07 修复后复检干净；T08 序列化往返审计一致；T09=IT-02（地形抬升→审计标记道路→重建→干净）；T10 湖泊岸线。10/10。
- WB-P01：球体静置桥面（physics 8/8）。
- e2e-world PASS（真实后端+Core Host+编辑器 store）：地形→城镇（6 建筑）+河流+桥+路→审计 0 问题→component.set 注入悬空建筑→审计检出 BUILDING_FLOATING（含 evidence+fix）→删除+重放修复→审计干净→Undo×2 恢复错误→Redo×2 恢复修复→检查点→关闭→重开哈希一致（revision 12）。
- 视觉证据：docs/evidence/m3/world-overview.png、world-bridge.png、world-town.png（真实编辑器，SwiftShader，318 entities，52–58 fps；桥跨河、桥墩落地、城镇房屋沿街、道路贴地）。
- 全量回归：engine-core 84、terrain 15、asset-pipeline 19、physics 8、runtime 11、renderer 12、core-host 22、backend 5；e2e-editor/assets/materials/terrain/world + IT-01 全 PASS；编辑器 typecheck 通过。

已知限制（诚实标注）：建筑为程序化盒体（M16 资产库后替换）；道路纯色无贴图；桥无拱形/缆索；地形色彩偏淡（M1 遗留调色 TD-008）；M1 非阻塞债务 TD-004..007 未清（混合 LOD 接缝等）。

## 待审查问题

1. RC-P1-01：整改证据是否足以解除 BLOCKED？Windows O_EXCL 降级是否可作为 P2 前已知限制接受？
2. M3：实现与验收门（审查 #2 Decision D 十项）是否满足？有无遗漏的空间失败模式？
3. M6：可否按 M31/M6 边界推进？Player 外壳独立性与存档隔离的验收设计有无补充要求？
4. P2 前还缺哪些证据？

Muse 状态声明：M3 在台账标 VERIFIED（本地证据）；RC-P1-01 保持 BLOCKED 待本审查裁决；P2 仍为硬检查点，未越过。
