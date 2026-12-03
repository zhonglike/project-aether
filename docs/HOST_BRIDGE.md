# HOST_BRIDGE.md — 主机桥与远程（M10/M12，P0 定版）

## 1. 目标

让 Aether 能在权限控制下操作：本机、WSL、SSH 远程主机（Linux/Windows）、授权 Host Agent。不同主机路径严格区分，任务状态与结果回传。

## 2. 传输方式

- **SSH**：Windows OpenSSH / Linux SSH；远程文件管理、远程构建、远程任务、远程资产处理、文件传输（断点续传+哈希校验）、主机识别、设备授权。
- **Host Agent（可选）**：装在目标主机的小型代理，提供结构化工具接口（文件/进程/工具调用），经设备授权配对；比裸 SSH 更适合 Windows 桌面类操作（M21）。
- **WSL**：发行版检测、路径映射（Windows↔Linux）、Linux 工具发现、WSL 终端、文件桥接、项目运行、依赖安装辅助、进程管理。

## 3. 路径纪律

统一文件标识 `aether://<host>/<root>/<path>`；每主机保存自己的工具路径绑定（M38）；UI 与日志始终显示主机归属；禁止把 A 主机路径当 B 主机路径用。

## 4. 本项目语境

开发机是 Linux VM；用户的 Windows PC（12 代 i5 + Iris Xe，有 Blender/WorkBuddy 等）是主要远程目标：高级渲染真机验收、Windows 构建、桌面自动化、WSL 验证都经 Host Bridge 在用户 PC 完成。连接需用户授权配对（设备授权流程），未授权前相关模块标注 PARTIALLY VERIFIED（接口与本机回环验证，远程真机待配对）。

## 5. 安全

设备授权（配对码/密钥）、传输加密（SSH 本身）、任务级权限检查、审计日志、远程任务可取消、结果回传校验哈希。远程执行不绕过权限系统。
