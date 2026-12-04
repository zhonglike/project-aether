# MOD 接口最小定版（M9，配置级扩展）

状态：M9 定版（2026-12-04）。范围：**仅配置级扩展点**——MOD 是数据（manifest + settings + 实体模板），不执行任何代码。完整插件 SDK（代码插件、生命周期、API/UI 扩展）属 M27（Phase 6），不在本定版范围。

## Manifest 格式

```json
{
  "id": "my-mod",
  "name": "My Mod",
  "version": "1.0.0",
  "description": "可选说明",
  "settings": { "runtime": { "walkSpeed": 8 }, "difficulty": "hard" },
  "templates": [
    { "name": "Turret", "components": { "MeshRenderer": { "primitive": "cylinder", "material": "stone" } } }
  ]
}
```

- `id`：slug（`[a-z0-9][a-z0-9-_]*`），场景内唯一；重复安装被拒（先卸载）。
- `version`：`x.y.z`。
- `settings`：任意 JSON 对象，存入 `settings.mods.<id>.settings`，经 `mod.setSetting` 修改。
- `templates`：实体模板（组件集，安装时经组件注册表校验）；`mod.instantiateTemplate` 在 MOD 启用时实例化为普通实体。

## 扩展点（当前真实消费方）

1. **运行时参数**：启用 MOD 的 `settings.runtime` 按安装顺序合并进玩家配置（`playerConfigFromScene`：walkSpeed/sprintMultiplier/eyeHeight/thirdPersonDistance），游戏运行时真实读取。
2. **实体模板**：编辑器一键实例化（走命令管线，可撤销）。
3. **设置命名空间**：`settings.mods.<id>.settings.*` 供未来模块按约定读取（键名自理，冲突自负）。

## 命令（全部经 M0 Command Pipeline，能力 scene.edit）

| 命令 | 语义 |
|---|---|
| `mod.install` | 校验 manifest 后安装（enabled=true） |
| `mod.setEnabled` | 启用/停用（停用后模板不可实例化、运行时参数不合并） |
| `mod.setSetting` | 写 MOD 设置键 |
| `mod.uninstall` | 移除 MOD（已实例化实体保留） |
| `mod.instantiateTemplate` | 从模板创建实体（MOD 须启用） |

## 边界

- 无代码执行、无文件系统访问、无网络；MOD 数据随场景序列化/WAL 持久化，Undo/Redo 一致。
- 未知 manifest 字段：安装时仅保留 id/name/version/description/settings/templates（其余丢弃，避免伪扩展）。
- M27 将在此基础上做代码插件 SDK；本定版的 settings/templates 形态保持兼容。
