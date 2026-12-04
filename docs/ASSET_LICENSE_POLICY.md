# ASSET_LICENSE_POLICY.md — 资产许可策略（P0 定版）

## 1. 许可记录（每资产必填）

Provider、Original URL、Asset ID、Creator、License Name、License URL、Attribution Text、Download Timestamp、File Hash、Modification History、Commercial Usage Status、Redistribution Status、Verification Status（verified / unverified / conflicted）。

许可快照：下载时保存许可文本/页面快照引用；Provider 条款变更不回溯改写已记录许可，但提示用户复核。

## 2. 商用状态判定

| 状态 | 判定 | 菜单 |
|---|---|---|
| commercial | 许可证明确允许商业用途（CC0/CC BY/CC BY-SA/明确商用许可） | 可商用菜单（附义务清单） |
| non-commercial | 明确禁止商业用途（NC 系列/仅个人/仅非商用教育） | 不可商用菜单 |
| unverified | 信息缺失、冲突、无法验证 | 待核验筛选；不进商业构建 |

义务清单字段：需署名、需附许可证文本、ShareAlike、可修改、可再分发、可嵌入商业游戏、其他限制。CC BY 的署名与 CC BY-SA 的相同方式共享义务必须在导出时生成署名文件（ATTRIBUTIONS）。

## 3. AI 生成资产

不假设 AI 生成内容自动无版权限制，也不假设 Provider 输出政策自动授予无限制商用权。生成资产记录 Provider、模型、生成时间、Provider 条款版本与商用状态判定依据；条款不明时标 unverified。

## 4. 构建扫描

- 商业发布构建：扫描全部引用资产；non-commercial 或 unverified 出现即阻止构建，列出资产与原因；用户处理（替换资产/取得授权并更新记录/改非商业构建）后重扫。
- 非商业构建：允许，但导出报告列明所用资产许可。
- 署名生成：自动生成 ATTRIBUTIONS 文件（作者、许可、链接）随构建打包。

## 5. 人工核验流程

待核验资产提供：查看来源页、录入许可信息（名称/链接/证据）、判定商用状态、核验人（用户）与时间。核验动作写审计日志。不提供「一键全标可商用」。

## 6. 依赖许可

本项目自身的第三方依赖（Three.js MIT、Rapier Apache-2.0、React MIT、FastAPI MIT 等）在 M0 建立依赖清单（名称/版本/用途/许可/来源），商用分发前复核（10.12）。
