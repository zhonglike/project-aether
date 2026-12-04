# Perf Report 5443d19617ff
- created: 2026-12-04T11:27:58.810Z
- evidence: automated-load (GPU: NOT_VERIFIED)
- env: linux/x64 node v24.22.1 cpu AMD EPYC 9D25 126-Core Processor x4 mem 7934MiB
- renderer: none none

## Scenes (warm frame CPU ms)
- Perf rpg: load 16.389ms, p50 0.035 p95 0.056 p99 0.128 max 58.492 (fps@p95 17814.515), draws~6 tris~36
- Perf fps: load 70.066ms, p50 0.043 p95 0.086 p99 0.218 max 61.604 (fps@p95 11644.155), draws~10 tris~60
- Perf Scale 50e/65c: load 27.747ms, p50 0.048 p95 0.075 p99 0.133 max 11.86 (fps@p95 13363.088), draws~117 tris~10888
- Perf Scale 250e/129c: load 62.365ms, p50 0.141 p95 0.237 p99 0.329 max 10.882 (fps@p95 4225.185), draws~545 tris~36752
- Perf Scale 800e/257c: load 155.891ms, p50 0.365 p95 0.571 p99 0.916 max 12.044 (fps@p95 1751.534), draws~1745 tris~74808
- Perf Scale 2000e/257c: load 220.293ms, p50 0.873 p95 1.43 p99 2.014 max 14.458 (fps@p95 699.14), draws~4149 tris~102080

## Scaling
- scale-small: 50 entities, terrain 65^2, load 27.747ms, p95 0.075ms, memΔ -0.66MiB
- scale-medium: 250 entities, terrain 129^2, load 62.365ms, p95 0.237ms, memΔ 40.66MiB
- scale-large: 800 entities, terrain 257^2, load 155.891ms, p95 0.571ms, memΔ 111.74MiB
- scale-xl: 2000 entities, terrain 257^2, load 220.293ms, p95 1.43ms, memΔ 14.5MiB

## World generation stages
- asset-sourcing: 1498.842ms (65.593%)
- commit: 392.816ms (17.191%)
- parse-validate+terrain-mirror: 266.769ms (11.674%)
- quality-diagnose: 58.094ms (2.542%)
- finalize: 41.282ms (1.807%)
- placement: 21.449ms (0.939%)
- planning: 2.535ms (0.111%)

## Bottlenecks
- [BN-WORLDGEN] World generation stage attribution (TD-032): total 2285.06ms; top stage asset-sourcing 1498.842ms (65.593%); commit 392.816ms; legacy scratch dry-run alone 454.733ms (duplicated the full 267-command execution). Browser-load inflation (~26s observed in M5 E2E) is CPU contention with SwiftShader rendering + /changes sync on the 1.5-core VM, not generation code.
- [BN-SCALING] Frame-time scaling vs entity count: 50 -> 2000 entities (40x): warm p95 0.075ms -> 1.43ms (19.067x); load 27.747ms -> 220.293ms.
- [BN-PREVIEW-FRAME] Preview frame wire size (TD-020): 813 entities: full frame 158571B; delta mean 1822.833B (p95 1844B); mean saving 98.85%.
- [BN-TERRAIN-PATCH] Terrain edit during preview (TD-021): patch 33.07ms vs legacy reload 73.398ms (2.219x); player Y 7.577 -> 9.46 (expected ~9.577); state preserved: true.
- [BN-TERRAIN-SCALE] Terrain scale limits (TD-007): 65^2 -> 513^2 vertices: grid 0.081MiB -> 5.02MiB; chunk build 40.905ms -> 214.983ms; heightfield build 2.173ms -> 115.471ms; runtime load 67.399ms -> 551.989ms.