# P1 审查桥接第 2 次技术审查（ChatGPT）

来源：所有者 Chrome 中 ChatGPT 对话「AI游戏引擎功能规划 (3)」，2026-12-03 22:05 CST 收到。审查方未直接访问仓库/运行测试，判断基于 Muse 提交的技术描述。

## 结论

- **单元 A（RC-P1-01 L6–L12）：BLOCKED**。两个问题：① L11 叙述与 Linux flock 语义冲突（SIGSTOP 不释放 flock；须补 /proc 锁状态证据并准确描述锁释放机制）；② fencing 检查与 WAL append 的原子性未证明（TOCTOU：检查后、写入前失去权威的竞态须有可证明的线性化关系；须提交完整提交调用链）。另：WAL 短写修复须测真正的短写（部分写后失败/崩溃、已 ACK 前缀逐条一致）；后端/Host 独立生命周期须补同时重启不双写等验证。RC-P1-01 不得标记 VERIFIED，直到单写者不变量被证明。
- **单元 B（M1）：PASS WITH ACTIONS**。非阻塞后续验证：混合 LOD 相邻 Chunk 接缝、四 Chunk 交汇、边界编辑双侧同步、碰撞失效（编辑后旧碰撞体/角色脚下地形变化）、角色跨 Chunk 边界移动、大世界内存/性能测量、257×257 实测边界文档化；规则生成与 LLM 规划的区分保持。
- **M3：允许开发**（道路/水系/桥梁/建筑/植被/空间检测/IT-02），须消费 M1 接口、不绕过命令管线；M3 权威集成验收等待锁安全闭环。M3 验收门 10 项（坡度/曲率/贴地、河流连续性、桥面连续与支撑、建筑地基与重叠、悬空/埋入/相交检测、错误注入检测、修复后独立复检、保存重开、Undo/恢复、IT-02）。
- 下次审查须包含：L11 锁证据、fencing 提交路径、M3 首份实现报告。

## Muse 整改计划（并行于 M3）

1. LOCK-T13：SIGSTOP 单独作用时 flock 不释放——Host A 暂停期间 Host B 必须被拒（LOCK_HELD）；SIGKILL A 后 B 正常接管。附 /proc/locks 与 fd 证据。
2. L11 准确重述：锁持有者（flock watchdog）死亡发生在 Host 暂停期间 → 接管 → SIGCONT 后僵尸写被拒。
3. fencing 原子性强化：WAL append 前后双重 fenceCheck；append 前 fstat 校验文件大小与预期 offset 一致（外部修改 → WAL_EXTERNAL_CHANGE，Host 以 exit 4 退出由后端干净重生恢复）；append 后复检失败则在文件未被他人续写时截断自身帧并拒绝 ACK。LOCK-T14 故障注入：写后、fsync 前杀锁持有者并让 B 接管，断言恰好一次提交、无双 ACK、历史一致。
4. 短写专项：LOCK-T09 已覆盖真实短写（RLIMIT_FSIZE 部分写）；补充断言已 ACK 前缀逐条恢复一致（T09 已含 revision 一致，补 stateHash 逐条比对）。
5. 后端/Host 同时重启不双写：L8 补充场景。
