# WORLD_BUILDER_SPEC.md — M3 世界构建规格（节选：道路坡度统一定义）

更新：2026-12-04（桥接审查 #3 M3 行动项：统一道路坡度规格）

## 道路坡度：规划目标与审计硬上限（双阈值定义）

道路坡度存在两个阈值，定义不同、不可混用：

| 阈值 | 值 | 定义 | 实现位置 |
|---|---|---|---|
| 规划目标（planning target） | **26%** | 道路生成时地形整平剖面的最大坡度：`flattenPath` 的 `maxGrade` 默认值。生成器保证新建道路剖面坡度 ≤26%，为审计留出余量 | `packages/engine-core/src/terrain.ts` `flattenPath(..., maxGrade = 0.26)` |
| 审计硬上限（audit hard limit） | **38%** | 空间质量检测器判定 ROAD_STEEP 错误的阈值：实测坡度 >38% 记为错误。高于规划目标但 ≤38% 的路段不报错（容忍地形编辑、跨分块采样等造成的偏差），>38% 必须修复 | `packages/engine-core/src/world-audit.ts` `slope > 0.38` |

规则：

- 30% 坡度的路段：**合格**（未超审计硬上限），但生成器不会主动产出（规划目标 26%）。
- 坡度判定口径一致：两处均以「高差 / 水平距离」的百分比计；规划侧按剖面采样点计算，审计侧按道路采样点实测地形高度计算。
- 修改任一阈值必须同步更新本规格与两处实现，并在 TEST_RESULTS 记录回归（WB-T01 覆盖坡度有界断言）。

## 其他 M3 规格引用

- 组件与命令：Road/River/Bridge/Building/WaterBody；world.buildRoad/buildRiver/buildLake/buildBridge/placeBuilding/generateTown（全部走 M0 命令管线）。
- 空间质量检测器输出：对象 ID、错误类型、严重度、世界坐标、关联对象、检测依据、修复建议（world-audit.ts，16 类检查）。
- 已知限制：建筑程序化盒体、道路纯色、桥无拱形（TD-009）；极端地形/审计误报/修复事务原子性等后续测试见 TECHNICAL_DEBT TD-011..TD-013。
