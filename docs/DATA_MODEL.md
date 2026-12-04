# DATA_MODEL.md — 数据模型与规范格式（P0 定版）

## 1. 项目目录结构

```
<project>/
  project.aether.json        项目清单（格式版本、引擎版本、设置、入口场景）
  scenes/*.scene.json        场景（规范格式，见 §3）
  assets/
    originals/               原始资产（永不静默覆盖）
    processed/               管线处理产物（优化/转换/LOD）
    thumbnails/              缩略图缓存（可删，非用户资产）
  scripts/                   游戏脚本（TS/可视化脚本导出）
  .aether/
    db.sqlite                项目元数据库（资产索引、许可、任务、快照索引）
    snapshots/               项目快照（M18）
    cache/                   可清理缓存（清理不得删用户资产）
  build/                     构建输出（M8）
```

项目可整体打包迁移（11.17）：清单记录格式版本、引擎版本、插件依赖、资产依赖、外部工具依赖、Provider 依赖、构建配置；打包永不包含密钥。

## 2. 标识体系

- **项目 ID / 场景 ID / 资产 ID / 实体 ID / 任务 ID**：UUIDv4，创建时生成，终身稳定。
- **资产内容哈希**：SHA-256，用于去重、完整性校验、构建缓存键。
- **统一文件资源标识**（M0 预留、M22 落地）：`aether://<host>/<root>/<path>` 形式区分本地/WSL/远程，禁止裸路径跨主机混用。
- **组件类型 ID**：字符串注册名（如 `core.transform`、`render.mesh`、`physics.rigidbody`），插件组件带命名空间。

## 3. 规范场景格式（scene.json，formatVersion: 1）

```jsonc
{
  "formatVersion": 1,
  "sceneId": "uuid",
  "name": "Main",
  "entities": [
    {
      "id": "uuid",
      "name": "Player",
      "parent": null,               // 父实体 id 或 null
      "components": {
        "core.transform": { "position": [0,1,0], "rotation": [0,0,0,1], "scale": [1,1,1] },
        "render.mesh":    { "assetId": "uuid", "materialId": "uuid", "castShadow": true },
        "physics.rigidbody": { "type": "dynamic", "mass": 1 },
        "game.playerController": { "speed": 5, "jumpForce": 6 }
      },
      "tags": ["player"],
      "layer": 0
    }
  ],
  "environment": { "sky": {...}, "fog": {...}, "ambient": {...} },
  "settings": { "gravity": [0,-9.81,0] }
}
```

规则：
- 组件数据必须是 JSON 可序列化值；二进制引用一律走 assetId。
- 未知组件/未知字段往返保留（向前兼容）；加载时校验并报告问题，不静默丢弃。
- 格式升级走迁移函数链（v1→v2…），迁移前备份，迁移后验证，失败可回滚（10.8）。
- 运行时状态（物理速度、AI 记忆等）不进场景文件；存档是独立格式（save.json，含场景状态快照 + 游戏状态）。

## 4. ECS 模型（engine-core）

- **Entity**：uint32 运行时 ID ↔ UUID 持久 ID 双映射。
- **Component**：注册表定义 schema（字段、类型、默认值、编辑器元数据）；存储为按类型分列的 Map/typed array。
- **System**：纯函数式迭代查询（query: with/without 组件集）；固定步长模拟与渲染帧分离。
- **Hierarchy**：`core.parent` 组件构成树；世界变换由系统自顶向下计算并缓存脏标记。
- **Command**：所有编辑操作是可序列化命令（CreateEntity/SetComponent/Reparent/…），带逆操作，支撑 Undo/Redo、AI 审计、快照 Diff、网络同步。

## 5. 资产元数据（DB + 资产旁路文件）

每资产一条记录：assetId、名称、类型（model/texture/material/audio/hdri/animation/script/prefab/terrain）、原始文件路径+哈希、处理产物路径、来源（provider/originalUrl/creator）、许可记录（见 ASSET_LICENSE_POLICY.md）、依赖（纹理/材质/动画引用）、统计（面数/纹理尺寸/骨骼/动画列表）、版本、导入时间、修改历史、商用状态（commercial / non-commercial / unverified）。

## 6. 任务模型（M0 预留、M19/11.11 落地）

task：id、projectId、描述、类型、状态（NOT_STARTED/IN_PROGRESS/BLOCKED/IMPLEMENTED/TESTING/VERIFIED/FAILED/DEFERRED/CANCELLED）、优先级、依赖、执行者（provider/agent）、所需权限、重试计数、日志、输出、验证状态、起止时间。持久化于 SQLite；应用重启不丢队列；恢复时先查状态再决定是否续跑，不盲目重跑已完成操作。

## 7. 快照模型（M0 接口、M18 落地）

snapshot：id、projectId、时间、触发原因（manual/pre-risky-op/auto）、包含范围（场景/资产/DB/配置）、文件清单+哈希、父快照。恢复前展示 Diff；恢复后验证完整性；不覆盖快照之后新建的资产（按 ID 合并保留）。

## 8. 权限模型（M0 接口、PART 3 落地）

permissionRequest：id、来源（user/agent/tool）、设备、操作、影响范围、等级（low/medium/high/admin）、状态（pending/approved/denied/timeout）、审计引用。auditLog：append-only，记录每次工具调用与审批结果（脱敏）。

## 9. 数据库（SQLite）

表：projects、scenes、assets、licenses、asset_dependencies、tasks、snapshots、permissions、audit_log、providers、provider_usage、tools（外部工具绑定）、knowledge（项目知识，M24）、settings。Schema 版本化 + 迁移脚本；迁移前自动备份 DB 文件。
