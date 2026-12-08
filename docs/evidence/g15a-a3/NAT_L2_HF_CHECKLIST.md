# G15-A A3 — NAT-L2 & HF-11…24 Checklist

Final states for bridge #50 (evidence in docs/evidence/g15a-a3/ and docs/G15A_A3_REPORT.md).

## NAT-L2 (GOLDEN_TESTS.md §L2)

| ID | Item | A3 evidence | State |
|---|---|---|---|
| NAT-L2-01 | core-serialize vectors all pass | A2 goldens, regression in A3 CI (ci-run.log) | PASS |
| NAT-L2-02 | core-hash vectors all pass | A2 goldens, regression in A3 CI | PASS |
| NAT-L2-03 | core-migration verbatim | A2 goldens, regression in A3 CI | PASS |
| NAT-L2-04 | m0-basic L-A all pass | A2 goldens 96/96, regression in A3 CI; TD-050 goldens extend entity.create boundary | PASS |
| NAT-L2-05 | m0-wal-recovery L-A all pass | A2 NAT-L1-08/09, regression in A3 CI | PASS |
| NAT-L2-06 | slice-adventure L-A + L-C within tolerance | slices/slice-a-adventure.json (continuity bitwise, terrain raycast) + spike S1/S3 L1 within tolerance | PASS |
| NAT-L2-07 | slice-harbor L-A + restore continuity (same build) | slices/slice-b-harbor-loop.json (crossing order [0,50], continuity bitwise) + physics snapshot tests | PASS |
| NAT-L2-08 | slice-vn both endings L-A | slices/slice-c-vn.json (checkpoint round-trip hash identical) + A2 NAT-L1-13 VN checkpoint evidence; VN story-runtime endings remain TS-side (A4 native VN runtime) | PASS (checkpoint scope) |
| NAT-L2-09 | vn-save round-trip + named rejections | A2 checkpoint evidence + slice-c physics-envelope round-trip | PASS |
| NAT-L2-10 | golden-pack tamper detection | A2 tamper test, regression in A3 CI | PASS |

## HF-11…24 impact check (A3 scope)

| HF | A3 relevance | Evidence / disposition |
|---|---|---|
| HF-11 | ECS mirror must not become a write path | api_surface tests (pub-fn allowlist, mutator-name interception, private fields); mirror sync-only entries |
| HF-12 | Authority divergence | TD-050 goldens (entity.create injection parity, 14 steps field-identical); spike L0 all-pass; physics float divergence confined to L1 continuous quantities, never settlement |
| HF-13 | Two authority writers | No lease work in A3; A2 fencing unchanged; Windows gate OPEN |
| HF-14 | Save silent loss | Snapshot envelope checksum + named rejections; checkpoint unknown-field preservation (A2) regression |
| HF-15 | Physics restore without app-layer validation | Snapshot validate-then-swap; handle-unresolved / vehicle-state-mismatch named rejections; NAT-L1-47…49 equivalents in physics tests |
| HF-16 | Software rendering as GPU evidence | No GPU claims in A3; all evidence CPU/software, labeled NOT VERIFIED for GPU |
| HF-17 | SUPPORTED without platform verification | No platform status upgrades; PLATFORM_MATRIX unchanged |
| HF-18 | Commercial export bypasses M16 | No export work in A3; asset lifecycle explicitly excludes license governance (authority path unchanged) |
| HF-19 | Script unauthorized access | No scripting in A3 (A4); script crate remains placeholder |
| HF-20 | IPC attacks | IPC unchanged; A2 NAT-L1-20…31 regression in CI |
| HF-21 | Silent failure swallowing | Named errors across physics/assets/authority entropy path (PERSISTENCE_FAULT transient, no silent fallback) |
| HF-22 | Dangling refs after unload/switch/restore | Asset generation handles (ASSET_STALE_HANDLE), 1000-cycle leak evidence live=0; ECS dangling-parent named rejection; snapshot handle-residue checks |
| HF-23 | Perf tier without pre-registered threshold | SPIKE_PREREGISTRATION.md committed (da9a733) before any spike run; tolerances never widened |
| HF-24 | Format upgrade silently corrupts old data | Snapshot envelope unknown-version named rejection; checkpoint version handling (A2) regression |
