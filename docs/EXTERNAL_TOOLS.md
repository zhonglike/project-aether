# EXTERNAL_TOOLS.md — 外部工具集成（M38，P0 定版）

## 1. 工具注册表与路径绑定

External Tool Manager：手动绑定路径、自动检测安装、可执行文件检测、安装目录、版本检测、多版本管理、Portable 应用、环境变量、启动参数、Working Directory、文件关联、启动测试、路径重新验证、启用/禁用、自定义工具注册。不假设软件装在标准目录。不同主机（本地/WSL/SSH/远程）独立保存路径。

## 2. 能力分级（每工具如实标注）

已验证支持 / 部分支持 / 仅能启动 / 仅文件交换 / 暂不支持。集成方式按软件实际能力选：CLI、Python API、Plugin API、MCP/Agent Tool、Desktop GUI Automation、File-Based、Import/Export。不虚构外部软件 API。

## 3. 首批工具

| 工具 | 集成 | 本机状态（P0 实测） |
|---|---|---|
| Blender | CLI + Python（headless 渲染/模型处理/UV/材质/GLB·FBX·OBJ·STL 导入导出） | 未安装；M38 阶段尝试安装（apt 源此前不可达，需实测）；备选：用户 PC Blender 经 Host Bridge |
| Blockbench | 文件交换 + 可用接口检测（.bbmodel 导入导出、尺寸/纹理/结构检查） | Web 版可用；桌面版在用户 PC |
| FFmpeg | CLI（音频/视频处理、缩略图） | ✅ 8.1.2 已装 |
| Git / GitHub CLI | CLI | ✅ git 2.43.0 |
| Python / Node.js / CMake | 环境管理（M23） | ✅ Python 3.12.3 / Node 24 |
| MagicaVoxel 等体素工具 | 文件交换（VOX） | 后期 |
| Maya/3ds Max/C4D/ZBrush/Houdini/Substance/Unity/Unreal/Godot/RPG Maker/Tiled/Audacity/REAPER/FL/LMMS/VS/VSCode/Krita/GIMP/Photoshop 等 | 注册表预置条目；按用户实际安装逐个检测与分级 | 多在用户 Windows PC，经 Host Bridge 验证 |

## 4. 资产管线衔接

AI 生成模型 → Aether 验证 → Blender/Blockbench 处理 → 导出 → Aether 导入 → 再次验证 → 版本登记。不静默覆盖原始模型；处理产物是新版本。

## 5. 安全

工具调用经 Permission System；路径绑定不等于无限权限；敏感操作审批；管理员操作走 UAC Broker（Windows，用户 PC 侧）；沙箱默认不能访问宿主机真实应用。

## 6. 验收（M38）

手动绑定 Blender、自动检测、取版本、启动、打开 .blend、执行授权 Python 任务、导出 GLB、导入 Aether；绑定 Blockbench、打开 .bbmodel、验证导入导出；无效路径检测；同工具多版本；远程主机路径；权限审批；沙箱隔离；原始资产不被破坏。逐项以实际环境为准，本机不可验的标注待用户 PC 验证。
