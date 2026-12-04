# Perf Report a6b69976bc02
- created: 2026-12-04T12:23:46.874Z
- evidence: automated-load (GPU: NOT_VERIFIED)
- env: linux/x64 node v24.22.1 cpu AMD EPYC 9D25 126-Core Processor x4 mem 7934MiB
- renderer: none none
- run classification: VALID (completed with complete samples; measured-window availability and external load within calibrated thresholds)
- load: availability 1 (worst span 0.996), external CPU mean 8.5%, loadavg/core mean 0.1332, min free mem 714MiB, parallel tasks: external-load-present
- methodology: 0a749b99d441

## Scenes (warm frame CPU ms)
- Perf rpg: load 15.996ms, p50 0.032 p95 0.053 p99 0.085 max 1.06 (fps@p95 18932.581), draws~6 tris~36, host pauses 0 frames/0ms (0% of measured wall)
- Perf fps: load 13.538ms, p50 0.039 p95 0.063 p99 0.089 max 0.842 (fps@p95 15794.046), draws~10 tris~60, host pauses 0 frames/0ms (0% of measured wall)
- Perf Scale 50e/65c: load 25.017ms, p50 0.047 p95 0.061 p99 0.1 max 2.31 (fps@p95 16278.161), draws~117 tris~10888, host pauses 0 frames/0ms (0% of measured wall)
- Perf Scale 250e/129c: load 55.828ms, p50 0.108 p95 0.145 p99 0.257 max 2.826 (fps@p95 6873.419), draws~545 tris~36752, host pauses 0 frames/0ms (0% of measured wall)
- Perf Scale 800e/257c: load 171.65ms, p50 0.342 p95 0.456 p99 0.89 max 6.225 (fps@p95 2191.762), draws~1745 tris~74808, host pauses 1 frames/6.225ms (0.181% of measured wall)
- Perf Scale 2000e/257c: load 217.881ms, p50 0.81 p95 1.068 p99 1.486 max 16.848 (fps@p95 936.689), draws~4149 tris~102080, host pauses 2 frames/30.599ms (0.38% of measured wall)

## Scaling
- scale-small: 50 entities, terrain 65^2, load 25.017ms, p95 0.061ms, memΔ 21.07MiB
- scale-medium: 250 entities, terrain 129^2, load 55.828ms, p95 0.145ms, memΔ 1.09MiB
- scale-large: 800 entities, terrain 257^2, load 171.65ms, p95 0.456ms, memΔ 23.1MiB
- scale-xl: 2000 entities, terrain 257^2, load 217.881ms, p95 1.068ms, memΔ 87.43MiB

## World generation stages
- asset-sourcing: 1044.851ms (63.132%)
- commit: 317.651ms (19.193%)
- parse-validate+terrain-mirror: 163.352ms (9.87%)
- quality-diagnose: 56.528ms (3.416%)
- finalize: 44.802ms (2.707%)
- placement: 21.677ms (1.31%)
- planning: 2.651ms (0.16%)

## Bottlenecks
- [BN-WORLDGEN] World generation stage attribution (TD-032): total 1655.014ms; top stage asset-sourcing 1044.851ms (63.132%); commit 317.651ms; legacy scratch dry-run alone 361.879ms (duplicated the full 267-command execution). Browser-load inflation (~26s observed in M5 E2E) is CPU contention with SwiftShader rendering + /changes sync on the 1.5-core VM, not generation code.
- [BN-SCALING] Frame-time scaling vs entity count: 50 -> 2000 entities (40x): warm p95 0.061ms -> 1.068ms (17.508x); load 25.017ms -> 217.881ms.
- [BN-PREVIEW-FRAME] Preview frame wire size (TD-020): 813 entities: full frame 158571B; delta mean 1822.833B (p95 1844B); mean saving 98.85%.
- [BN-TERRAIN-PATCH] Terrain edit during preview (TD-021): patch 29.507ms vs legacy reload 51.325ms (1.739x); player Y 7.577 -> 9.46 (expected ~9.577); state preserved: true.
- [BN-TERRAIN-SCALE] Terrain scale limits (TD-007): 65^2 -> 513^2 vertices: grid 0.081MiB -> 5.02MiB; chunk build 49.275ms -> 175.088ms; heightfield build 1.552ms -> 46.76ms; runtime load 26.435ms -> 606.2ms.