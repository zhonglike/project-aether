# ASSET_LIBRARY.md — 统一资产库与开放资产中心（M16，P0 定版）

## 1. 两个独立主菜单（硬性要求）

资产库 UI 必须有两个明显、独立的主菜单，各自可独立搜索/筛选/排序/收藏，不许用小标签代替：

- **菜单 A：可商用资产** — 许可证明确允许商业用途（CC0、CC BY、CC BY-SA、允许商用的自定义许可等），但每资产显示实际义务（署名/附许可证/ShareAlike/可否修改/可否再分发/可否嵌入商业游戏）。
- **菜单 B：不可商用资产** — CC BY-NC 系列、仅个人/非商用教育等；明确标记「禁止用于商业游戏和商业发布，除非获得额外授权」。
- **待核验（License Unverified）** — 授权信息缺失/冲突/不可验证：不默认进可商用、不直接标不可商用；独立筛选可见；不允许自动进入商业发布构建；提供查来源、人工核验、补录许可证入口。用户合法取得额外授权后可更新记录，但不许简单勾选绕过核验。

## 2. 资产来源（Provider 适配器，逐个验证后接入）

优先顺序与 P0 已知事实（接入时逐项实测 API 与条款，记录于此）：

| 来源 | 内容 | 许可要点 | 接入方式 |
|---|---|---|---|
| Poly Haven | 3D 模型/HDRI/PBR 材质 | CC0 | 官方 API（独立 User-Agent、显示来源、遵守 API 条款；API 条款与资产许可分开记录） |
| ambientCG | PBR 材质/HDRI/纹理 | 逐资产核对（多为 CC0） | 官方 API/站点 |
| Kenney | 游戏素材包（3D/UI/音频） | 逐包核对（多为 CC0） | 站点下载 |
| Quaternius | 角色/建筑/载具/动画 | 逐包核对 | 站点下载 |
| Khronos glTF Sample Assets | glTF 示例模型 | 逐资产核对（多为 CC BY 等） | GitHub 仓库 |
| Smithsonian Open Access | 历史/扫描资产 | 区分开放藏品与第三方受限 | 官方 API |
| NASA 3D Resources | 航天模型 | 逐项核对 | 站点 |
| OpenGameArt | 游戏素材 | 逐项核对（许可混合） | 站点/API |
| Sketchfab | 模型搜索/预览 | 逐模型核对；只下载实际允许下载的 | 官方 API（需认证；不抓取受限链接） |
| Wikimedia Commons | 图片/3D | 逐文件核对 | API |
| BlenderKit | 模型/材质 | 逐项核对；免费与付费区分 | API |

原则：逐资产验证许可；网站有大量 CC0 不代表站内全部内容 CC0。

## 3. 统一搜索

- 中文/英文/自然语言/关键词搜索；自动翻译（中→英查询扩展）；多 Provider 并行查询，单 Provider 失效不拖垮全搜索（结果标注来源状态）。
- 筛选：类别、格式、许可证、商用状态、面数、纹理分辨率、PBR、骨骼、动画、低多边形/写实、大小、来源。
- 排序：相关性、可商用优先（商业用途时）、大小、面数。
- 类别：Characters/Animals/Creatures/Buildings/Architecture/Furniture/Vehicles/Weapons/Props/Nature/Trees/Rocks/Terrain/Vegetation/Environment/Historical/Industrial/Voxel/Low-poly/High-poly/Materials/Textures/HDRIs/Animations。

## 4. 结果展示与预览

每资产：缩略图、名称、描述、作者、来源、许可证+链接、商用状态、署名要求、格式、大小、面数、纹理/骨骼/动画信息、下载状态、官方页面链接。
3D 预览：旋转/缩放/平移、线框、材质/纹理预览、动画预览、HDRI 预览；优先 GLB 预览；不为预览无条件下载完整高清模型（用 Provider 预览资产或降采样）。

## 5. 下载与导入流程

Search → Preview → License Check → Download → Integrity Check（哈希）→ Extract → Validate → Optimize → Import → Register（走 M2 管线）。处理 .bin/纹理/材质/动画依赖与 Asset Pack Manifest。保留原始下载与许可快照。

## 6. AI 资产助手

自然语言需求（「找适合恐怖游戏的废弃医院」）→ 理解 → 多库查询 → 返回带许可证的结果 → 商业用途时优先可商用 → 显示缺失依赖 → 推荐配套材质/道具 → 一键导入。骨骼/动画类需求必须查实际元数据，不凭缩略图判断。

## 7. 库组织与离线

分类：Built-in / Open / Imported / AI Generated / External Tool / Project / User Collections。支持收藏、标签、搜索历史、最近导入、版本、依赖、批量导入导出、重复与丢失检测、资源替换。
离线：本地搜索、元数据与缩略图缓存、下载恢复/断点续传、缓存管理、离线导入、本地索引；清缓存不删用户资产。

## 8. 构建期许可扫描

商业构建前自动扫描全部资产：出现不可商用或待核验资源时阻止并显示原因与资产清单（见 ASSET_LICENSE_POLICY.md）。
