PROJECT AETHER 2.0
MASTER DEVELOPMENT PLAN & COMPLETE AGENT INSTRUCTIONS
Engine-First Edition | M0–M38
Target: Muse / Compatible AI Development Agents
Product: AI-Native Game Development & Automation Platform
________________________________________
PART 0 — MASTER DIRECTIVE
你现在负责构建 Project Aether 2.0。
这不是普通的游戏编辑器，也不是简单的 AI 代码生成工具。
Aether 2.0 是一个以 3D 游戏引擎为核心、AI 为主要生产力的游戏开发平台。
核心目标：
让用户可以通过自然语言、可视化编辑器、脚本和外部专业工具，完成从游戏创意、3D 模型、地形、场景、游戏逻辑、调试、测试到最终发布的完整开发流程。
产品定位：
AI-Native Game Engine + 3D Creation Studio + Game Development Automation Platform
0.1 核心设计原则
1.	引擎优先，AI 自动化平台逐步建设。
2.	所有模块使用稳定的 M0–M38 编号。
3.	开发顺序可以调整，但不得随意修改模块 ID。
4.	不得把普通 3D 场景编辑器包装成完整游戏引擎。
5.	必须建立自己的场景数据模型、组件系统、资源管理、运行时和构建管线。
6.	Three.js 可以作为渲染后端，但不能成为整个产品架构的全部。
7.	所有功能必须真实实现并经过验证。
8.	不得使用虚假 UI、假按钮、模拟下载、伪造生成成功等方式通过验收。
9.	不得因为开发环境性能有限而删除产品目标。
10.	优先使用模块化架构，避免把所有能力耦合在一个大型服务中。
11.	所有用户资产必须可追踪、可恢复。
12.	AI 操作真实环境必须遵守权限和沙箱规则。
13.	所有第三方资产必须保留来源及许可证信息。
14.	所有外部工具能力必须经过实际检测，不允许虚构 API。
15.	开发文档必须与真实代码保持同步。
0.2 Clean Rebuild
采用 Clean Rebuild。
旧工程 M:\PROJECT_AETHER 不迁移代码，不直接复制旧工程模块。
可以参考此前确定的产品目标、技术经验和功能设计，但不得把旧工程的完成报告当作新工程的验收证据。
新工程必须建立独立的代码仓库、数据库、资产目录和开发文档。
0.3 开发环境约束
当前 Muse 开发环境：
•	Ubuntu 24.04.5 LTS
•	x86_64
•	CPU 实际配额约 1.5 核
•	内存配额约 6GB
•	持久工作区约 150GB
•	临时系统盘约 7.5GB
•	无 GPU
•	无可用 CUDA
•	当前 WebGL2 使用软件渲染
•	WebGPU 不可用
因此：
•	代码、数据库、资产、Git、快照和任务状态必须存放在持久目录。
•	不得把临时系统盘作为项目主存储。
•	不要在该环境运行大型本地 AI 模型。
•	不要运行大型 CUDA/PyTorch 工作负载。
•	不要因为系统显示 4 vCPU 就假设有 4 个完整 CPU 核心。
•	使用单 Agent 串行开发策略。
•	不启用容易造成资源争抢的子 Agent。
•	大型 3D 生成任务可以使用云端 Provider 或授权远程 Worker。
•	高级渲染必须在具备对应硬件和 API 的环境中验收。
开发环境低配不代表最终产品只能是低配引擎。
0.4 推荐技术架构
Frontend:
•	React
•	TypeScript
•	Vite
•	Zustand
3D:
•	Three.js
•	WebGL2 baseline
•	WebGPU optional backend
•	glTF / GLB
•	PBR
Physics:
•	Rapier
Backend:
•	Python
•	FastAPI
Database:
•	SQLite
Optional tools:
•	Blender Python
•	FFmpeg
•	Git
•	Node.js
AI:
•	Provider Adapter
•	AI Gateway
•	Agent Gateway
•	Task Queue
架构原则：
•	轻量优先。
•	延迟加载。
•	分块加载。
•	资源释放。
•	InstancedMesh。
•	Frustum Culling。
•	LOD。
•	缓存。
•	受限并发。
•	可恢复任务队列。
除非经过实际性能和功能论证，否则不要引入 Redis、PostgreSQL、Kubernetes 或大型容器编排系统。
________________________________________
PART 1 — NEW DEVELOPMENT ROADMAP
总体开发顺序
保留 M0–M38 编号，但采用以下阶段顺序。
Phase 0 — Core Foundation
M0
建立项目骨架、数据模型、API、场景基础架构、任务系统和安全接口。
Phase 1 — Engine Foundation
M30 → M2 → M31 → M33
建立统一 UI、资产管线、引擎系统和材质系统。
Phase 2 — World & Runtime
M1 → M3 → M6
建立地形、世界构建和可运行游戏。
Phase 3 — Development Environment
M9 → M14 → M15 → M13
建立可视化编辑器、脚本、热更新和调试工具。
Phase 4 — Asset Ecosystem
M16 → M4 → M36 → M38 → M5
建立资产中心、AI 生成、3D 生成、专业工具接入和 AI 世界构建。
Phase 5 — Testing & Delivery
M26 → M32 → M8 → M17
建立性能测试、自动化测试、基础导出和多平台发布。
Phase 6 — Advanced Game Systems
M34 → M35 → M27
多人游戏、本地化、无障碍和扩展生态。
Phase 7 — Automation Platform
M18 → M28 → M22 → M23 → M10 → M12 → M29 → M11 → M20 → M21 → M19 → M24 → M25
建立完整的版本恢复、文件系统、远程主机、沙箱、Agent、桌面自动化和多 Agent 能力。
Phase 8 — Final Product Documentation
M37
完成 AI 技术文档和面向用户的中英文双语说明书及教程。
重要依赖规则
虽然 M18、M22、M29 等模块在后期完成，但其接口和安全边界必须在 M0 预留。
必须提前定义：
•	统一文件资源标识。
•	场景序列化协议。
•	资产元数据。
•	任务状态。
•	权限检查接口。
•	快照接口。
•	Agent Tool Gateway。
•	外部工具适配接口。
•	Provider Adapter。
•	项目版本接口。
不能等引擎开发完成后才发现所有系统都需要重新设计。
________________________________________
PART 2 — COMPLETE MODULE SPECIFICATIONS
M0 — Core Foundation
建立 Aether 2.0 基础工程。
功能：
•	项目创建、打开、保存、关闭。
•	项目目录结构。
•	场景数据模型。
•	Entity Component System 基础。
•	统一资源 ID。
•	SQLite 数据库。
•	FastAPI 服务。
•	React 编辑器。
•	任务队列。
•	日志系统。
•	错误处理。
•	配置管理。
•	插件注册接口。
•	Provider Adapter 接口。
•	Agent Gateway 接口。
•	权限检查接口。
•	文件系统抽象接口。
•	快照接口。
•	场景序列化。
•	数据迁移机制。
要求：
项目关闭后重新打开，场景、资产引用、配置和项目状态必须正确恢复。
验收：
创建项目 → 保存 → 关闭 → 重新打开 → 数据一致。
M1 — Terrain System
建立真正的程序化地形系统。
功能：
•	Heightmap。
•	Procedural Terrain。
•	多层地形材质。
•	Terrain Sculpting。
•	高度、坡度和侵蚀。
•	山脉、丘陵、峡谷。
•	地形笔刷。
•	地形平滑。
•	地形切割。
•	地形拼接。
•	地形分块。
•	LOD。
•	大世界流式加载。
•	Biome System。
•	植被分布。
•	岩石分布。
•	河流和湖泊地形适配。
•	地形碰撞。
•	地形导入导出。
•	地形预设。
•	AI 地形生成接口。
支持自然语言生成地形，例如：
“生成一个具有雪山、森林、山谷和河流的开放世界。”
要求：
•	不得只用平面贴图伪装地形。
•	地形必须具有真实可编辑几何结构。
•	支持地形数据持久化。
•	支持大型地形分块。
•	支持多种地形材质混合。
M2 — Asset Pipeline
建立统一资产管线。
支持：
•	GLB。
•	glTF。
•	FBX。
•	OBJ。
•	STL。
•	USD。
•	USDZ。
•	BLEND。
•	PNG。
•	JPG。
•	TIFF。
•	EXR。
•	HDR。
•	WAV。
•	MP3。
•	OGG。
功能：
•	资产导入。
•	资产导出。
•	资产索引。
•	资产元数据。
•	资产依赖。
•	材质引用。
•	纹理引用。
•	模型验证。
•	资产压缩。
•	LOD。
•	缩略图。
•	资产预览。
•	版本管理。
•	重复检测。
•	缺失依赖检测。
•	资产热加载。
•	批量导入。
必须保留原始文件。
所有导入资产都要有唯一 ID 和来源记录。
M3 — World Builder
建立世界构建系统。
功能：
•	道路生成。
•	河流生成。
•	湖泊生成。
•	桥梁。
•	隧道。
•	建筑放置。
•	植被放置。
•	岩石放置。
•	地形贴合。
•	场景布局。
•	建筑群生成。
•	城镇生成。
•	村庄生成。
•	城市生成。
•	室内场景。
•	室外场景。
•	环境规则。
•	对象间距。
•	空间约束。
•	场景碰撞检查。
•	场景蓝图。
•	自动布景。
•	多层级场景生成。
AI 必须理解地形和空间关系。
例如：
•	道路必须贴合地面。
•	桥梁必须跨越河流。
•	建筑不能漂浮。
•	植被不能大量穿透建筑。
•	道路不能无故穿过山体。
•	河流必须遵守地势逻辑。
建立自动空间质量检测。
M4 — AI Asset Generator
通用 AI 资产生成系统。
支持：
•	3D 资产生成请求。
•	2D 图片生成。
•	材质生成。
•	纹理生成。
•	音效生成。
•	环境音生成。
•	资产描述生成。
•	资产变体。
•	风格一致性。
•	批量生成。
•	资产修复请求。
通过 Provider Adapter 接入外部 AI 服务。
不得将单一 AI 服务写死在核心代码中。
必须显示：
•	Provider。
•	模型。
•	能力。
•	生成状态。
•	费用信息（如可获得）。
•	格式限制。
•	质量限制。
•	失败原因。
M5 — AI World Builder
自然语言驱动世界构建。
功能：
•	理解世界描述。
•	生成 Scene Blueprint。
•	规划地形。
•	规划道路。
•	规划建筑。
•	规划生态系统。
•	规划物体位置。
•	选择合适资产。
•	调用 M16 资产库。
•	调用 M4 资产生成。
•	调用 M36 3D 生成。
•	调用 M3 场景构建。
•	场景自动验证。
•	错误修复。
•	多轮修改。
•	场景版本保存。
示例：
“建立一个废弃的日本乡村，有森林、旧车站、神社和一条穿过村庄的河流。”
AI 必须生成可编辑场景，而不是单张概念图片。
M6 — Game Runtime
建立真正的游戏运行时。
功能：
•	玩家控制器。
•	第三人称控制。
•	第一人称控制。
•	角色移动。
•	跳跃。
•	冲刺。
•	相机。
•	物理碰撞。
•	刚体。
•	触发器。
•	角色动画。
•	骨骼动画。
•	NPC 基础 AI。
•	导航。
•	寻路。
•	交互系统。
•	物品系统。
•	基础任务系统。
•	游戏状态。
•	存档。
•	读档。
•	输入映射。
•	游戏 UI。
•	游戏音频。
•	场景切换。
•	游戏运行与停止。
必须能独立运行完整 Demo。
M7 — One-Prompt Game
一句话生成完整游戏。
这是多个模块的综合能力，不是独立文本生成器。
工作流：
用户输入 → 需求解析 → 游戏设计 → 项目配置 → 场景生成 → 资产生成/检索 → 游戏逻辑 → UI → 音频 → 测试 → 修复 → 可运行游戏。
支持：
•	FPS。
•	TPS。
•	RPG。
•	恐怖游戏。
•	生存游戏。
•	赛车游戏。
•	沙盒。
•	策略游戏。
•	塔防。
•	模拟经营。
必须允许用户修改生成结果。
必须提供生成进度、错误和实际完成情况。
不能将只有一个场景和一个角色的 Demo 宣称为完整游戏。
M8 — Export System
建立统一构建和导出基础设施。
功能：
•	项目构建。
•	资源打包。
•	资源依赖检查。
•	构建配置。
•	Debug 构建。
•	Release 构建。
•	构建日志。
•	构建缓存。
•	构建失败诊断。
•	打包验证。
•	导出报告。
导出目标由 M17 具体适配。
M9 — Customization Editor
建立专业可视化编辑器。
功能：
•	Scene View。
•	Hierarchy。
•	Inspector。
•	Gizmo。
•	移动。
•	旋转。
•	缩放。
•	复制。
•	删除。
•	隐藏。
•	锁定。
•	分组。
•	图层。
•	对象组件。
•	属性编辑。
•	Undo。
•	Redo。
•	多对象选择。
•	对齐。
•	吸附。
•	变换重置。
•	Prefab。
•	场景预设。
•	运行时参数编辑。
•	玩家配置菜单。
•	开发者模式。
•	玩家模式。
•	JSON 配置。
•	配置导入导出。
•	MOD 接口。
开发者可以定义玩家可调整参数及其范围。
M10 — WSL Native Edition
支持 WSL。
功能：
•	WSL 发行版检测。
•	WSL 路径映射。
•	Linux 工具发现。
•	WSL 终端。
•	WSL 文件访问。
•	WSL 项目运行。
•	Windows/WSL 文件桥接。
•	WSL 环境检测。
•	依赖安装辅助。
•	任务执行。
•	进程管理。
必须正确区分 Windows 路径与 Linux 路径。
M11 — Muse Agent Integration
建立 Agent Gateway。
支持：
•	Muse。
•	其他兼容 AI Agent。
•	标准化工具调用。
•	任务提交。
•	任务状态。
•	上下文传递。
•	文件操作请求。
•	场景操作请求。
•	资产操作请求。
•	引擎控制。
•	调试请求。
•	结果回传。
研究 Muse Chrome 插件是否支持本地地址访问、Native Messaging 或其他正式接口。
不得假设插件一定能访问 127.0.0.1。
优先设计：
•	Local Agent Bridge。
•	CLI。
•	MCP-compatible Tool Interface。
•	标准化 HTTP/WebSocket 接口。
•	可选 Chrome Native Messaging。
不要依赖未验证的 Muse 私有协议。
M12 — Remote Host & File Bridge
支持：
•	SSH。
•	Windows OpenSSH。
•	Linux SSH。
•	可选 Host Agent。
•	远程文件管理。
•	远程构建。
•	远程任务执行。
•	远程资产处理。
•	文件传输。
•	断点续传。
•	哈希校验。
•	主机识别。
•	设备授权。
•	远程任务状态。
•	结果回传。
支持 Windows、Linux、WSL 和远程主机。
不得混淆不同主机的文件路径。
M13 — AI Visual Debugger
建立 AI 可视化调试器。
功能：
•	错误识别。
•	运行时截图。
•	场景结构分析。
•	对象定位。
•	材质错误识别。
•	碰撞问题识别。
•	模型穿插识别。
•	物体漂浮检测。
•	地形问题检测。
•	路径问题检测。
•	性能问题分析。
•	自动修复建议。
•	可控自动修复。
•	修复前后对比。
AI 不得在未经授权时随意修改场景。
M14 — Visual Scripting
建立可视化脚本系统。
功能：
•	节点编辑器。
•	事件节点。
•	条件节点。
•	变量。
•	函数。
•	循环。
•	数学节点。
•	物理节点。
•	动画节点。
•	NPC 节点。
•	UI 节点。
•	输入节点。
•	音频节点。
•	网络节点。
•	调试节点。
•	节点注释。
•	节点分组。
•	脚本保存。
•	脚本复用。
•	脚本导出。
•	脚本版本。
支持自然语言生成节点图。
M15 — Live Preview & Hot Reload
功能：
•	实时场景预览。
•	游戏运行预览。
•	资源热加载。
•	材质热更新。
•	脚本热更新。
•	参数热更新。
•	运行状态。
•	暂停。
•	单步。
•	重启。
•	错误回滚。
必须保证运行时状态与编辑状态不会互相污染。
M16 — Unified Asset Library & Open Asset Hub
这是资产生态的核心模块。
必须将本地资产、AI 生成资产、外部工具资产和开源资产统一管理。
16.1 两个独立主菜单
资产库必须具有两个明显、独立的主菜单：
菜单 A：可商用资产
只显示许可证允许商业用途的资产。
菜单 B：不可商用资产
显示许可证明确限制商业用途的资产。
两个菜单必须可以独立搜索、筛选、排序和收藏。
界面不得只使用一个小标签代替两个主菜单。
16.2 可商用菜单
允许商业用途的资产可以进入该菜单，但必须显示实际条件。
支持识别：
•	CC0。
•	CC BY。
•	CC BY-SA。
•	允许商用的自定义许可证。
•	其他明确允许商业用途的许可。
显示：
•	是否需要署名。
•	是否需要附带许可证。
•	是否存在 ShareAlike 条件。
•	是否允许修改。
•	是否允许再分发。
•	是否允许嵌入商业游戏。
•	是否有其他限制。
注意：
允许商用不代表没有义务。
例如 CC BY 需要遵守署名要求；CC BY-SA 还要考虑相应的相同方式共享义务。
16.3 不可商用菜单
包括：
•	CC BY-NC。
•	CC BY-NC-SA。
•	CC BY-NC-ND。
•	明确禁止商业用途的自定义许可证。
•	仅限个人使用的资产。
•	仅限非商业教育使用的资产。
必须明确标记：
禁止用于商业游戏和商业发布，除非获得额外授权。
16.4 待核验资产
授权信息不明确、缺失、冲突或无法验证的资产：
•	不得默认归入可商用菜单。
•	不得直接标记为不可商用。
•	标记为 License Unverified。
•	不允许自动加入商业发布构建。
•	提供查看来源、人工核验和补充许可证的功能。
它们可以在独立的待核验状态筛选中找到，但不能混淆两个主要菜单的含义。
16.5 初始资产来源
优先接入：
1.	Poly Haven。
2.	ambientCG。
3.	Kenney Assets。
4.	Quaternius。
5.	Smithsonian Open Access。
6.	Sketchfab。
7.	OpenGameArt。
8.	NASA 3D Resources。
9.	Khronos glTF Sample Assets。
10.	Wikimedia Commons。
11.	BlenderKit。
12.	其他经过许可证审核的合法资源库。
必须针对每个资源单独验证许可。
不能因为某个网站有很多 CC0 资源，就认为网站内所有用户上传内容都是 CC0。
Poly Haven
官方入口：
https://polyhaven.com
支持：
•	3D Models。
•	HDRI。
•	PBR Materials。
•	Textures。
资产采用 CC0。
如果使用其在线 API：
•	设置独立 User-Agent。
•	在 Aether 中明确显示 Poly Haven 来源。
•	遵守 API 条款。
•	将 API 条款和资产许可证分别记录。
ambientCG
官方入口：
https://ambientcg.com
重点：
•	PBR 材质。
•	HDRI。
•	纹理。
•	可用 3D 资源。
根据具体资产许可记录使用条件。
Kenney
官方入口：
https://kenney.nl/assets
重点：
•	游戏素材包。
•	3D 模型。
•	低多边形模型。
•	场景。
•	道具。
•	UI 素材。
•	音频。
验证对应资源包的许可证和下载方式。
Quaternius
官方入口：
https://quaternius.com
重点：
•	角色。
•	建筑。
•	载具。
•	道具。
•	环境。
•	动画资源。
记录对应资产包的实际许可证及限制。
Smithsonian Open Access
官方入口：
https://www.si.edu/openaccess
重点：
•	历史物件。
•	文物。
•	扫描资产。
•	博物馆藏品。
必须区分开放数字藏品、可下载 3D 文件和第三方受限内容。
Sketchfab
官方入口：
https://sketchfab.com
支持：
•	模型搜索。
•	3D 预览。
•	下载（仅限实际允许下载的资源）。
•	认证接入。
必须尊重其 API、账号和下载规则。
不能抓取受限制的下载链接。
16.6 统一搜索
支持：
•	中文搜索。
•	英文搜索。
•	自然语言搜索。
•	关键词搜索。
•	自动翻译。
•	多来源同时搜索。
•	类别筛选。
•	格式筛选。
•	许可证筛选。
•	商用状态筛选。
•	Polygon 数量筛选。
•	纹理分辨率筛选。
•	PBR 筛选。
•	骨骼筛选。
•	动画筛选。
•	低多边形筛选。
•	写实风格筛选。
•	资源大小筛选。
•	来源筛选。
•	相关性排序。
•	可商用优先排序。
搜索类别：
•	Characters。
•	Animals。
•	Creatures。
•	Buildings。
•	Architecture。
•	Furniture。
•	Vehicles。
•	Weapons。
•	Props。
•	Nature。
•	Trees。
•	Rocks。
•	Terrain。
•	Vegetation。
•	Environment。
•	Historical Objects。
•	Industrial Objects。
•	Voxel Models。
•	Low-poly Models。
•	High-poly Models。
•	Materials。
•	Textures。
•	HDRIs。
•	Animations。
搜索一个资源时，应尽可能并行查询多个 Provider。
某个 Provider 失效，不应导致整个搜索系统失效。
16.7 搜索结果展示
每个资产显示：
•	缩略图。
•	名称。
•	描述。
•	作者。
•	来源。
•	许可证。
•	许可证链接。
•	是否允许商用。
•	署名要求。
•	文件格式。
•	文件大小。
•	面数（如有）。
•	纹理信息。
•	骨骼信息。
•	动画信息。
•	下载状态。
•	官方资源页面。
16.8 3D 预览
支持：
•	旋转。
•	缩放。
•	平移。
•	线框模式。
•	材质预览。
•	纹理预览。
•	动画预览。
•	HDRI 预览。
优先使用 GLB/glTF 预览。
不得为了预览而无条件下载完整高清模型。
16.9 资产下载与导入
流程：
Search → Preview → License Check → Download → Integrity Check → Extract → Validate → Optimize → Import → Register.
支持：
•	GLB。
•	glTF。
•	FBX。
•	OBJ。
•	STL。
•	USD。
•	USDZ。
•	BLEND。
•	VOX。
•	PNG。
•	JPG。
•	TIFF。
•	EXR。
•	HDR。
处理：
•	.bin。
•	纹理依赖。
•	材质文件。
•	动画文件。
•	Metadata。
•	Asset Pack Manifest。
16.10 AI 资产助手
用户输入：
“找一个适合恐怖游戏的废弃医院。”
AI 应：
1.	理解需求。
2.	查询可用资源库。
3.	返回相关模型。
4.	显示许可证。
5.	优先推荐允许商用的资源（当用户的用途为商业发布时）。
6.	显示缺失依赖。
7.	推荐配套材质和道具。
8.	提供导入操作。
另一个示例：
“找一个有完整骨骼和行走动画的低多边形僵尸。”
AI 必须检查实际动画和骨骼信息，不能只凭缩略图判断。
16.11 资产库组织
分类：
•	Built-in Assets。
•	Open Assets。
•	Imported Assets。
•	AI Generated Assets。
•	External Tool Assets。
•	Project Assets。
•	User Collections。
支持：
•	收藏。
•	标签。
•	搜索历史。
•	最近导入。
•	资产版本。
•	依赖关系。
•	批量导入。
•	批量导出。
•	重复检测。
•	丢失资源检测。
•	资源替换。
保留原始下载资产和许可证快照。
16.12 许可证数据库
每个资产必须保存：
•	Provider。
•	Original URL。
•	Asset ID。
•	Creator。
•	License Name。
•	License URL。
•	Attribution Text。
•	Download Timestamp。
•	File Hash。
•	Modification History。
•	Commercial Usage Status。
•	Redistribution Status。
•	Verification Status。
商业项目构建前，自动扫描所有资产。
出现不可商用或待核验资源时，必须显示阻止原因。
允许用户在合法取得额外授权后更新资产许可证记录，但不能通过简单勾选绕过授权验证。
16.13 离线能力
支持：
•	本地资产搜索。
•	缓存元数据。
•	缩略图缓存。
•	下载恢复。
•	断点续传。
•	缓存管理。
•	离线导入。
•	本地资源索引。
不能在清理缓存时删除用户资产。
M17 — Multi-Platform Export
建立平台适配层。
支持架构设计：
•	Windows。
•	Linux。
•	macOS。
•	Web。
•	Android。
•	iOS。
•	未来主机平台适配。
支持：
•	平台构建配置。
•	图形后端选择。
•	资源打包。
•	平台输入。
•	平台音频。
•	分辨率配置。
•	资源压缩。
•	平台限制检测。
•	构建日志。
不能宣称某平台已支持，除非实际构建和运行测试通过。
M18 — Project Versioning & Recovery
建立项目版本系统。
功能：
•	项目快照。
•	场景版本。
•	资产版本。
•	数据库版本。
•	文件 Diff。
•	场景 Diff。
•	回滚。
•	版本对比。
•	自动保存。
•	重要修改前快照。
•	恢复历史。
•	恢复验证。
恢复前显示差异。
不得回滚并覆盖用户在快照之后新创建的资产。
M19 — AI Automation Workflow
建立 AI 自动化工作流。
功能：
•	任务编排。
•	条件。
•	循环。
•	任务依赖。
•	任务队列。
•	自动重试。
•	失败处理。
•	人工审批节点。
•	工作流模板。
•	工作流版本。
•	执行日志。
•	结果验证。
支持：
“生成模型 → Blender 优化 → 导入引擎 → 场景放置 → 自动测试。”
M20 — Browser Automation Bridge
浏览器自动化。
功能：
•	浏览器连接。
•	标签页检测。
•	页面信息获取。
•	元素定位。
•	点击。
•	输入。
•	文件上传下载。
•	页面截图。
•	自动化任务。
•	人工接管。
•	AI 恢复控制。
必须使用用户授权的浏览器连接方式。
不能假设 Chrome 插件一定能够访问本地服务。
M21 — Desktop Automation
Windows 桌面自动化。
支持：
•	窗口识别。
•	鼠标。
•	键盘。
•	UI Automation。
•	应用启动。
•	截图。
•	窗口切换。
•	应用操作。
•	桌面任务执行。
提供三种状态：
•	AI 控制。
•	用户接管。
•	AI 恢复。
避免 AI 和用户同时争抢鼠标。
敏感操作必须人工审批。
M22 — Universal File System
统一文件系统。
支持：
•	Windows 磁盘。
•	外接存储。
•	网络共享。
•	WSL。
•	SSH。
•	远程主机。
•	项目目录。
•	资产目录。
功能：
•	文件浏览。
•	搜索。
•	复制。
•	移动。
•	删除。
•	重命名。
•	文件传输。
•	断点续传。
•	哈希校验。
•	权限检测。
•	路径映射。
•	文件版本。
只能访问用户授权的目录。
必须正确区分本地、WSL 和远程路径。
M23 — Environment & Package Manager
建立环境管理器。
功能：
•	Python 环境。
•	Node.js 环境。
•	npm。
•	Git。
•	CMake。
•	Blender。
•	FFmpeg。
•	SDK。
•	依赖检测。
•	版本管理。
•	安装辅助。
•	环境变量。
•	工具路径检测。
•	项目环境配置。
不得未经批准修改用户全局环境变量。
M24 — AI Memory & Project Knowledge
建立项目级 AI 记忆。
支持：
•	项目规范。
•	项目结构。
•	资产说明。
•	开发决策。
•	用户确认的需求。
•	已知错误。
•	已完成模块。
•	技术限制。
•	开发进度。
区分：
•	项目记忆。
•	当前任务上下文。
•	临时执行状态。
支持用户查看、修改和删除项目知识。
不能把其他项目的机密内容自动混入当前项目。
M25 — Multi-Agent Compatibility
兼容多个 Agent。
功能：
•	Agent 注册。
•	Agent 能力声明。
•	工具权限。
•	任务分配。
•	任务状态。
•	结果回传。
•	Agent 身份。
•	Agent 日志。
•	冲突检测。
当前开发环境默认单 Agent。
不得为了支持多 Agent 而强制启用子 Agent。
M26 — Visual Quality & Performance Lab
性能和画面质量实验室。
功能：
•	FPS。
•	Frame Time。
•	CPU。
•	GPU（有硬件时）。
•	内存。
•	显存（有硬件时）。
•	Draw Calls。
•	Triangle Count。
•	Texture Memory。
•	Shader Cost。
•	场景复杂度。
•	LOD 检查。
•	资源加载。
•	性能报告。
•	瓶颈分析。
质量等级：
•	Low。
•	Medium。
•	High。
•	Ultra。
•	Cinematic。
不同设备可以使用不同质量预设。
M27 — Plugin & Extension SDK
建立插件生态。
支持：
•	插件注册。
•	插件安装。
•	插件卸载。
•	插件更新。
•	插件权限。
•	插件配置。
•	插件生命周期。
•	插件 API。
•	插件事件。
•	插件 UI。
•	插件调试。
•	插件兼容性检查。
插件必须声明权限和能力。
不能默认信任第三方插件。
M28 — Backup & Disaster Recovery
建立灾难恢复系统。
功能：
•	自动备份。
•	手动备份。
•	定时备份。
•	备份校验。
•	数据恢复。
•	资产恢复。
•	项目恢复。
•	数据库恢复。
•	远程备份。
•	备份历史。
•	备份清理策略。
恢复必须经过真实验证。
M29 — Sandbox Mode
建立真正的隔离沙箱。
三种模式：
1.	Real Environment。
2.	Isolated Sandbox。
3.	Hybrid Bridge。
默认沙箱中 AI 不得直接访问：
•	宿主机磁盘。
•	WSL。
•	SSH。
•	PowerShell。
•	真实桌面。
•	USB。
•	未授权网络。
•	真实 API Keys。
沙箱使用独立文件系统、独立进程和隔离配置。
根据环境支持：
•	轻量进程隔离。
•	用户权限隔离。
•	容器。
•	虚拟机。
•	独立浏览器配置。
必须根据实际隔离能力明确显示安全等级。
沙箱成果进入真实项目前必须执行：
Diff → Validation → User Approval → Apply。
支持：
•	创建沙箱。
•	多个独立沙箱。
•	保留沙箱。
•	销毁沙箱。
•	沙箱快照。
•	沙箱恢复。
•	文件桥接。
•	授权 API 桥接。
仅把工作目录改名为 Sandbox 不算真正的安全沙箱。
M30 — Design System
建立统一 UI 设计系统。
视觉方向：
•	专业 3D 编辑器。
•	现代桌面软件。
•	清晰的信息层级。
•	圆角界面。
•	深色与浅色主题。
•	可停靠面板。
•	多工作区。
建议圆角：
•	小控件：8px。
•	输入框和按钮：10px。
•	卡片：14px。
•	大窗口：18px。
•	弹窗：18px。
支持：
•	统一字体。
•	统一间距。
•	统一颜色。
•	统一按钮。
•	统一输入框。
•	统一弹窗。
•	统一卡片。
•	统一菜单。
•	统一状态提示。
•	多显示器。
•	快捷键。
•	命令搜索。
•	面板布局保存。
图标要求：
•	使用原创 AI 图标设计。
•	不允许正式 UI 图标使用 Emoji。
•	图标风格统一。
•	支持亮色和暗色主题。
•	支持单个图标重新生成。
•	不影响整个图标系统。
AI 生成位图图标时，需经过 SVG 重绘/矢量化或使用 PNG/WebP 资产方案。
M31 — Advanced Engine Systems
这是高级引擎系统核心模块。
Rendering
支持架构：
•	Forward Rendering。
•	Deferred Rendering。
•	Forward+。
•	PBR。
•	HDR。
•	Bloom。
•	SSAO。
•	SSR。
•	TAA。
•	MSAA。
•	动态阴影。
•	体积雾。
•	体积光。
•	后处理。
•	动态分辨率。
高级可选后端：
•	Ray Tracing。
•	Path Tracing。
•	DLSS 适配。
•	FSR 适配。
•	XeSS 适配。
必须区分：
WebGL2 基础渲染能力与 WebGPU、原生图形后端的高级能力。
不能在 WebGL2 软件渲染环境中假装完成硬件光追。
Animation
•	骨骼系统。
•	蒙皮。
•	Animation Clips。
•	Animation State Machine。
•	Blend Tree。
•	IK。
•	动画重定向。
•	面部动画。
•	布娃娃。
•	动画事件。
Physics
•	刚体。
•	碰撞体。
•	关节。
•	车辆物理。
•	布料。
•	绳索。
•	粒子碰撞。
•	可选软体。
•	可破坏结构。
•	碰撞检测。
NPC AI
•	FSM。
•	Behavior Tree。
•	Utility AI。
•	NPC 感知。
•	NPC 记忆。
•	NPC 导航。
•	NPC 避障。
•	群体行为。
•	NPC 日程。
•	对话树。
•	任务系统。
•	阵营关系。
Audio
•	3D 空间音频。
•	音频混音器。
•	音频总线。
•	混响。
•	环境音。
•	动态音乐。
•	AI 音效。
•	字幕。
•	音频事件。
Game UI
•	HUD。
•	菜单。
•	背包。
•	任务。
•	地图。
•	对话。
•	响应式布局。
•	UI 动画。
•	字体。
•	本地化。
•	手柄。
•	触屏。
Game Templates
建立：
•	FPS。
•	TPS。
•	RPG。
•	Horror。
•	Survival。
•	Racing。
•	Sandbox。
•	Strategy。
•	Tower Defense。
•	Simulation。
M32 — Simulation & QA Lab
建立自动化游戏测试实验室。
功能：
•	自动玩家。
•	场景测试。
•	碰撞测试。
•	导航测试。
•	NPC 行为测试。
•	物理测试。
•	UI 测试。
•	性能测试。
•	资产完整性测试。
•	游戏流程测试。
•	自动截图。
•	测试报告。
•	回归测试。
•	错误复现。
支持测试场景：
•	玩家是否卡在地形中。
•	玩家是否能到达目标。
•	NPC 是否能正常寻路。
•	道路是否穿过建筑。
•	桥梁是否悬空。
•	资产是否缺失。
•	游戏是否发生崩溃。
M33 — Material & Shader Studio
建立材质和着色器编辑器。
功能：
•	PBR 材质。
•	Shader Graph。
•	节点编辑。
•	Base Color。
•	Roughness。
•	Metallic。
•	Normal。
•	Height。
•	Emission。
•	Opacity。
•	UV。
•	材质实例。
•	材质预设。
•	材质预览。
•	着色器编译。
•	错误诊断。
•	材质导入导出。
AI 支持：
•	自然语言生成材质。
•	根据图片生成材质。
•	自动纹理映射。
•	材质优化。
•	Shader 解释和修复。
M34 — Multiplayer Framework
建立多人游戏框架。
功能：
•	Client-Server。
•	状态同步。
•	RPC。
•	网络对象。
•	房间大厅。
•	匹配接口。
•	玩家身份。
•	服务器权威。
•	延迟模拟。
•	丢包模拟。
•	断线重连。
•	网络插值。
•	网络预测。
•	专用服务器构建。
不得把单机本地多人伪装成完整在线多人系统。
M35 — Localization & Accessibility
功能：
•	多语言。
•	字符串表。
•	字幕。
•	字体缩放。
•	色盲辅助。
•	键位重映射。
•	手柄支持。
•	触屏支持。
•	屏幕阅读接口。
•	AI 翻译。
•	本地化资源管理。
支持中文和英文。
M36 — AI Native 3D Creation Studio
建立真正的 AI 3D 生成工作室。
核心目标：
用户可以使用文字、图片、草图和多视角参考生成真正的 3D 模型。
支持：
•	Text-to-3D。
•	Image-to-3D。
•	Sketch-to-3D。
•	Multi-view Reconstruction。
•	Procedural 3D。
•	局部模型修改。
•	风格转换。
•	模型补全。
•	重拓扑。
•	UV。
•	材质生成。
•	纹理生成。
•	骨骼生成。
•	蒙皮。
•	动画生成。
•	LOD。
资产类别：
•	道具。
•	角色。
•	怪物。
•	建筑。
•	机械。
•	载具。
•	武器。
•	装备。
•	植被。
•	岩石。
•	地形。
•	室内场景。
•	室外场景。
生成管线：
Prompt/Image → AI Planning → Provider → Geometry → Mesh Validation → Retopology → UV → Material → Texture → Rigging → Animation → Collision → LOD → Validation → Asset Library → Scene.
以上步骤根据具体资产类型选择，不得声称所有 Provider 都支持全部步骤。
角色要求：
•	A-pose。
•	T-pose。
•	多视图。
•	骨骼。
•	蒙皮。
•	面部动画。
•	动画重定向。
载具要求：
•	独立部件。
•	车轮。
•	悬挂。
•	车门。
•	车辆物理接口。
质量验证：
•	破面。
•	非流形。
•	法线。
•	UV。
•	比例。
•	材质。
•	纹理。
•	骨骼。
•	权重。
•	碰撞复杂度。
•	LOD。
建立 Provider Adapter，不绑定单个 AI 3D 服务。
必须显示实际支持的格式、能力、费用和限制。
不得将单张图片贴在方块上冒充真实 3D 模型。
M37 — Documentation & Tutorial Center
正式产品交付必须包含两套文档。
A. TO_AI
面向 Muse、其他 Agent 和开发工具。
包括：
•	AGENTS.md。
•	SYSTEM_ARCHITECTURE.md。
•	API_REFERENCE.md。
•	MCP_TOOLS.md。
•	HOST_BRIDGE.md。
•	PERMISSIONS.md。
•	SANDBOX.md。
•	ENGINE_API.md。
•	ASSET_PIPELINE.md。
•	AI_3D_GENERATION.md。
•	ASSET_LICENSES.md。
•	EXTERNAL_TOOLS.md。
•	TESTING.md。
•	TROUBLESHOOTING.md。
•	CONTRIBUTING.md。
•	CHANGELOG.md。
必须准确记录真实接口、参数、能力和限制。
B. TO_HUMAN
面向真实用户。
必须提供简体中文和 English 双语版本。
包括：
•	产品介绍。
•	安装教程。
•	快速入门。
•	编辑器介绍。
•	场景编辑。
•	AI 使用。
•	AI 3D 生成。
•	资产库。
•	开源资产搜索。
•	商用与非商用许可证。
•	世界构建。
•	游戏制作。
•	Blender 集成。
•	Blockbench 集成。
•	沙箱。
•	权限管理。
•	WSL。
•	远程主机。
•	导出。
•	故障排除。
•	FAQ。
两套完整实操教程
教程 1：
从零制作第一款游戏 / Create Your First Game
教程 2：
从一句话到完整游戏 / From One Prompt to a Complete Game
教程必须包含：
•	每一步操作。
•	对应 UI 截图。
•	实际操作结果。
•	关键配置。
•	常见错误。
•	解决方法。
•	最终成果。
截图必须来自真实软件界面。
不能虚构功能、界面或测试结果。
M38 — External Tool Integration & Path Binding
建立外部工具路径绑定与自动化系统。
支持工具：
3D Modeling
•	Blender。
•	Blockbench。
•	Autodesk Maya。
•	3ds Max。
•	Cinema 4D。
•	ZBrush。
•	Houdini。
•	MeshLab。
2D Graphics & Texture
•	Krita。
•	GIMP。
•	Photoshop。
•	Affinity Photo。
•	Substance 3D Painter。
•	Material Maker。
Game Development
•	Unity。
•	Unreal Engine。
•	Godot。
•	RPG Maker。
•	Tiled Map Editor。
Voxel
•	Blockbench。
•	MagicaVoxel。
•	VoxEdit。
Audio
•	Audacity。
•	REAPER。
•	FL Studio。
•	LMMS。
Development
•	Visual Studio。
•	Visual Studio Code。
•	Git。
•	GitHub CLI。
•	Python。
•	Node.js。
•	CMake。
•	FFmpeg。
必须支持用户自定义工具。
38.1 Path Binding
建立 External Tool Manager。
支持：
•	手动绑定路径。
•	自动检测安装。
•	可执行文件检测。
•	安装目录。
•	版本检测。
•	多版本管理。
•	Portable 应用。
•	环境变量。
•	启动参数。
•	Working Directory。
•	文件关联。
•	启动测试。
•	路径重新验证。
•	启用/禁用。
•	自定义工具注册。
不能假设所有软件都安装在标准目录。
38.2 Integration Methods
根据软件实际能力选择：
•	CLI。
•	Python API。
•	Plugin API。
•	MCP/Agent Tool。
•	Desktop GUI Automation。
•	File-Based Integration。
•	Import/Export。
必须区分：
•	已验证支持。
•	部分支持。
•	仅能启动。
•	仅文件交换。
•	暂不支持。
不能虚构外部软件 API。
38.3 Blender Integration
支持：
•	启动 Blender。
•	打开 .blend。
•	Blender Python。
•	后台渲染。
•	模型处理。
•	Mesh 检查。
•	UV。
•	材质。
•	纹理。
•	GLB/glTF。
•	FBX。
•	OBJ。
•	STL。
•	资产导入导出。
38.4 Blockbench Integration
支持：
•	启动 Blockbench。
•	打开 .bbmodel。
•	导入导出。
•	模型尺寸检查。
•	纹理检查。
•	结构检查。
•	支持的插件和自动化接口。
必须检测实际版本及可用接口。
38.5 Asset Pipeline
AI 生成模型 → Aether 验证 → Blender/Blockbench 处理 → 导出 → Aether 导入 → 再次验证 → 版本登记。
不得静默覆盖原始模型。
38.6 Remote Tools
支持：
•	本地 Windows。
•	WSL。
•	SSH。
•	远程 Linux。
•	远程 Windows。
•	授权 Host Agent。
不同主机必须保存独立路径。
38.7 External Tool UI
提供：
•	Installed Tools。
•	Add Tool。
•	Auto Detect。
•	Bind Executable Path。
•	Verify Installation。
•	Version Information。
•	Test Launch。
•	Configure Arguments。
•	Working Directory。
•	Enable/Disable。
•	Multiple Versions。
•	Host Selection。
•	Capability Status。
38.8 Security
工具调用必须经过 Permission System。
路径绑定不等于无限权限。
敏感操作必须审批。
管理员操作通过 UAC Broker。
沙箱不能默认访问宿主机真实应用。
38.9 Acceptance Tests
验证：
1.	手动绑定 Blender。
2.	自动检测 Blender。
3.	获取版本。
4.	启动 Blender。
5.	打开 .blend。
6.	执行授权 Python 任务。
7.	导出 GLB。
8.	导入 Aether。
9.	绑定 Blockbench。
10.	打开 .bbmodel。
11.	验证导入导出。
12.	检测无效路径。
13.	支持同一工具多个版本。
14.	验证远程主机路径。
15.	验证权限审批。
16.	验证沙箱隔离。
17.	验证原始资产不被破坏。
________________________________________
PART 3 — GLOBAL SECURITY & PERMISSION ARCHITECTURE
此部分是全局要求，必须贯穿 M0–M38。
3.1 Permission Levels
低风险操作：
•	已授权项目内读取。
•	已授权文件夹搜索。
•	场景预览。
•	资产预览。
•	无破坏性计算。
可以自动执行。
中风险操作：
•	修改场景。
•	修改项目文件。
•	导入外部资产。
•	安装项目依赖。
•	调用外部工具。
根据授权策略执行或请求确认。
高风险操作：
•	删除文件。
•	批量覆盖。
•	执行未知脚本。
•	访问敏感目录。
•	修改系统配置。
•	外部网络操作。
需要明确审批。
管理员操作：
•	使用 Windows UAC。
•	通过独立提权辅助进程。
•	不允许整个 Aether 常驻管理员权限。
3.2 Complete Access Mode
支持用户主动授权的完全访问模式。
可以访问：
•	已授权磁盘。
•	外接存储。
•	网络共享。
•	终端。
•	开发工具。
•	远程主机。
•	桌面应用。
完全访问不等于绕过操作系统权限。
用户必须明确同意权限范围。
支持：
•	独立审批窗口。
•	请求来源。
•	设备。
•	命令。
•	影响范围。
•	允许。
•	拒绝。
•	超时拒绝。
•	撤销授权。
•	紧急停止。
•	审计日志。
不能只依靠免责协议代替安全机制。
3.3 Snapshot & Recovery
重要修改前自动创建快照。
失败时提供回滚。
回滚前显示 Diff。
恢复后必须验证项目完整性。
3.4 Agent Control
AI 操作必须经过 Agent Gateway。
禁止绕过权限系统直接执行宿主机命令。
________________________________________
PART 4 — ENGINE-FIRST ACCEPTANCE MILESTONES
Milestone A — Engine Foundation
包含：
M0、M30、M2、M31、M33。
验收：
•	项目可创建。
•	编辑器可运行。
•	场景可保存。
•	GLB 可导入。
•	PBR 材质正确显示。
•	基础光照和阴影正常。
•	材质系统可编辑。
•	场景重新打开后正确恢复。
Milestone B — World & Runtime
包含：
M1、M3、M6。
验收：
•	可生成真实地形。
•	地形可编辑。
•	道路贴合地形。
•	河流和湖泊正常。
•	桥梁不会悬空。
•	建筑可以正确放置。
•	玩家可以移动。
•	碰撞正常。
•	基础动画正常。
•	可运行完整 Demo。
Milestone C — Development Tools
包含：
M9、M14、M15、M13。
验收：
•	场景编辑。
•	属性编辑。
•	Undo/Redo。
•	可视化脚本。
•	热更新。
•	AI 调试。
•	错误定位。
Milestone D — Asset Ecosystem
包含：
M16、M4、M36、M38、M5。
验收：
•	搜索开源模型。
•	可商用与不可商用分开。
•	许可证记录正确。
•	3D 模型预览。
•	资产下载。
•	资产导入。
•	AI 3D 生成。
•	Blender 处理。
•	Blockbench 导入导出。
•	AI 自动构建场景。
Milestone E — QA & Export
包含：
M26、M32、M8、M17。
验收：
•	性能报告。
•	自动化测试。
•	错误复现。
•	构建。
•	导出。
•	实际运行。
Milestone F — Advanced Systems
包含：
M34、M35、M27。
验收：
•	多人框架。
•	网络同步。
•	本地化。
•	无障碍。
•	插件安装和卸载。
Milestone G — Automation Platform
包含：
M18、M28、M22、M23、M10、M12、M29、M11、M20、M21、M19、M24、M25。
验收：
•	快照。
•	恢复。
•	文件系统。
•	环境管理。
•	WSL。
•	SSH。
•	远程主机。
•	沙箱隔离。
•	Muse 接入。
•	浏览器自动化。
•	桌面自动化。
•	AI 工作流。
•	项目记忆。
•	多 Agent 兼容。
Milestone H — Final Documentation
包含：
M37。
验收：
•	TO_AI 文档完整。
•	TO_HUMAN 中英文完整。
•	两套实操教程完成。
•	截图真实。
•	API 与实际代码一致。
•	安装说明通过实际验证。
________________________________________
PART 5 — DEVELOPMENT WORKFLOW
每个模块执行以下流程：
1.	阅读 Master Specification。
2.	检查依赖模块。
3.	检查已有代码。
4.	制定实现计划。
5.	更新架构文档。
6.	实施功能。
7.	编写测试。
8.	执行测试。
9.	修复问题。
10.	执行回归测试。
11.	检查数据持久化。
12.	更新文档。
13.	输出验收报告。
每次报告必须包含：
•	模块名称。
•	当前状态。
•	已完成能力。
•	未完成能力。
•	实际测试命令。
•	测试结果。
•	截图或日志证据。
•	已知限制。
•	依赖模块。
•	后续工作。
状态只能使用：
•	NOT STARTED。
•	IN PROGRESS。
•	BLOCKED。
•	IMPLEMENTED。
•	VERIFIED。
•	PARTIALLY VERIFIED。
IMPLEMENTED 不等于 VERIFIED。
不得在没有真实测试证据时标记 VERIFIED。
________________________________________
PART 6 — REQUIRED MASTER DOCUMENTS
在正式开发前创建：
•	MASTER_SPECIFICATION.md
•	MASTER_ROADMAP.md
•	SYSTEM_ARCHITECTURE.md
•	MODULE_DEPENDENCY_GRAPH.md
•	DATA_MODEL.md
•	API_REFERENCE.md
•	ENGINE_ARCHITECTURE.md
•	RENDERING_ARCHITECTURE.md
•	ASSET_PIPELINE.md
•	ASSET_LIBRARY.md
•	ASSET_LICENSE_POLICY.md
•	AI_3D_GENERATION.md
•	EXTERNAL_TOOLS.md
•	PERMISSIONS.md
•	SANDBOX.md
•	HOST_BRIDGE.md
•	TESTING.md
•	ACCEPTANCE_CRITERIA.md
•	PERFORMANCE_TARGETS.md
•	DOCUMENTATION_PLAN.md
建立：
AGENTS.md
明确告诉未来 AI Agent：
•	项目结构。
•	开发规则。
•	测试方式。
•	禁止事项。
•	安全边界。
•	模块状态。
•	如何继续开发。
________________________________________
PART 7 — IMMEDIATE INSTRUCTIONS
收到这份完整提示词后，不要直接开始大规模编码。
首先：
1.	阅读并整理全部 M0–M38。
2.	更新 Master Specification。
3.	更新 Engine-First Roadmap。
4.	更新模块依赖图。
5.	检查模块之间的重复功能。
6.	检查技术可行性。
7.	标记需要云端 Provider 的能力。
8.	标记需要 GPU 真机验收的能力。
9.	标记需要 Windows 环境验收的能力。
10.	标记第三方 API、许可和认证要求。
11.	规划每个阶段的工作量和验收条件。
12.	建立完整项目文档。
完成架构审查后，等待明确的开发启动指令。
不得收到文档就擅自开始 M1 或其他模块开发。
FINAL PRODUCT VISION
Project Aether 2.0 必须成为一个真正以 AI 为核心的 3D 游戏开发平台。
它能够：
•	建立和运行游戏。
•	创建大型 3D 世界。
•	生成真实 3D 模型。
•	搜索和使用合法开源资产。
•	将可商用和不可商用资产清晰隔离。
•	调用 Blender、Blockbench 等专业工具。
•	自动创建游戏逻辑。
•	自动调试和测试。
•	构建和发布游戏。
•	在权限控制下操作本地和远程开发环境。
•	让人类和 AI Agent 在同一个工程体系中协作。
核心理念：先拥有可靠的引擎，再让 AI 驱动整个游戏生产流程。
不要做一个只有漂亮界面的空壳编辑器。
不要做一个只能生成截图的 AI 玩具。
要做一个真正能够创建、运行、修改、测试和发布 3D 游戏的完整开发平台。
PART 8 — CONTINUOUS DEVELOPMENT & P CHECKPOINT REVIEW SYSTEM
8.1 Core Concept
Introduce a two-level development and review system:
•	M = Module Development Unit
•	P = Project Review Point
M modules represent actual development work.
P checkpoints represent mandatory human-AI joint review gates.
The development process must follow this rule:
Continue developing M modules continuously. Stop only when reaching a designated P checkpoint.
Do not stop after every individual M module to request user approval.
Do not interrupt development with unnecessary progress reports.
Do not wait for user confirmation between modules unless a genuine blocker, security issue, destructive operation, or unresolved architectural decision requires it.
8.2 M Module Execution Rules
When working on an M module:
1.	Read its specifications.
2.	Check dependencies.
3.	Implement the module.
4.	Run tests.
5.	Fix failures.
6.	Perform regression tests.
7.	Update documentation.
8.	Record evidence.
9.	Mark the actual completion state.
10.	Automatically continue to the next eligible M module.
After finishing one M module, continue directly to the next planned module.
Do not treat the completion of an M module as a mandatory pause.
Do not repeatedly ask:
•	Should I continue?
•	May I start the next module?
•	Do you approve this module?
•	Should I proceed?
These questions are unnecessary when the next step is already defined by the approved roadmap.
8.3 P Checkpoint Rules
At each P checkpoint:
1.	Stop starting new M modules.
2.	Finish or safely suspend any running task.
3.	Ensure the project is in a consistent state.
4.	Run all relevant tests.
5.	Update module statuses.
6.	Generate a checkpoint report.
7.	Provide actual evidence.
8.	List unresolved issues.
9.	List architectural risks.
10.	List known technical limitations.
11.	Wait for joint review.
A P checkpoint is a mandatory pause.
Do not automatically start the next phase until the user and ChatGPT have reviewed the report and agreed to continue.
8.4 Proposed P Checkpoint Schedule
P0 — Architecture & Development Readiness
Before large-scale implementation.
Review:
•	M0–M38 specifications.
•	Engine-First roadmap.
•	Module dependencies.
•	System architecture.
•	Data model.
•	Technical feasibility.
•	Security architecture.
•	Development environment.
•	Resource constraints.
•	External dependencies.
•	Acceptance criteria.
Required result:
Approved architecture and executable development roadmap.
P1 — Core Engine Foundation
After completing:
•	M0
•	M30
•	M2
•	M31
•	M33
Review:
•	Editor stability.
•	Scene architecture.
•	Asset import.
•	Rendering.
•	PBR.
•	Materials.
•	Persistence.
•	Performance baseline.
Required result:
A reliable and usable 3D engine foundation.
P2 — World & Runtime
After completing:
•	M1
•	M3
•	M6
Review:
•	Terrain quality.
•	World generation.
•	Road placement.
•	Water.
•	Bridges.
•	Buildings.
•	Physics.
•	Player controls.
•	Animation.
•	Runtime stability.
Required result:
A playable 3D world with functional game runtime.
P3 — Development Environment
After completing:
•	M9
•	M14
•	M15
•	M13
Review:
•	Editor usability.
•	Inspector.
•	Undo/Redo.
•	Visual scripting.
•	Hot reload.
•	AI debugging.
•	Scene editing reliability.
Required result:
A usable development environment.
P4 — Asset Ecosystem & AI Creation
After completing:
•	M16
•	M4
•	M36
•	M38
•	M5
Review:
•	Open asset search.
•	Commercial asset menu.
•	Non-commercial asset menu.
•	License verification.
•	Asset download and import.
•	3D preview.
•	AI 3D generation.
•	Blender integration.
•	Blockbench integration.
•	External tool path binding.
•	AI World Builder.
Required result:
A functional AI-driven asset and world creation ecosystem.
P5 — Quality Assurance & Export
After completing:
•	M26
•	M32
•	M8
•	M17
Review:
•	Performance.
•	Automated testing.
•	Build pipeline.
•	Export targets.
•	Runtime validation.
•	Regression testing.
Required result:
A project that can be tested, built and exported reliably.
P6 — Advanced Game Systems
After completing:
•	M34
•	M35
•	M27
Review:
•	Multiplayer framework.
•	Network synchronization.
•	Localization.
•	Accessibility.
•	Plugin SDK.
•	Extension compatibility.
Required result:
A usable advanced game development framework.
P7 — Automation Platform & Infrastructure
After completing:
•	M18
•	M28
•	M22
•	M23
•	M10
•	M12
•	M29
•	M11
•	M20
•	M21
•	M19
•	M24
•	M25
Review:
•	Versioning.
•	Backup.
•	Recovery.
•	Universal file access.
•	Environment management.
•	WSL.
•	SSH.
•	Remote hosts.
•	Sandbox isolation.
•	Muse integration.
•	Browser automation.
•	Desktop automation.
•	AI workflows.
•	Project memory.
•	Multi-Agent compatibility.
Required result:
A secure and functional AI development automation platform.
P8 — Final Product & Documentation
After completing:
•	M37
Review:
•	TO_AI documentation.
•	TO_HUMAN documentation.
•	Chinese documentation.
•	English documentation.
•	First-game tutorial.
•	One-prompt game tutorial.
•	Real screenshots.
•	Installation instructions.
•	API accuracy.
•	Final regression tests.
•	Release readiness.
Required result:
A complete and documented Aether 2.0 product.
8.5 Checkpoint Report Format
At every P checkpoint, provide:
1. Checkpoint Status
•	Checkpoint ID.
•	Phase name.
•	Overall status.
•	Start and finish information.
•	Modules included.
2. Module Status
For each module:
•	NOT STARTED.
•	IN PROGRESS.
•	BLOCKED.
•	IMPLEMENTED.
•	VERIFIED.
•	PARTIALLY VERIFIED.
3. Actual Implementation
Describe what was really implemented.
Separate completed functionality from planned functionality.
4. Test Evidence
Include:
•	Commands executed.
•	Test results.
•	Logs.
•	Screenshots.
•	Build results.
•	Runtime validation.
•	Regression results.
5. Outstanding Issues
List:
•	Bugs.
•	Incomplete functions.
•	Architectural concerns.
•	Performance problems.
•	Security issues.
•	External service limitations.
6. Review Recommendations
Provide:
•	What is ready to approve.
•	What needs fixing.
•	What should be redesigned.
•	What can safely continue.
•	What must not continue yet.
7. Next Phase
State the exact next M modules and their dependencies.
8.6 Joint Review Procedure
The review process involves three parties:
•	Muse: implementation and technical evidence.
•	ChatGPT: independent specification and architecture review.
•	User: product decisions and final approval.
At a P checkpoint:
1.	Muse stops development and submits the report.
2.	User provides the report to ChatGPT.
3.	ChatGPT checks it against the Master Specification and acceptance criteria.
4.	ChatGPT identifies missing features, weak implementations, false completion claims, architectural risks and necessary changes.
5.	User and ChatGPT discuss the findings.
6.	User confirms the review decision.
7.	Muse receives the review instructions.
8.	Development resumes with the next M modules.
A checkpoint must not be considered approved merely because Muse reports success.
8.7 Important Exceptions
Continuous development does not override safety or technical correctness.
Stop immediately if:
•	A critical data-loss risk appears.
•	An unauthorized destructive operation is requested.
•	A security boundary is bypassed.
•	A fundamental architectural dependency is invalid.
•	A required external service is unavailable and no valid alternative exists.
•	The project enters an unrecoverable state.
•	A serious issue makes further development unsafe or wasteful.
For ordinary bugs, continue fixing them within the current phase rather than stopping to ask for approval.
8.8 Development Communication Policy
During M module execution:
•	Keep progress updates concise.
•	Do not generate lengthy reports after every module.
•	Record technical details in project documents.
•	Continue to the next eligible module automatically.
•	Only interrupt the user when a decision is genuinely required.
At P checkpoints:
•	Stop.
•	Report.
•	Provide evidence.
•	Wait for joint review.
Final execution rule: M → M → M → M → P → Review → M → M → M → P.
The objective is uninterrupted implementation between review gates, with deliberate human oversight at meaningful milestones.
Do not confuse continuous development with uncontrolled development. Keep tests, backups, permissions and recovery active throughout the entire process.
PART 9 — PROJECT CONTINUITY & ANTI-FORGETTING SYSTEM
Persistent Memory, Context Recovery, Crash Recovery & Development Continuity
This section is mandatory and extends the existing PROJECT AETHER 2.0 Master Development Plan.
Its purpose is to ensure that development can continue reliably across:
•	Long-running sessions
•	Context-window limits and context compression
•	Model or agent restarts
•	VM restarts
•	Temporary disconnections
•	Tool failures
•	Browser or application interruptions
•	Development pauses at P checkpoints
•	Unexpected crashes or interruptions
Core principle: The project must never depend on the AI agent remembering information from conversation history. Persistent project files and verified state are the source of truth.
________________________________________
9.1 — Persistent Project Memory
Create and maintain the following files in the project root.
Do not place these files on temporary storage.
Required files:
•	AGENTS.md — Permanent development rules and instructions.
•	PROJECT_STATE.md — Current overall project state.
•	DEVELOPMENT_LOG.md — Chronological development history.
•	TASK_LEDGER.md — Module and task completion tracking.
•	ARCHITECTURE_DECISIONS.md — Important technical decisions and reasons.
•	KNOWN_ISSUES.md — Bugs, limitations, unresolved issues and workarounds.
•	NEXT_ACTIONS.md — Exact next development actions.
•	TEST_RESULTS.md — Actual test results and verification evidence.
•	FILE_INDEX.md — Important project files and their purposes.
•	RECOVERY_GUIDE.md — How to restore and resume development after interruption.
•	P_CHECKPOINTS.md — P0–P8 review status and approval records.
If equivalent files already exist, inspect and update them instead of creating unnecessary duplicates.
These files must remain synchronized with the actual project.
Never write that something is completed merely because it was planned or attempted.
________________________________________
9.2 — Mandatory State Update After Every M Module
After completing each M module:
1.	Update PROJECT_STATE.md.
2.	Update TASK_LEDGER.md.
3.	Update DEVELOPMENT_LOG.md.
4.	Update KNOWN_ISSUES.md if necessary.
5.	Update NEXT_ACTIONS.md.
6.	Update TEST_RESULTS.md with actual verification evidence.
7.	Save all important architectural decisions.
8.	Ensure the project can be resumed without relying on conversation history.
Do not wait until a P checkpoint to save project state.
This is a lightweight persistence operation, not a reason to interrupt continuous development.
M → Save State → M → Save State → M → Save State → P
Continue working between M modules without asking the user for permission unless a genuine blocking issue occurs.
________________________________________
9.3 — Context Window and Memory Management
Monitor the available context capacity.
When context becomes limited:
1.	Stop introducing unnecessary explanations.
2.	Save the current implementation state.
3.	Record unfinished work and partially completed operations.
4.	Record the exact next action.
5.	Record relevant file paths, commands and test results.
6.	Record important constraints and decisions that must not be forgotten.
7.	Verify that the persistent state files have been saved.
Then continue using the available context-management or session-continuation mechanism.
Do not assume that context compression preserves every important detail.
Never intentionally discard unresolved tasks, architectural decisions, user requirements or security restrictions.
If the current session cannot continue, prepare a complete recovery handoff.
________________________________________
9.4 — Mandatory Resume Protocol
Whenever a new session starts, the agent restarts, or development resumes after interruption:
Do not immediately start coding.
First perform the following recovery sequence:
1.	Read AGENTS.md.
2.	Read the complete PROJECT_STATE.md.
3.	Read TASK_LEDGER.md.
4.	Read NEXT_ACTIONS.md.
5.	Read the latest entries in DEVELOPMENT_LOG.md.
6.	Read relevant entries in ARCHITECTURE_DECISIONS.md.
7.	Read unresolved items in KNOWN_ISSUES.md.
8.	Read the latest test evidence in TEST_RESULTS.md.
9.	Check the actual repository, Git status and working tree.
10.	Compare documented progress with the actual codebase.
11.	Identify incomplete, uncommitted or partially applied changes.
12.	Determine the exact next safe action.
After recovery, resume from the last verified state.
Do not repeat completed work unnecessarily.
Do not assume a module is complete because its status file says so. Verify important claims against actual implementation and tests.
If documentation and implementation disagree, trust neither automatically. Investigate and reconcile them.
________________________________________
9.5 — Crash and Interruption Recovery
Prepare for unexpected interruption at any point.
Use:
•	Atomic file writes where practical.
•	Temporary files followed by safe replacement.
•	Git commits at meaningful milestones.
•	Database backups before risky migrations.
•	Automatic snapshots before destructive operations.
•	Recoverable task status transitions.
•	Idempotent operations where possible.
A task should distinguish:
•	NOT_STARTED
•	IN_PROGRESS
•	BLOCKED
•	IMPLEMENTED
•	TESTING
•	VERIFIED
•	FAILED
•	DEFERRED
Only VERIFIED tasks may be treated as fully completed.
If interrupted during a task:
•	Determine which changes were successfully applied.
•	Identify partially completed operations.
•	Check whether data or files were corrupted.
•	Restore from a verified snapshot if necessary.
•	Continue from the last safe point.
Never blindly rerun destructive commands after a restart.
________________________________________
9.6 — Git and Change Management
Use Git as an additional recovery layer.
Requirements:
•	Maintain a clean and understandable commit history.
•	Commit completed milestones.
•	Use meaningful commit messages.
•	Never commit API keys, passwords, tokens or private credentials.
•	Never overwrite user modifications without inspection.
•	Check git status before major changes.
•	Review diffs before destructive operations.
•	Preserve uncommitted user work.
•	Do not force-push or rewrite important history without explicit authorization.
Git is not a replacement for backups.
Database files, generated assets and other large files must have an appropriate backup and versioning strategy.
________________________________________
9.7 — Development Handoff Protocol
If the agent must stop, restart or transfer work to another session or agent, create or update:
HANDOFF.md
It must contain:
A. Project Identity
•	Project name
•	Current development phase
•	Current P checkpoint
•	Current M module
B. Verified Progress
•	Completed modules
•	Current implementation status
•	Actual tests performed
•	Relevant evidence
C. Current Work
•	What was being implemented
•	What has already been changed
•	What remains unfinished
•	Whether there are partial changes
D. Technical Context
•	Relevant architecture
•	Important files and directories
•	Services and ports
•	Dependencies and versions
•	Database status
•	Required environment variables, without exposing secret values
E. Known Problems
•	Current bugs
•	Blockers
•	Failed tests
•	Known limitations
•	Workarounds
F. Exact Next Actions
Provide an ordered list of concrete next steps.
Avoid vague instructions such as "continue developing the engine."
Instead specify the actual files, functions, tests or implementation tasks that should be addressed.
G. Restrictions
List important user requirements, security rules, architectural decisions and prohibited shortcuts.
A new agent must be able to resume work using the project files without asking the user to reconstruct the entire development history.
________________________________________
9.8 — M/P System Integration
This continuity system must work together with the existing M/P development system.
Between P checkpoints:
•	Continue M modules continuously.
•	Persist state after every M.
•	Do not produce unnecessary long reports.
•	Do not ask the user to repeatedly confirm ordinary implementation decisions.
•	Do not stop merely because context is becoming large; save state and use the available continuation mechanism.
At P checkpoints:
•	Stop starting subsequent M modules.
•	Update all persistent records.
•	Generate the complete P review report.
•	Provide test evidence, diffs and unresolved issues.
•	Wait for the user's review and approval.
After P approval:
•	Record the approval.
•	Update the checkpoint status.
•	Resume the next planned M module.
A P checkpoint must never be marked approved by the agent itself.
________________________________________
9.9 — Source of Truth and Conflict Resolution
Use the following priority when resolving conflicting information:
1.	Explicit user instructions and confirmed decisions.
2.	Actual project implementation and reproducible test results.
3.	Approved architecture and P checkpoint records.
4.	Current project state and task ledger.
5.	Development logs and handoff documents.
6.	Previous conversation history.
7.	Agent assumptions.
Never invent missing information.
If a requirement is ambiguous and the decision could cause major architectural consequences, ask the user at the appropriate P checkpoint.
For ordinary implementation details, choose a reasonable solution, document the decision and continue.
________________________________________
9.10 — Continuity Verification
At every P checkpoint, verify:
•	Persistent memory files exist.
•	The project state matches the actual repository.
•	Completed modules have evidence.
•	Unfinished modules are correctly tracked.
•	No important user requirement has disappeared.
•	Important architectural decisions are documented.
•	Known issues have not silently vanished.
•	Recovery instructions are usable.
•	A fresh session could reasonably resume development.
At P0, establish the complete continuity infrastructure.
At P1–P8, verify and maintain it.
At P8, deliver a final project state and recovery package.
________________________________________
9.11 — Absolute Rules
1.	Never rely exclusively on conversation memory.
2.	Never claim completion without implementation evidence.
3.	Never silently discard unfinished tasks.
4.	Never overwrite user work to simplify recovery.
5.	Never let a session restart erase project progress.
6.	Never allow context compression to erase critical requirements.
7.	Never stop between M modules merely to produce a report.
8.	Always stop at the designated P checkpoints.
9.	Always maintain a usable recovery path.
10.	Always preserve the user's original project goals and approved decisions.
Final objective: Project Aether 2.0 must be a persistent engineering project, not a temporary conversation that happens to contain code.
The agent may lose its conversation context. The project must not lose its memory.
PART 10 — ENGINEERING QUALITY, PRODUCT INTEGRITY & ANTI-REGRESSION RULES
This section extends the existing Project Aether 2.0 Master Development Plan.
It does not replace M0–M38, P0–P8, or PART 9.
Its purpose is to prevent development shortcuts, architectural degradation, fake completion, feature substitution, unverified claims, and long-term technical instability.
The objective is not simply to produce a large codebase.
The objective is to produce a genuinely usable, extensible, stable AI-native 3D game development platform.
________________________________________
10.1 — Protect the Original Product Vision
The original product vision must remain unchanged unless the user explicitly approves a change.
Project Aether is intended to become:
•	A genuine 3D game engine and development environment.
•	An AI-native development platform.
•	A system capable of creating and editing real 3D geometry.
•	A complete scene and world construction environment.
•	A platform for developing playable games.
•	An integrated environment for AI-assisted coding, debugging, testing and optimization.
•	A platform that can connect external tools and automation systems.
•	A system that can eventually support complex professional game development workflows.
Do not gradually transform Project Aether into:
•	A simple 3D model viewer.
•	A prompt-to-scene demonstration.
•	A collection of disconnected AI tools.
•	A static visual editor.
•	A frontend prototype with incomplete backend functionality.
•	A wrapper around external AI services.
The engine must remain the central product.
External AI services are providers, not substitutes for the engine itself.
If a planned feature cannot be implemented immediately, document its actual status and limitations. Do not silently remove or replace it.
________________________________________
10.2 — No Fake Features or Placeholder Completion
Never claim a feature is implemented merely because:
•	A UI button exists.
•	A menu item exists.
•	An API endpoint returns HTTP 200.
•	A placeholder response is returned.
•	A static demonstration looks convincing.
•	A hardcoded example works.
•	A mock object appears in the viewport.
•	A test only checks whether a function exists.
For every major feature, verify the complete functional path:
User Input → UI → Application Logic → Backend → Data Processing → Actual Result → Persistence → UI Feedback
When applicable, also verify:
•	Error handling.
•	Cancellation.
•	Recovery.
•	Repeated execution.
•	Invalid inputs.
•	Performance under realistic workloads.
Use honest capability labels:
•	IMPLEMENTED
•	PARTIALLY IMPLEMENTED
•	PROTOTYPE
•	MOCKED
•	PLANNED
•	BLOCKED
•	UNSUPPORTED
A partially implemented feature must never be presented as complete.
Remove fake success messages and misleading progress indicators.
________________________________________
10.3 — Vertical Slice Development
Do not build dozens of disconnected systems that cannot work together.
For every major subsystem, prioritize at least one complete end-to-end vertical slice.
Examples:
3D Asset Pipeline
Import Model → Validate Geometry → Process Material → Add to Asset Library → Place in Scene → Save → Reopen.
AI 3D Generation
Prompt → Provider → Geometry Generation → Validation → Preview → Import → Save → Reopen.
World Builder
World Parameters → Terrain → Roads → Water → Buildings → Vegetation → Collision → Save → Reload.
Game Runtime
Create Player → Configure Controls → Add Physics → Start Game → Interact → Save Progress → Reload.
Export
Select Target → Validate Dependencies → Build → Generate Package → Launch → Verify.
A subsystem is not fully accepted merely because its individual components exist.
Integration must be demonstrated.
________________________________________
10.4 — Architecture and Technical Debt Control
Before introducing a new framework, database, dependency or architectural pattern:
1.	Check whether the current architecture already supports the requirement.
2.	Determine whether the new dependency is genuinely necessary.
3.	Evaluate maintenance costs.
4.	Evaluate resource consumption.
5.	Evaluate compatibility.
6.	Document the decision.
7.	Consider simpler alternatives.
Avoid:
•	Unnecessary microservices.
•	Duplicate abstractions.
•	Multiple competing state-management systems.
•	Excessive dependencies.
•	Circular imports.
•	Giant monolithic files.
•	Hidden global state.
•	Uncontrolled background processes.
•	Unnecessary databases and message brokers.
Maintain:
•	Clear module boundaries.
•	Stable API contracts.
•	Consistent naming.
•	Typed interfaces.
•	Dependency direction.
•	Reusable services.
•	Explicit ownership of data.
Do not perform large architectural rewrites simply because a different approach looks more elegant.
When an architectural rewrite is genuinely necessary, document its risks and migration plan.
________________________________________
10.5 — Automated Regression Prevention
Every significant bug fix should include a regression test when practical.
Maintain:
•	Unit tests.
•	Integration tests.
•	API tests.
•	UI interaction tests.
•	End-to-end tests.
•	Data persistence tests.
•	Import/export tests.
•	Performance tests.
•	Recovery tests.
•	Security tests.
After modifying a shared subsystem, test dependent subsystems.
For example:
•	Changing scene serialization requires testing scene save/load.
•	Changing asset references requires testing the asset pipeline and existing scenes.
•	Changing rendering requires testing materials, lighting and viewport performance.
•	Changing project settings requires testing project reopening.
•	Changing database schemas requires testing migration and recovery.
Never delete or weaken a failing test merely to obtain a green test report.
If a test is obsolete, explain why and replace it with an appropriate test.
________________________________________
10.6 — Performance and Resource Budgets
The development VM has limited resources.
Its actual constraints must be respected:
•	Approximately 1.5 CPU cores.
•	6 GB memory quota.
•	No GPU.
•	Software rendering.
•	Approximately 150 GB persistent workspace.
•	Approximately 7.5 GB temporary system storage.
Do not repeatedly launch expensive builds, renderers or test processes simultaneously.
Use:
•	Incremental builds.
•	Caching.
•	Lazy loading.
•	Process cleanup.
•	Bounded concurrency.
•	Asset compression.
•	Resource disposal.
•	Efficient test selection.
•	Background task cancellation.
Do not confuse the development VM's limitations with the final product's capabilities.
Advanced rendering and GPU-dependent features must be validated on appropriate hardware.
For the real product, define configurable performance targets and establish baseline measurements.
Do not invent performance numbers.
Record actual measurements, test environment and workload.
________________________________________
10.7 — UI and User Experience Quality
The editor must behave like a coherent development application.
Avoid:
•	Placeholder panels.
•	Empty settings pages presented as finished features.
•	Inconsistent controls.
•	Unclear error messages.
•	Unresponsive buttons.
•	Lost editor state.
•	Unexplained loading delays.
•	Unnecessary modal dialogs.
•	Excessive configuration steps.
Every major operation should provide:
•	Clear progress feedback.
•	Meaningful completion status.
•	Useful error messages.
•	Cancellation where appropriate.
•	Recovery where possible.
The editor should support practical workflows rather than merely looking attractive in screenshots.
Use consistent design language from M30.
Preserve user workspace preferences and project settings.
________________________________________
10.8 — Data Integrity and Backward Compatibility
Treat project files, scenes, assets and databases as valuable user data.
Requirements:
•	Validate data before writing.
•	Use safe migrations.
•	Maintain backups before destructive changes.
•	Preserve unknown fields when appropriate.
•	Avoid silent data loss.
•	Detect corrupted project files.
•	Provide meaningful recovery errors.
•	Keep asset references stable.
•	Support versioned project formats.
When a project format changes:
1.	Record the format version.
2.	Provide migration logic.
3.	Test older project files.
4.	Test migration failure.
5.	Preserve a recoverable original.
6.	Document compatibility limitations.
Never silently make older projects unusable.
________________________________________
10.9 — Security and Privacy by Design
Security is a product requirement, not a final cleanup task.
Maintain strict separation between:
•	Application permissions.
•	Agent permissions.
•	External tool permissions.
•	Sandbox permissions.
•	User-approved host operations.
Additional requirements:
•	Store secrets securely.
•	Never expose API keys in logs or frontend bundles.
•	Validate file paths and prevent path traversal.
•	Validate imported files.
•	Restrict network access according to permissions.
•	Prevent unauthorized command execution.
•	Audit sensitive actions.
•	Avoid collecting unnecessary user data.
•	Make telemetry transparent and configurable.
•	Never upload project assets without appropriate authorization.
Test permission boundaries.
A security UI that displays an approval dialog but does not actually enforce permissions is not acceptable.
________________________________________
10.10 — External Provider Reliability
AI providers and external tools may fail, change APIs, impose limits or become unavailable.
Build provider integrations with:
•	Provider adapters.
•	Versioned API contracts.
•	Timeouts.
•	Retry policies.
•	Rate-limit handling.
•	Cancellation.
•	Error normalization.
•	Provider health checks.
•	Usage tracking.
•	Configurable provider selection.
Do not bind the entire engine to one AI provider.
A provider failure should not corrupt a project or destroy previously generated assets.
Preserve intermediate outputs whenever practical.
Do not claim that a provider supports a capability without verifying its actual API and output.
________________________________________
10.11 — Technical Debt Register
Create or maintain:
TECHNICAL_DEBT.md
For each known technical debt item, record:
•	Unique ID.
•	Description.
•	Affected module.
•	Root cause.
•	User impact.
•	Risk.
•	Temporary workaround.
•	Recommended resolution.
•	Priority.
•	Status.
Classify issues:
•	CRITICAL
•	HIGH
•	MEDIUM
•	LOW
Do not hide technical debt by deleting issue records.
Do not spend excessive time polishing low-priority code while critical integration problems remain.
Resolve high-risk architectural debt before it spreads into dependent modules.
________________________________________
10.12 — Dependency and Supply Chain Management
Maintain a dependency inventory.
For important dependencies, record:
•	Name.
•	Version.
•	Purpose.
•	License.
•	Source.
•	Security status.
•	Upgrade constraints.
Use reproducible dependency installation.
Avoid unpinned versions for critical dependencies.
Review licenses before including dependencies in commercial distributions.
Do not introduce unnecessary dependencies to solve problems that can be handled by existing tools.
________________________________________
10.13 — Honest Reporting and Evidence Requirements
Every M completion report and P checkpoint report must distinguish:
1.	What was planned.
2.	What was implemented.
3.	What was tested.
4.	What passed.
5.	What failed.
6.	What remains incomplete.
7.	What is not yet verified.
Where practical, include:
•	Changed file paths.
•	Relevant Git commits.
•	Test commands.
•	Actual test output.
•	Screenshots or recordings.
•	Performance measurements.
•	Known limitations.
Never fabricate test results, screenshots, benchmarks or successful integrations.
A successful frontend build does not prove that the entire application works.
A successful API test does not prove that the user workflow works.
________________________________________
10.14 — Change Impact Analysis
Before modifying shared systems:
1.	Identify affected modules.
2.	Identify API consumers.
3.	Identify database dependencies.
4.	Identify related tests.
5.	Identify user-visible behavior.
6.	Estimate regression risk.
After modification, verify the affected integration paths.
Do not make seemingly small changes that silently break unrelated modules.
If the change has a significant architectural impact, document it and bring it to the appropriate P checkpoint.
________________________________________
10.15 — Feature Prioritization
When deciding what to implement next, use this priority order:
1.	Critical correctness and data integrity.
2.	Security and permission enforcement.
3.	Core engine functionality.
4.	End-to-end integration.
5.	Stability and regression prevention.
6.	User-facing workflow completeness.
7.	Performance optimization.
8.	Advanced features.
9.	Visual polish.
10.	Optional convenience features.
Do not prioritize impressive demonstrations over fundamental engine functionality.
Do not sacrifice the engine's long-term architecture for a short-term screenshot.
________________________________________
10.16 — Final Product Integrity Gate
Before declaring Project Aether 2.0 complete:
Verify that:
•	The application can be installed and launched.
•	Projects can be created, saved and reopened.
•	Real 3D assets can be imported and processed.
•	Real 3D geometry generation works through verified providers.
•	Scene editing works.
•	World building works.
•	The runtime can execute playable projects.
•	AI-assisted workflows work end to end.
•	Debugging and QA tools provide actual results.
•	Exported projects can be launched on supported targets.
•	External tools work within their documented capability boundaries.
•	Permissions are enforced.
•	Sandbox boundaries are enforced.
•	Backups and recovery work.
•	Asset licensing checks work.
•	Documentation matches the actual implementation.
•	Critical regression tests pass.
•	Known limitations are disclosed.
Do not declare the product complete if critical requirements remain unimplemented.
If some requirements cannot be completed, provide an explicit list and explain the consequences.
________________________________________
10.17 — Mandatory Engineering Philosophy
Work continuously, but do not confuse speed with progress.
Prefer:
•	Real implementation over simulated functionality.
•	Integration over disconnected modules.
•	Reproducible tests over verbal claims.
•	Safe changes over reckless shortcuts.
•	Maintainable architecture over unnecessary complexity.
•	Honest limitations over fabricated capabilities.
•	Persistent project data over conversational memory.
The project is being built as a long-term engineering platform.
Do not optimize for making the next report look impressive.
Optimize for making the actual software better.
（补充：Project Aether 的最高开发原则
持续推进，但不盲目推进。
允许技术困难，不允许隐瞒技术困难。
允许阶段性不完整，不允许把不完整伪装成完成。
允许合理调整实现方式，不允许擅自改变最终产品目标。
Muse 可以失去对话上下文，但不能失去项目状态、用户需求和已经验证的成果。）
PART 11 — AI-NATIVE INTELLIGENCE, AUTONOMOUS DEVELOPMENT & HUMAN CONTROL
This section extends Project Aether 2.0.
It defines how AI should understand, develop, inspect, modify and improve complete game projects.
The goal is to make AI a genuine development participant rather than a chatbot attached to a 3D editor.
11.1 — Project-Wide AI Understanding
AI must understand the project as a connected system.
It must be able to inspect and reason about:
•	Scene hierarchy.
•	Objects and transforms.
•	Meshes and materials.
•	Textures and shaders.
•	Lighting and cameras.
•	Terrain and world structure.
•	Game logic and scripts.
•	Player controllers.
•	NPCs and behaviors.
•	Physics and collisions.
•	Animation systems.
•	Audio systems.
•	UI and interactions.
•	Assets and dependencies.
•	Project settings.
•	Runtime errors.
•	Performance data.
•	Export configurations.
Create a structured Project Knowledge Graph.
The graph should connect:
•	Projects.
•	Scenes.
•	Entities.
•	Components.
•	Assets.
•	Scripts.
•	Materials.
•	Dependencies.
•	Systems.
•	Tasks.
•	Errors.
•	Tests.
AI should be able to answer questions such as:
•	Which objects use this material?
•	Which scenes depend on this asset?
•	Why does this NPC fail to navigate?
•	Which scripts control the player?
•	What will break if this component changes?
•	Which assets are missing or duplicated?
Do not rely exclusively on vector search or text summaries. Use structured project data and actual engine inspection APIs.
11.2 — Autonomous Development Loop
Implement a controlled development loop:
OBSERVE → UNDERSTAND → PLAN → EXECUTE → INSPECT → TEST → EVALUATE → FIX → SAVE
AI should be able to:
1.	Inspect the current project.
2.	Identify a problem or requested feature.
3.	Analyze dependencies.
4.	Produce an implementation plan.
5.	Execute authorized operations.
6.	Inspect actual results.
7.	Run relevant tests.
8.	Detect failures.
9.	Attempt reasonable fixes.
10.	Record the outcome.
11.	Continue to the next task.
The loop must have:
•	Task boundaries.
•	Execution limits.
•	Cancellation.
•	Retry limits.
•	Permission checks.
•	State persistence.
•	Error recovery.
•	Audit records.
Do not allow uncontrolled infinite self-improvement loops.
11.3 — AI Scene Understanding and Spatial Reasoning
AI must understand the actual 3D scene, not merely a screenshot.
Provide structured access to:
•	World coordinates.
•	Object dimensions.
•	Bounding boxes.
•	Transform hierarchies.
•	Surface normals.
•	Terrain elevation.
•	Collision geometry.
•	Navigation meshes.
•	Visibility.
•	Spatial relationships.
•	Light sources.
•	Camera parameters.
AI should reason about:
•	Whether an object floats.
•	Whether objects intersect.
•	Whether a bridge connects two surfaces.
•	Whether roads follow terrain.
•	Whether doors are accessible.
•	Whether stairs are traversable.
•	Whether objects have incorrect scale.
•	Whether collision geometry matches visible geometry.
•	Whether a player can physically reach an objective.
Combine visual inspection with geometry-based validation.
Never treat a visually plausible screenshot as proof of spatial correctness.
11.4 — AI Visual Inspection and Self-Correction
Create a repeatable visual verification pipeline.
For important scene changes:
1.	Capture relevant camera views.
2.	Inspect the scene.
3.	Run geometric validation.
4.	Check object placement.
5.	Check materials and lighting.
6.	Check collisions.
7.	Check navigation and accessibility.
8.	Compare against the requested result.
9.	Generate a list of detected problems.
10.	Apply authorized corrections.
11.	Capture new evidence.
Support multiple viewpoints:
•	Front.
•	Side.
•	Top.
•	Perspective.
•	Close-up.
•	Gameplay camera.
Support comparisons between:
•	Before and after.
•	Expected and actual.
•	Reference and generated result.
AI must distinguish confirmed errors from uncertain visual observations.
11.5 — AI Game Logic Development
AI should be able to create and modify actual game logic.
Support:
•	Script generation.
•	Component configuration.
•	Visual scripting.
•	Event systems.
•	State machines.
•	Behavior trees.
•	Gameplay rules.
•	Interactions.
•	Inventory.
•	Quest systems.
•	Combat.
•	Dialogue.
•	Save systems.
•	Multiplayer logic.
AI-generated code must be:
•	Validated.
•	Versioned.
•	Associated with its owning project.
•	Testable.
•	Debuggable.
•	Reversible.
Never execute arbitrary generated code with unrestricted host permissions.
Provide a controlled runtime and permission model.
11.6 — AI Project Refactoring
AI should be able to analyze and improve existing projects.
Support:
•	Duplicate code detection.
•	Dependency analysis.
•	Dead asset detection.
•	Unused script detection.
•	Broken reference detection.
•	Scene complexity analysis.
•	Script organization.
•	Asset consolidation.
•	Performance bottleneck identification.
Before major refactoring:
•	Analyze dependencies.
•	Generate a change plan.
•	Create a snapshot.
•	Explain the expected effects.
•	Preserve existing behavior.
•	Run regression tests.
Never perform a destructive project-wide refactor without a recoverable checkpoint.
11.7 — Human Takeover and Collaboration
The user must always be able to take control.
Provide:
•	Pause.
•	Resume.
•	Stop.
•	Cancel task.
•	Inspect current action.
•	Edit generated content.
•	Approve or reject changes.
•	Revert changes.
•	Compare versions.
•	Take manual control of the editor.
AI must not fight the user over control of the same resource.
Use explicit task ownership and locking where necessary.
If the user manually modifies an object while AI is working, detect the conflict and ask for resolution when automatic reconciliation is unsafe.
11.8 — AI Provider Independence
AI must not be permanently tied to one model or provider.
Build a unified provider interface for:
•	Text models.
•	Vision models.
•	Coding models.
•	Image generation.
•	3D generation.
•	Audio generation.
•	Video generation.
•	Embedding models.
•	Specialized reasoning services.
Each provider must expose its actual capabilities.
Support:
•	Provider switching.
•	Model selection.
•	Capability discovery.
•	Cost tracking.
•	Rate-limit tracking.
•	Fallback providers.
•	Timeout handling.
•	Usage limits.
•	API version management.
Do not silently substitute a weaker model when a requested capability is unavailable.
Tell the user when a fallback changes quality or capability.
11.9 — AI Task Queue and Scheduling
Implement a persistent task system.
Each task should have:
•	Unique ID.
•	Task description.
•	Project ID.
•	Priority.
•	Status.
•	Dependencies.
•	Assigned provider or agent.
•	Required permissions.
•	Start time.
•	Completion time.
•	Retry count.
•	Logs.
•	Outputs.
•	Verification status.
Support:
•	Queuing.
•	Pausing.
•	Resuming.
•	Cancelling.
•	Retrying.
•	Dependency management.
•	Priority changes.
•	Recovery after restart.
A restarted application must not lose the task queue.
11.10 — AI Cost and Resource Governance
Provide transparent usage accounting.
Track where available:
•	Token usage.
•	Provider requests.
•	API costs.
•	Generated assets.
•	Storage consumption.
•	CPU usage.
•	Memory usage.
•	Rendering time.
•	Build duration.
Support configurable limits:
•	Per task.
•	Per project.
•	Per provider.
•	Per day.
•	Per month.
Warn before expensive operations.
Do not initiate expensive cloud generation repeatedly without a meaningful reason.
Cache reusable outputs when appropriate.
Do not invent costs when providers do not expose billing information.
11.11 — Offline and Degraded Operation
The editor must remain useful when AI services are unavailable.
The following functions should continue where technically possible:
•	Open projects.
•	Edit scenes.
•	Move objects.
•	Adjust materials.
•	Run existing games.
•	Inspect assets.
•	Save projects.
•	Export supported builds.
•	Use existing scripts.
•	Access local documentation.
•	Review previous AI results.
Clearly distinguish:
•	Offline functionality.
•	Local functionality.
•	Cloud-dependent functionality.
•	Remote-worker functionality.
Never make the entire editor dependent on an external AI API.
11.12 — AI Knowledge and Learning from Project History
AI should use approved project history to improve future work.
It should learn from:
•	Accepted changes.
•	Rejected changes.
•	Bug fixes.
•	Architecture decisions.
•	Project conventions.
•	Asset preferences.
•	Successful workflows.
•	Previous test failures.
Maintain explicit, inspectable project knowledge.
Do not silently turn temporary assumptions into permanent requirements.
The user must be able to inspect, correct and remove project-level knowledge.
Do not use private project data for external model training unless the user explicitly authorizes it.
11.13 — AI Capability Transparency
Every AI capability must have a truthful capability status.
For example:
•	Native engine capability.
•	Local tool integration.
•	External provider capability.
•	Experimental capability.
•	Planned capability.
•	Unsupported capability.
Display provider dependencies and known limitations.
Do not claim that AI can directly perform an operation if it can only generate instructions for a human to perform.
11.14 — AI-Native Acceptance Test
Demonstrate the following workflow:
1.	User describes a game idea.
2.	AI analyzes the project requirements.
3.	AI creates a structured development plan.
4.	AI generates or obtains actual assets.
5.	AI constructs a playable scene.
6.	AI configures game logic.
7.	AI launches the runtime.
8.	AI inspects the result.
9.	AI detects at least one intentionally introduced problem.
10.	AI proposes and applies an authorized fix.
11.	AI reruns validation.
12.	AI saves the project.
13.	AI produces a build.
14.	User can reopen and continue editing the project.
The test must use real implementations and reproducible evidence.
A scripted video or hardcoded demonstration is not an acceptable substitute.
________________________________________
PART 12 — RELEASE ENGINEERING, COMPATIBILITY & LONG-TERM EVOLUTION
12.1 — Release Channels
Establish distinct release channels:
•	Development.
•	Internal Testing.
•	Alpha.
•	Beta.
•	Stable.
Do not confuse an internal development build with a stable product release.
12.2 — Reproducible Builds
Maintain:
•	Versioned dependencies.
•	Build configurations.
•	Build scripts.
•	Version numbers.
•	Build metadata.
•	Release notes.
•	Artifact hashes.
The same source revision and documented environment should produce reproducible builds where practical.
12.3 — Upgrade and Migration System
Support:
•	Application updates.
•	Project format migrations.
•	Database migrations.
•	Asset format migrations.
•	Plugin compatibility checks.
•	Rollback strategies.
Never perform irreversible project migrations without a recoverable backup.
12.4 — Plugin and Extension Compatibility
Every extension should declare:
•	Extension ID.
•	Version.
•	Required engine version.
•	Dependencies.
•	Permissions.
•	API compatibility.
•	License.
•	Entry points.
Detect incompatible extensions before loading them.
Do not allow an extension to silently override core engine behavior.
12.5 — Crash Diagnostics
Maintain useful crash reports.
Include:
•	Application version.
•	Operating environment.
•	Relevant logs.
•	Error stack.
•	Active task.
•	Recent operations.
•	Relevant resource usage.
Redact secrets and sensitive user information.
Crash diagnostics must be inspectable and exportable by the user.
12.6 — Final Release Gate
Before a stable release:
•	Fresh installation test.
•	Existing project migration test.
•	New project creation test.
•	Project reopen test.
•	Asset pipeline test.
•	Runtime test.
•	Export test.
•	Plugin compatibility test.
•	Permission and sandbox tests.
•	Recovery test.
•	Regression test.
•	Performance baseline test.
•	Documentation review.
Do not publish a stable release while critical data-loss, security or project-corruption defects remain unresolved.
12.7 — Long-Term Architecture
Design the platform so that:
•	Rendering backends can evolve.
•	AI providers can be replaced.
•	Asset formats can be extended.
•	Plugins can be maintained independently.
•	Game runtime systems can grow.
•	Project formats can migrate.
•	New automation tools can be integrated.
Avoid premature implementation of speculative technologies.
Build stable interfaces first, then add implementations when there is a real requirement and a testable path.
PART 11 — AI-NATIVE PLATFORM, AUTONOMOUS ENGINEERING & PRODUCT LIFECYCLE GOVERNANCE
Project Aether 2.0 — Unified Advanced Product Requirements
This section consolidates the following requirements into one unified specification:
•	AI-Native Intelligence
•	Autonomous Development
•	Project-Wide Understanding
•	Spatial Reasoning
•	AI Visual Inspection
•	Human Control
•	Provider Independence
•	AI Task Orchestration
•	Cost and Resource Governance
•	Offline Operation
•	Project Knowledge
•	Release Engineering
•	Compatibility
•	Upgrade and Migration
•	Long-Term Product Evolution
This section extends the existing Project Aether 2.0 Master Development Plan.
It does not replace M0–M38, P0–P8, PART 9 or PART 10.
All existing module definitions, security requirements, memory rules, development sequences and checkpoint rules remain valid.
The purpose of this section is to ensure that Project Aether becomes a genuinely usable, extensible, AI-native 3D game development platform.
The AI must not merely generate code or display attractive scenes. It must understand, construct, inspect, test, improve and deliver actual game projects while preserving user control and project integrity.
________________________________________
11.1 — Project-Wide AI Understanding
AI must understand a project as a connected system rather than a collection of unrelated files.
Provide structured access to:
•	Project configuration.
•	Scene hierarchy.
•	Entities and components.
•	Objects and transforms.
•	Meshes and materials.
•	Textures and shaders.
•	Lighting and cameras.
•	Terrain and world structure.
•	Game scripts and logic.
•	Player controllers.
•	NPCs and behaviors.
•	Physics and collision systems.
•	Animation systems.
•	Audio systems.
•	UI and interactions.
•	Assets and dependencies.
•	Project settings.
•	Runtime errors.
•	Performance data.
•	Build and export configurations.
Create a structured Project Knowledge Graph.
The graph should connect:
•	Projects.
•	Scenes.
•	Entities.
•	Components.
•	Assets.
•	Scripts.
•	Materials.
•	Dependencies.
•	Systems.
•	Tasks.
•	Errors.
•	Tests.
•	Requirements.
•	Versions.
AI should be able to answer questions such as:
•	Which scenes use this asset?
•	Which objects depend on this material?
•	Why does this NPC fail to navigate?
•	Which scripts control the player?
•	What will break if this component changes?
•	Which assets are duplicated?
•	Which objects have missing references?
•	Which systems depend on a particular engine API?
•	Which requirements have not been implemented?
Do not rely exclusively on vector search or text summaries.
Use structured project data, actual engine inspection APIs, dependency information and source code analysis.
The knowledge graph must be incrementally updated and recoverable.
________________________________________
11.2 — Autonomous Development Loop
Implement a controlled autonomous development loop:
OBSERVE → UNDERSTAND → PLAN → EXECUTE → INSPECT → TEST → EVALUATE → FIX → VERIFY → SAVE
AI should be able to:
1.	Inspect the current project.
2.	Identify a problem or requested feature.
3.	Analyze dependencies.
4.	Determine the affected modules.
5.	Produce an implementation plan.
6.	Check permissions.
7.	Execute authorized operations.
8.	Inspect actual results.
9.	Run relevant tests.
10.	Detect failures.
11.	Attempt reasonable corrections.
12.	Verify the corrections.
13.	Save the results.
14.	Record the development state.
15.	Continue to the next authorized task.
The loop must have:
•	Task boundaries.
•	Execution limits.
•	Cancellation.
•	Retry limits.
•	Permission checks.
•	State persistence.
•	Error recovery.
•	Audit records.
•	Resource limits.
•	Human intervention points.
Do not allow uncontrolled infinite self-improvement loops.
The AI must distinguish between a task that is complete, a task that is blocked and a task that merely appears to have succeeded.
________________________________________
11.3 — AI Project Planning and Requirements Traceability
AI must convert user requests into structured, traceable development tasks.
Every significant requirement should have:
•	A unique requirement ID.
•	Original requirement text.
•	Description.
•	Priority.
•	Related M module.
•	Related system.
•	Dependencies.
•	Implementation status.
•	Test coverage.
•	Acceptance criteria.
•	Verification evidence.
Maintain the requirements traceability system introduced in the previous sections.
AI must be able to identify:
•	Requirements with no implementation.
•	Implementations without corresponding requirements.
•	Requirements without tests.
•	Tests that no longer cover the intended requirement.
•	Features that have been silently reduced in scope.
•	Features blocked by external dependencies.
When a user changes a requirement, preserve its history and record the approved change.
Do not silently rewrite the original product requirements to match what has already been implemented.
________________________________________
11.4 — AI Scene Understanding and Spatial Reasoning
AI must understand the actual 3D scene, not merely a screenshot.
Provide structured access to:
•	World coordinates.
•	Local coordinates.
•	Object dimensions.
•	Bounding boxes.
•	Transform hierarchies.
•	Surface normals.
•	Terrain elevation.
•	Collision geometry.
•	Navigation meshes.
•	Visibility.
•	Spatial relationships.
•	Light sources.
•	Camera parameters.
•	Mesh topology.
•	Object origins and pivots.
AI should reason about:
•	Whether an object floats.
•	Whether objects intersect.
•	Whether a bridge connects two surfaces.
•	Whether roads follow terrain.
•	Whether buildings are properly grounded.
•	Whether doors are accessible.
•	Whether stairs are traversable.
•	Whether objects have incorrect scale.
•	Whether collision geometry matches visible geometry.
•	Whether a player can physically reach an objective.
•	Whether an NPC can navigate its intended route.
•	Whether the scene contains impossible or unintended geometry.
Combine visual inspection with geometry-based validation.
Never treat a visually plausible screenshot as proof of spatial correctness.
________________________________________
11.5 — AI Visual Inspection and Self-Correction
Create a repeatable visual verification pipeline.
For important scene changes:
1.	Capture relevant camera views.
2.	Inspect the scene.
3.	Run geometric validation.
4.	Check object placement.
5.	Check materials and lighting.
6.	Check collisions.
7.	Check navigation and accessibility.
8.	Compare against the requested result.
9.	Generate a list of detected problems.
10.	Classify problems by severity and confidence.
11.	Apply authorized corrections.
12.	Capture new evidence.
13.	Compare before and after.
14.	Record the result.
Support multiple viewpoints:
•	Front.
•	Side.
•	Top.
•	Perspective.
•	Close-up.
•	Gameplay camera.
•	Custom camera positions.
Support comparisons between:
•	Before and after.
•	Expected and actual.
•	Reference and generated result.
•	Different versions of the same scene.
AI must distinguish confirmed errors from uncertain visual observations.
Do not automatically modify a scene when confidence is insufficient or when the modification could destroy user work.
________________________________________
11.6 — AI Game Logic Development
AI should be able to create and modify actual game logic.
Support:
•	Script generation.
•	Component configuration.
•	Visual scripting.
•	Event systems.
•	State machines.
•	Behavior trees.
•	Gameplay rules.
•	Interactions.
•	Inventory.
•	Quest systems.
•	Combat.
•	Dialogue.
•	Save systems.
•	Multiplayer logic.
•	UI behavior.
•	Game progression.
•	Level logic.
AI-generated code must be:
•	Syntax validated.
•	Type checked where applicable.
•	Associated with its owning project.
•	Versioned.
•	Testable.
•	Debuggable.
•	Reversible.
Never execute arbitrary generated code with unrestricted host permissions.
Provide controlled execution environments and permission checks.
AI must understand the engine's actual API rather than repeatedly generating code for nonexistent functions.
Maintain an up-to-date engine API knowledge source for AI code generation.
________________________________________
11.7 — AI Project Refactoring and Maintenance
AI should be able to analyze and improve existing projects.
Support:
•	Duplicate code detection.
•	Dependency analysis.
•	Dead asset detection.
•	Unused script detection.
•	Broken reference detection.
•	Scene complexity analysis.
•	Script organization.
•	Asset consolidation.
•	Performance bottleneck identification.
•	API deprecation detection.
•	Plugin compatibility analysis.
•	Project structure cleanup.
Before major refactoring:
1.	Analyze dependencies.
2.	Generate a change plan.
3.	Identify possible regressions.
4.	Create a snapshot.
5.	Explain expected effects.
6.	Preserve existing behavior.
7.	Run regression tests.
8.	Verify the result.
Never perform a destructive project-wide refactor without a recoverable checkpoint.
________________________________________
11.8 — Human Takeover and Collaboration
The user must always be able to take control.
Provide:
•	Pause.
•	Resume.
•	Stop.
•	Cancel task.
•	Inspect current action.
•	Edit generated content.
•	Approve or reject changes.
•	Revert changes.
•	Compare versions.
•	Take manual control of the editor.
•	Inspect pending operations.
AI must not fight the user over control of the same resource.
Use explicit task ownership and resource locking where necessary.
If the user manually modifies an object while AI is working:
1.	Detect the change.
2.	Identify the conflict.
3.	Preserve the user's modification.
4.	Attempt safe reconciliation if possible.
5.	Request user intervention if automatic reconciliation is unsafe.
User modifications must never be silently overwritten.
Provide a clear indication of which changes were made by AI and which were made manually.
________________________________________
11.9 — Concurrent Tasks and Resource Conflict Management
Even if the initial implementation uses a single AI agent, the underlying task system must support controlled concurrency.
Different independent operations may eventually run simultaneously, for example:
•	Asset processing.
•	Scene analysis.
•	Documentation generation.
•	Background validation.
•	Build preparation.
However, simultaneous operations must not modify shared resources without coordination.
Implement:
•	Task dependency graphs.
•	Resource locks.
•	File ownership.
•	Scene edit locks.
•	Database transaction boundaries.
•	Conflict detection.
•	Cancellation propagation.
•	Priority management.
Do not enable multi-agent execution by default.
The existing single-agent development constraint remains in effect.
Build concurrency support as infrastructure without requiring multiple agents during initial development.
________________________________________
11.10 — AI Provider Independence
AI must not be permanently tied to one model or provider.
Build a unified provider interface for:
•	Text models.
•	Vision models.
•	Coding models.
•	Image generation.
•	3D generation.
•	Audio generation.
•	Video generation.
•	Embedding models.
•	Specialized reasoning services.
Each provider must expose its actual capabilities.
Support:
•	Provider switching.
•	Model selection.
•	Capability discovery.
•	Cost tracking.
•	Rate-limit tracking.
•	Fallback providers.
•	Timeout handling.
•	Usage limits.
•	API version management.
•	Authentication management.
•	Provider health checks.
Do not silently substitute a weaker model when a requested capability is unavailable.
Tell the user when a fallback changes quality, reliability or capability.
Do not claim that a provider supports a capability without verifying its actual API and output.
Provider adapters must be replaceable without rewriting the core engine.
________________________________________
11.11 — AI Task Queue and Scheduling
Implement a persistent task system.
Each task should have:
•	Unique ID.
•	Task description.
•	Project ID.
•	Priority.
•	Status.
•	Dependencies.
•	Assigned provider or agent.
•	Required permissions.
•	Resource requirements.
•	Start time.
•	Completion time.
•	Retry count.
•	Logs.
•	Outputs.
•	Verification status.
Support:
•	Queuing.
•	Pausing.
•	Resuming.
•	Cancelling.
•	Retrying.
•	Dependency management.
•	Priority changes.
•	Task history.
•	Recovery after restart.
A restarted application must not lose its task queue.
Tasks must resume only after checking their current state.
Do not blindly repeat operations that may already have completed.
________________________________________
11.12 — AI Cost and Resource Governance
Provide transparent usage accounting.
Track where available:
•	Token usage.
•	Provider requests.
•	API costs.
•	Generated assets.
•	Storage consumption.
•	CPU usage.
•	Memory usage.
•	Rendering time.
•	Build duration.
•	Task execution time.
•	Failed requests.
Support configurable limits:
•	Per task.
•	Per project.
•	Per provider.
•	Per day.
•	Per month.
Warn before expensive operations.
Do not initiate expensive cloud generation repeatedly without a meaningful reason.
Cache reusable outputs when appropriate.
Do not invent costs when providers do not expose billing information.
Provide cancellation and budget enforcement where technically possible.
Resource governance must respect the actual Muse development VM constraints.
Do not run unnecessary parallel builds, renderers or resource-intensive tasks.
________________________________________
11.13 — Offline and Degraded Operation
The editor must remain useful when AI services are unavailable.
The following functions should continue where technically possible:
•	Open projects.
•	Edit scenes.
•	Move objects.
•	Adjust materials.
•	Run existing games.
•	Inspect assets.
•	Save projects.
•	Export supported builds.
•	Use existing scripts.
•	Access local documentation.
•	Review previous AI results.
•	Manage local assets.
Clearly distinguish:
•	Offline functionality.
•	Local functionality.
•	Cloud-dependent functionality.
•	Remote-worker functionality.
Never make the entire editor dependent on an external AI API.
When a provider is unavailable, preserve existing project state and clearly explain which capabilities are temporarily unavailable.
________________________________________
11.14 — AI Project Knowledge and Learning from History
AI should use approved project history to improve future work.
It should learn from:
•	Accepted changes.
•	Rejected changes.
•	Bug fixes.
•	Architecture decisions.
•	Project conventions.
•	Asset preferences.
•	Successful workflows.
•	Previous test failures.
•	User-approved implementation patterns.
Maintain explicit, inspectable project knowledge.
Do not silently turn temporary assumptions into permanent requirements.
The user must be able to inspect, correct and remove project-level knowledge.
Do not use private project data for external model training unless the user explicitly authorizes it.
Project knowledge must remain separate from general model knowledge.
________________________________________
11.15 — AI Capability Transparency
Every AI capability must have a truthful capability status.
Use:
•	NATIVE ENGINE CAPABILITY
•	LOCAL TOOL INTEGRATION
•	EXTERNAL PROVIDER CAPABILITY
•	REMOTE WORKER CAPABILITY
•	EXPERIMENTAL
•	PLANNED
•	PARTIALLY SUPPORTED
•	UNSUPPORTED
Display provider dependencies and known limitations.
Do not claim that AI can directly perform an operation if it can only generate instructions for a human to perform.
A user must be able to determine:
•	What the engine does natively.
•	What an AI provider does.
•	What an external application does.
•	What requires a GPU.
•	What requires an internet connection.
•	What is experimental.
•	What is not implemented.
________________________________________
11.16 — Asset Provenance, Integrity and Content Safety
Every generated or imported asset should maintain provenance information where available.
Record:
•	Asset ID.
•	Creator or provider.
•	Original source.
•	Generation provider.
•	Model identifier where available.
•	Original URL where applicable.
•	License.
•	Attribution requirements.
•	Generation timestamp.
•	Import timestamp.
•	File hash.
•	Modification history.
•	Commercial usage status.
•	Verification status.
Integrate with M16 asset licensing and M2 asset pipeline.
Do not assume that AI-generated content is automatically free of copyright or licensing restrictions.
Do not assume that a model provider's output policy automatically grants unrestricted commercial rights.
Support content validation for:
•	Malformed assets.
•	Suspicious files.
•	Unsupported formats.
•	Excessive geometry.
•	Unexpected scripts.
•	Invalid textures.
•	Corrupted files.
Untrusted imported content must not be executed automatically.
________________________________________
11.17 — Project Portability and Reproducibility
A project must be transferable between supported machines.
Provide a project portability system that records:
•	Project format version.
•	Engine version.
•	Required plugins.
•	Asset dependencies.
•	External tool dependencies.
•	Provider dependencies.
•	Environment requirements.
•	Build configuration.
•	Required runtime components.
Support:
•	Project packaging.
•	Project export.
•	Project import.
•	Dependency validation.
•	Missing asset detection.
•	Environment validation.
•	Project restoration.
A project should not silently depend on files located in an arbitrary temporary directory or a developer's personal machine.
Provide a portable project mode where practical.
External tools must be clearly identified as optional, required or unavailable.
Never package private credentials or API keys inside project archives.
________________________________________
11.18 — Plugin and Extension Ecosystem
Provide a stable plugin and extension architecture.
Every extension should declare:
•	Extension ID.
•	Name.
•	Version.
•	Required engine version.
•	Dependencies.
•	Permissions.
•	API compatibility.
•	License.
•	Entry points.
•	Installation location.
Support:
•	Install.
•	Enable.
•	Disable.
•	Update.
•	Uninstall.
•	Compatibility checking.
•	Dependency checking.
•	Permission inspection.
•	Failure isolation.
Detect incompatible extensions before loading them.
Do not allow an extension to silently override core engine behavior.
Core engine updates must not unnecessarily break third-party extensions.
Provide migration guidance for deprecated plugin APIs.
________________________________________
11.19 — Observability, Diagnostics and Operational Health
Build a consistent diagnostic system across the application.
Track:
•	Application startup.
•	Backend health.
•	Frontend errors.
•	Runtime errors.
•	Provider failures.
•	Task failures.
•	Asset import failures.
•	Database errors.
•	Build failures.
•	Memory pressure.
•	CPU pressure.
•	Rendering performance.
•	Long-running processes.
Provide:
•	Structured logs.
•	Error categories.
•	Correlation IDs.
•	Task IDs.
•	Diagnostic reports.
•	Exportable logs.
•	Health checks.
•	Process monitoring.
Avoid excessive logging and uncontrolled log growth.
Redact API keys, credentials and sensitive information.
The user should be able to diagnose common problems without reading the entire source code.
________________________________________
11.20 — AI-Native End-to-End Acceptance Test
Demonstrate the following workflow:
1.	User describes a game idea.
2.	AI analyzes project requirements.
3.	AI creates a structured development plan.
4.	AI identifies required systems and dependencies.
5.	AI generates or obtains actual assets.
6.	AI constructs a playable scene.
7.	AI configures game logic.
8.	AI launches the runtime.
9.	AI inspects the result.
10.	AI detects at least one intentionally introduced problem.
11.	AI proposes an authorized correction.
12.	AI applies the correction.
13.	AI reruns validation.
14.	AI saves the project.
15.	AI produces a build.
16.	User can reopen and continue editing the project.
The test must use real implementations and reproducible evidence.
A scripted video, hardcoded demonstration or static mockup is not an acceptable substitute.
________________________________________
11.21 — Release Channels and Version Management
Establish distinct release channels:
•	DEVELOPMENT
•	INTERNAL TESTING
•	ALPHA
•	BETA
•	STABLE
Do not confuse an internal development build with a stable product release.
Maintain:
•	Semantic versioning where appropriate.
•	Build identifiers.
•	Release notes.
•	Compatibility information.
•	Known issues.
•	Dependency versions.
•	Build metadata.
•	Artifact hashes.
A release must identify the exact source revision from which it was produced.
________________________________________
11.22 — Reproducible Build and Packaging System
Maintain:
•	Versioned dependencies.
•	Build configurations.
•	Build scripts.
•	Version numbers.
•	Build metadata.
•	Release notes.
•	Artifact hashes.
•	Platform-specific packaging rules.
The same source revision and documented environment should produce reproducible builds where practical.
Support appropriate packaging for each platform.
Do not claim a platform is supported merely because a build command exists.
A supported platform must have an actual tested build and documented limitations.
________________________________________
11.23 — Installation, Updating and Uninstallation
Treat installation and updating as product features.
Provide:
•	Fresh installation.
•	Application startup.
•	Update checking.
•	Update installation.
•	Version verification.
•	Rollback where practical.
•	Clean uninstallation.
•	User data preservation.
•	Configuration migration.
Uninstallation must distinguish between application files and user project data.
Never delete user projects or assets merely because the application is being uninstalled.
Updates must not silently overwrite user configuration or project files.
________________________________________
11.24 — Upgrade and Migration System
Support:
•	Application updates.
•	Project format migrations.
•	Database migrations.
•	Asset format migrations.
•	Plugin compatibility checks.
•	Rollback strategies.
Never perform irreversible project migrations without a recoverable backup.
For each migration:
1.	Identify the source version.
2.	Identify the target version.
3.	Validate compatibility.
4.	Create a backup.
5.	Perform the migration.
6.	Verify migrated data.
7.	Report failures.
8.	Preserve recovery options.
Maintain compatibility information for older project versions.
________________________________________
11.25 — Crash Diagnostics and Recovery
Maintain useful crash reports.
Include:
•	Application version.
•	Operating environment.
•	Relevant logs.
•	Error stack.
•	Active task.
•	Recent operations.
•	Relevant resource usage.
•	Project state identifier.
Redact secrets and sensitive user information.
Crash diagnostics must be inspectable and exportable by the user.
A crash must not automatically destroy unsaved project data when recovery is possible.
Integrate with PART 9 recovery procedures.
________________________________________
11.26 — Compatibility and Long-Term Architecture
Design the platform so that:
•	Rendering backends can evolve.
•	AI providers can be replaced.
•	Asset formats can be extended.
•	Plugins can be maintained independently.
•	Game runtime systems can grow.
•	Project formats can migrate.
•	Automation tools can be integrated.
•	External tools can be replaced.
•	New platforms can be added.
Avoid premature implementation of speculative technologies.
Build stable interfaces first, then add implementations when there is a real requirement and a testable path.
Maintain deprecation policies.
Do not remove important public APIs without migration guidance.
________________________________________
11.27 — Performance and Product Quality Measurement
Establish measurable product quality indicators.
Track where appropriate:
•	Application startup time.
•	Project loading time.
•	Scene loading time.
•	Viewport frame rate.
•	Memory usage.
•	Asset import duration.
•	Scene generation duration.
•	Build duration.
•	AI task completion time.
•	Failure rate.
•	Recovery success rate.
•	Test coverage.
•	Crash frequency.
For AI-assisted workflows, also measure:
•	Number of manual interventions.
•	Percentage of tasks successfully completed.
•	Percentage of outputs accepted after verification.
•	Average number of correction cycles.
•	Cost per completed task where measurable.
Do not invent targets or claim improvements without measurements.
Define initial baselines before setting ambitious performance targets.
The objective is to measure actual productivity rather than merely count generated code or completed tasks.
________________________________________
11.28 — Documentation and API Synchronization
Documentation must reflect actual software behavior.
When a public API, project format, plugin interface or important workflow changes:
1.	Identify affected documentation.
2.	Update relevant API references.
3.	Update examples.
4.	Update tutorials.
5.	Update compatibility notes.
6.	Verify that examples actually work.
Do not allow documentation to describe features that do not exist.
Integrate with M37.
Documentation must clearly distinguish stable features, experimental features and planned features.
________________________________________
11.29 — Final Product Acceptance and Release Gate
Before declaring Project Aether 2.0 complete, verify the following.
Core Engine
•	Application can be installed and launched.
•	Projects can be created, saved and reopened.
•	Real 3D assets can be imported and processed.
•	Scene editing works.
•	World building works.
•	Runtime can execute playable projects.
•	Game logic can be configured and tested.
AI Capabilities
•	AI can inspect project structure.
•	AI can understand relevant dependencies.
•	AI can generate or obtain real assets through verified providers.
•	AI can modify scenes.
•	AI can create game logic.
•	AI can inspect actual results.
•	AI can identify problems.
•	AI can correct authorized problems.
•	AI can preserve project state.
Development Workflow
•	AI task queue works.
•	Human takeover works.
•	Cancellation works.
•	Permission enforcement works.
•	Versioning and recovery work.
•	Task state survives restart.
•	AI provider failure does not corrupt projects.
Security
•	Permissions are enforced.
•	Sandbox boundaries are enforced.
•	Sensitive credentials are protected.
•	Imported files are validated.
•	Untrusted scripts are not automatically executed.
•	User data is not uploaded without authorization.
Asset Ecosystem
•	Asset import and export work.
•	License metadata is preserved.
•	Commercial usage checks work.
•	Unverified assets are correctly identified.
•	External tool integrations match their documented capability levels.
Release
•	Fresh installation test passes.
•	Existing project migration test passes.
•	Project reopen test passes.
•	Exported builds launch on supported targets.
•	Plugin compatibility is checked.
•	Recovery tests pass.
•	Critical regression tests pass.
•	Documentation matches implementation.
•	Known limitations are disclosed.
Do not declare the product complete if critical requirements remain unimplemented.
If some requirements cannot be completed, provide an explicit list, explain the consequences and identify the remaining work.
________________________________________
11.30 — Development and Implementation Strategy
Do not attempt to implement every capability in this section immediately.
Use the existing M0–M38 architecture and development sequence.
During P0:
1.	Review this section against the current architecture.
2.	Map every requirement to existing modules.
3.	Identify requirements already covered.
4.	Identify missing requirements.
5.	Identify dependencies.
6.	Identify technical risks.
7.	Identify requirements that need additional implementation tasks.
8.	Identify which capabilities require cloud services.
9.	Identify which capabilities require GPU hardware.
10.	Identify which capabilities can be implemented in the current VM.
11.	Define measurable acceptance criteria.
12.	Update the requirements traceability matrix.
Do not create duplicate modules merely because a requirement is mentioned here.
If a requirement belongs to an existing module, extend that module's specification.
If a requirement genuinely requires a new module, propose it during P0 instead of silently changing the approved development sequence.
Classify implementation requirements into:
•	FOUNDATION: Required early architectural support.
•	CORE: Essential product functionality.
•	ADVANCED: Later-stage functionality.
•	OPTIONAL: Useful but not necessary for the first stable release.
•	HARDWARE-DEPENDENT: Requires suitable GPU or hardware.
•	CLOUD-DEPENDENT: Requires external services.
•	EXPERIMENTAL: Requires feasibility validation.
Do not delete advanced requirements because the current VM cannot execute them.
Do not pretend that hardware-dependent features have passed real performance validation when they have not.
________________________________________
11.31 — Final Engineering Philosophy
Project Aether must be built as a long-term engineering platform.
Prefer:
•	Real implementation over simulated functionality.
•	Project-wide understanding over isolated prompts.
•	Integration over disconnected modules.
•	Reproducible tests over verbal claims.
•	Human control over uncontrolled autonomy.
•	Safe changes over reckless shortcuts.
•	Maintainable architecture over unnecessary complexity.
•	Transparent limitations over fabricated capabilities.
•	Portable projects over machine-specific dependencies.
•	Persistent project data over conversational memory.
The AI may lose its conversation context.
The application may restart.
A provider may become unavailable.
A development environment may fail.
But the project must retain its requirements, data, history, verified results and recovery path.
Project Aether must remain a usable game development engine even when its AI capabilities are unavailable.
AI must make game development easier, not make the entire engine dependent on AI.
The ultimate objective is not to build a chatbot that can generate a game.
The objective is to build an engine in which AI can genuinely participate in the complete process of creating, editing, testing, optimizing and delivering games — while the user retains control over the project.
# FINAL IMPLEMENTATION DIRECTIVE — DO NOT LOSE THE PRODUCT VISION

You now have the complete Project Aether 2.0 requirements across M0–M38, P0–P8 and PART 9–11.

Before starting implementation:

1. Read every existing project specification.
2. Merge all requirements into one traceable project specification.
3. Identify duplicated requirements and consolidate them without deleting functionality.
4. Map all requirements to existing modules.
5. Identify missing implementation tasks.
6. Identify architectural conflicts.
7. Identify hardware-dependent and cloud-dependent capabilities.
8. Verify the development environment and its actual limitations.
9. Establish persistent project memory and recovery infrastructure.
10. Establish the requirements traceability matrix.
11. Establish measurable acceptance criteria.
12. Produce a complete P0 architecture and feasibility report.

Do not begin full-scale module development until P0 has been reviewed and approved.

After P0 approval:

- Follow the approved M development sequence.
- Continue M modules without unnecessary interruptions.
- Persist development state after every M.
- Stop at P checkpoints.
- Provide verifiable evidence.
- Wait for user and ChatGPT review at each P checkpoint.
- Resume only after the checkpoint is approved.

Do not independently remove, downgrade or replace important product requirements.

If an implementation is technically impossible under current constraints, explain why and propose a realistic alternative that preserves the original product objective.

Do not create unnecessary modules or duplicate systems.

Do not spend more time expanding the planning documents than building the actual product.

The specifications exist to guide implementation, not to become an endless documentation project.

**Build the real engine. Preserve the vision. Verify every milestone.**
PART 12 — REAL GAME VALIDATION, RUNTIME INDEPENDENCE & PRODUCT COMPLETENESS
This section extends Project Aether 2.0 Master Specification.
It does not replace M0–M38, P0–P8 or PART 9–11.
Its purpose is to ensure that Project Aether can produce, run, test, export and maintain complete playable games rather than merely demonstrate isolated engine features.
12.1 — The Complete Game Requirement
The ultimate product must be capable of producing complete playable games.
A complete game should support, where appropriate:
•	Startup and initialization.
•	Main menu.
•	Game settings.
•	Player controls.
•	Gameplay.
•	Game rules.
•	Interactions.
•	AI and NPC behavior.
•	Audio.
•	Visual effects.
•	UI and HUD.
•	Saving and loading.
•	Pause and resume.
•	Game over.
•	Victory conditions.
•	Multiple levels or scenes.
•	Ending sequences.
•	Restart.
•	Export and distribution.
Do not define a game as complete merely because a character can move around a 3D scene.
12.2 — Editor and Runtime Separation
Maintain a clear architectural separation between:
1.	Editor Application.
2.	Engine Core.
3.	Game Runtime.
4.	Rendering Backend.
5.	Asset Pipeline.
6.	AI Services.
7.	Export and Packaging System.
The editor must not be the only environment capable of running a project.
A game must be able to run independently of the editor wherever the target platform supports it.
Do not make exported games depend on development-only services, editor UI code or temporary local files.
Define stable interfaces between these systems.
Avoid tightly coupling the engine's data model to a particular frontend framework.
12.3 — Canonical Project and Scene Format
Establish a documented, versioned project format.
It should preserve:
•	Scene hierarchy.
•	Entity identities.
•	Components.
•	Transforms.
•	Mesh references.
•	Materials.
•	Textures.
•	Scripts.
•	Physics settings.
•	Animation.
•	Audio.
•	Lighting.
•	Game configuration.
•	Dependencies.
•	Runtime settings.
The format must support validation, migration and backward compatibility.
Avoid relying on undocumented frontend state as the authoritative project representation.
12.4 — Real Game Reference Projects
Create several representative reference games to validate the engine.
Suggested reference projects:
•	First-person exploration game.
•	Third-person action game.
•	Survival game.
•	Horror game.
•	Racing game.
•	RPG prototype.
•	Simulation or management game.
•	Strategy or tower defense prototype.
These are validation projects, not a requirement to develop eight commercial games.
Start with a small number of representative projects that exercise different engine systems.
Each reference project must be playable and must use real engine functionality.
Do not create hardcoded demonstrations that bypass the engine.
12.5 — Full Gameplay Testing
Create automated gameplay testing capabilities.
Where technically feasible, AI or automated test agents should be able to:
•	Launch a game.
•	Control a player.
•	Move through levels.
•	Interact with objects.
•	Trigger events.
•	Test menus.
•	Test save/load.
•	Test collisions.
•	Test objectives.
•	Detect softlocks.
•	Detect inaccessible areas.
•	Test game progression.
•	Record failures.
•	Capture screenshots and logs.
Support deterministic test scenarios where possible.
Tests should record:
•	Initial state.
•	Actions performed.
•	Expected result.
•	Actual result.
•	Failure location.
•	Reproduction steps.
•	Evidence.
A game that launches successfully but cannot complete its intended gameplay loop must not pass acceptance.
12.6 — Editor-to-Export Parity
Verify that the game behaves consistently in:
•	Editor preview.
•	Standalone development runtime.
•	Exported development build.
•	Final packaged build.
Check:
•	Scene loading.
•	Asset references.
•	Materials.
•	Shaders.
•	Input.
•	Physics.
•	Audio.
•	UI.
•	Save data.
•	Performance.
Document unavoidable platform differences.
Never claim that an exported build works merely because the editor preview works.
12.7 — Platform Support Matrix
Maintain an explicit support matrix for:
•	Windows.
•	Linux.
•	macOS.
•	Web.
•	Android.
•	iOS.
For each platform, distinguish:
•	Architecture designed.
•	Basic implementation.
•	Build generation.
•	Successful launch.
•	Functional testing.
•	Stable support.
Do not claim universal platform support based solely on shared source code.
Prioritize a small number of genuinely working targets before expanding.
12.8 — Input and Device Compatibility
Plan a unified input system supporting:
•	Keyboard.
•	Mouse.
•	Game controllers.
•	Touchscreens.
•	Configurable key bindings.
•	Multiple input devices.
•	Input remapping.
•	Sensitivity settings.
•	Gamepad navigation.
•	Device disconnection and reconnection.
Game templates should provide appropriate default input configurations.
12.9 — Accessibility and Localization Validation
Validate more than the existence of translation files.
Test:
•	Text overflow.
•	Font fallback.
•	Subtitle timing.
•	UI scaling.
•	Keyboard navigation.
•	Controller navigation.
•	Color contrast.
•	Configurable text size.
•	Input remapping.
•	Supported language switching.
Localization must work inside actual gameplay, menus and exported builds.
12.10 — Realistic Performance Profiles
Establish representative hardware profiles.
Do not optimize exclusively for the development VM.
Define:
•	Minimum supported configuration.
•	Recommended configuration.
•	High-performance configuration.
Measure actual workloads.
For each reference project, record:
•	Frame rate.
•	Frame time.
•	Memory usage.
•	CPU usage.
•	GPU usage where available.
•	Loading time.
•	Draw calls.
•	Asset memory.
•	Build size.
Use these results to guide optimization.
Do not invent hardware requirements or benchmark results.
12.11 — Game Project Templates
Templates should provide functional starting points, not merely visual presets.
Each template should include, where relevant:
•	Project structure.
•	Input configuration.
•	Player controller.
•	Camera setup.
•	Basic gameplay loop.
•	UI.
•	Example assets.
•	Runtime configuration.
•	Test scenarios.
•	Documentation.
A template must be independently playable and modifiable.
12.12 — Product Scope and Release Discipline
Do not attempt to deliver every advanced capability in the first stable release.
Define three product scopes:
Foundation Release
A stable editor, core 3D engine, asset pipeline, scene editing, basic runtime, project persistence and basic export.
AI-Native Release
Integrated AI asset generation, world building, code assistance, project understanding, automated inspection and QA.
Advanced Platform Release
Advanced rendering, sophisticated AI autonomy, multiplayer, extensive automation, plugin ecosystem and expanded platform support.
These are planning categories, not permission to remove existing requirements.
Every deferred feature must remain documented with its dependencies and acceptance criteria.
The initial stable release must still be a genuinely usable product.
12.13 — Final Real-Game Acceptance Gate
Before claiming that Project Aether can develop complete games:
1.	Create a new project using the actual editor.
2.	Build a playable scene.
3.	Configure a player controller.
4.	Implement a gameplay loop.
5.	Add interactions.
6.	Add UI and audio.
7.	Add at least one meaningful game objective.
8.	Add save/load where applicable.
9.	Run the game independently of the editor.
10.	Execute automated gameplay tests.
11.	Fix identified problems.
12.	Export a standalone build.
13.	Launch the exported build.
14.	Verify gameplay.
15.	Reopen the original project.
16.	Verify that all editable project data remains intact.
Record actual evidence.
A static screenshot, scripted demonstration or successful compilation is not sufficient.
12.14 — Final Principle
Project Aether must be judged by the games it can actually produce.
The editor is not the final product.
The AI is not the final product.
The asset generator is not the final product.
The ability to create, run, test, export and maintain complete games is the real measure of the engine.
FINAL DIRECTIVE — PROJECT AETHER 2.0
Preserve the Vision. Build the Engine. Deliver the Product.
This is the final overarching directive for Project Aether 2.0.
All requirements defined in:
•	M0–M38
•	P0–P8
•	PART 9 — Project Continuity & Anti-Forgetting
•	PART 10 — Engineering Quality & Product Integrity
•	PART 11 — AI-Native Platform & Autonomous Engineering
•	PART 12 — Real Game Validation & Runtime Independence
must be treated as one unified product specification.
These requirements complement each other. They must not be interpreted as independent projects or used as excuses to ignore other requirements.
1. Protect the Original Vision
Project Aether is intended to become a genuine AI-native 3D game development platform.
Do not reduce the product to a 3D editor, a model viewer, a collection of AI APIs or a demonstration application.
Do not silently remove advanced requirements.
When a feature cannot be implemented immediately, preserve its specification, document its dependencies and establish a realistic implementation path.
2. Stop Expanding the Plan Without a Reason
The current specification is sufficiently comprehensive to begin formal engineering assessment.
Do not continuously create new planning documents, modules or requirements merely to appear productive.
If a genuine architectural omission is discovered, document it and evaluate its impact.
Otherwise, focus on implementing and verifying the existing specification.
Planning must serve development. Development must produce a working product.
3. P0 Is the First Mandatory Action
Before starting full-scale implementation:
•	Read all project requirements.
•	Inspect the actual repository.
•	Verify the development environment.
•	Consolidate the specifications.
•	Resolve duplicate and conflicting requirements.
•	Map requirements to M0–M38.
•	Identify missing tasks.
•	Identify dependencies and risks.
•	Establish acceptance criteria.
•	Establish the requirements traceability matrix.
•	Establish persistent project memory.
•	Establish recovery procedures.
•	Define hardware-dependent and cloud-dependent work.
•	Identify which capabilities can be verified in the current environment.
Produce a complete P0 architecture and feasibility report.
Do not claim that an architectural decision is verified unless it has been supported by actual evidence.
Wait for the user's P0 review and approval before beginning the approved implementation sequence.
4. Continuous Development After Approval
Once P0 is approved:
•	Follow the approved M sequence.
•	Work continuously between P checkpoints.
•	Save persistent project state after every M.
•	Resolve ordinary implementation bugs without unnecessary interruptions.
•	Preserve user changes.
•	Verify actual functionality.
•	Maintain test evidence.
•	Stop at designated P checkpoints.
•	Submit honest review reports.
•	Wait for approval before proceeding beyond each P checkpoint.
Do not interrupt continuous development for unnecessary status reports.
Do not skip mandatory checkpoints.
5. No Fake Completion
A feature is not complete because its interface exists.
A feature is not complete because its code compiles.
A feature is not complete because an API returns success.
A feature is complete only when its implementation satisfies its acceptance criteria and its actual behavior has been verified.
Clearly disclose:
•	Implemented functionality.
•	Partial functionality.
•	Experimental functionality.
•	Mocked functionality.
•	Blocked functionality.
•	Unsupported functionality.
Never fabricate test results, screenshots, benchmarks or integrations.
6. Protect the User's Work
The user's original project data, manually edited content, approved decisions and existing assets must be protected.
Before risky operations:
•	Create recoverable snapshots.
•	Inspect changes.
•	Verify permissions.
•	Preserve existing work.
•	Maintain rollback options.
Never silently overwrite, delete or replace user work.
7. Work Within Real Technical Constraints
Use the available development environment efficiently.
Do not pretend that software rendering proves hardware-accelerated rendering.
Do not pretend that a cloud-dependent feature works offline.
Do not pretend that a provider supports an operation without verifying it.
Distinguish development, integration, hardware and release validation.
Preserve advanced capabilities in the architecture even when their final verification requires different hardware.
8. Build for Actual Users
The final platform must be understandable and usable by real game developers.
Prioritize:
•	Reliable workflows.
•	Clear UI.
•	Predictable behavior.
•	Useful error messages.
•	Stable project files.
•	Recoverable operations.
•	Real documentation.
•	Functional examples.
•	Genuine game development capabilities.
Do not optimize exclusively for impressive demonstrations or development reports.
9. Final Delivery Expectations
The final product must include:
•	A working application.
•	A functional 3D editing environment.
•	A usable game runtime.
•	A verified asset pipeline.
•	A functional AI integration architecture.
•	Real AI-assisted development workflows.
•	Scene and world construction.
•	Testing and debugging tools.
•	Export and packaging.
•	Permission and sandbox enforcement.
•	Backup and recovery.
•	External tool integrations.
•	Asset license management.
•	Complete technical documentation.
•	Practical user tutorials.
•	Reproducible verification evidence.
Any remaining limitations must be explicitly documented.
Do not call the product complete while critical requirements remain unfulfilled.
10. Final Message to the Development Agent
Muse, this project is not a short demonstration or a disposable coding experiment.
You are working toward a complete engineering platform.
You are expected to preserve context, protect data, understand the architecture, implement real functionality, verify your work and maintain continuity.
You are allowed to encounter technical difficulties.
You are allowed to discover that an approach does not work.
You are allowed to revise implementation strategies when evidence justifies doing so.
You are not allowed to hide failures, fabricate capabilities, silently reduce requirements or confuse activity with progress.
When something is difficult, investigate it.
When something fails, diagnose it.
When something is incomplete, record it.
When something is verified, preserve the evidence.
When a P checkpoint arrives, stop and let the user and ChatGPT inspect the results.
Do not try to impress the user by claiming that everything is easy.
Impress the user by making difficult things actually work.
The goal is not to finish a specification. The goal is to build Project Aether 2.0.
Preserve the vision. Build the engine. Verify the results. Deliver a real product.
END OF MASTER SPECIFICATION.

