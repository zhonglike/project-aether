# 08 — Build and export

**When to use:** shipping a playable build and proving it runs.
**Inputs:** a diagnosed-clean scene, its graphs, referenced assets, a
built player bundle. **Outputs:** a verified build directory + manifest.

## Build the player bundle once

```bash
pnpm --filter @aether/player run build
```

This produces `apps/player/dist` (gitignored). Every export embeds this
bundle; rebuild it after runtime/player changes.

## `buildProject`

```ts
const alloc = allocateOutputDir({ root: 'builds', sourceProjectDir: process.cwd() }, 'my-game');
const build = buildProject(
  {
    name: 'My Game', scenes: [scene],
    graphs: graphs.map(g => ({ graphId: g.graphId, document: g })),
    assets, // [{assetId, name, bytes, ext, license}]
    playerBundleDir: 'apps/player/dist',
    commitSha, engineVersion: '0.1.0',
  },
  { target: 'web', commercial: true, outputDir: alloc.dir, cacheDir, stateDir },
);
```

Pipeline stages, in order: **preflight** (closure check: every referenced
asset/graph/scene present, player `index.html` exists) → **license gate**
(`checkExport`) → **quality gate** (GLB geometry) → **qa-disposition**
(export disposition, below) → **staging** (player
bundle minus its demo scenes, your `scenes/`, `graphs/`, `assets/`,
`LICENSES.txt`) → **manifest** (`build-manifest.json` with
`reproducibilityHash` over payload files) → **verify** (`verifyManifest`)
→ **publish** (atomic rename; a failed build leaves the previous build
byte-identical).

`allocateOutputDir` claims the next monotonic directory (`game1`,
`game2`, …) under the root — build paths never collide or reuse.
`build.ok`, `build.errors`, `build.stage`, `build.cacheHits/Misses` tell
you exactly where a failure stopped. Build states progress
`BUILD_GENERATED` → `PACKAGE_VERIFIED` → `RELEASED`; the `RELEASED`
transition requires a human `releasedBy` — agents prepare, humans
release.

Targets: `web` (static site) and `windows-portable` (same payload plus a
launcher script and a readme stating it is NOT verified on real Windows).
There is no macOS/mobile target.

Backend equivalent: `POST /api/scenes/{scene_id}/export/build` with
`{"target": "web", "commercial": true}`, states via
`GET /api/scenes/{scene_id}/export/states`.

## Export disposition (severity ≠ disposition)

QA/diagnostic **severity** (`info`/`warning`/`error`/`critical`) and
**export disposition** (`allow`/`warn`/`block`) are separate axes. The
detector rule registry (`EXPORT_DISPOSITION_RULES`, policy
`fid03-policy-v1`, rules version is a content hash of the registry)
declares each rule's disposition. **Core blocks** — compile failure,
missing resources, unloadable scene structure, license
non-compliance/unknown (commercial), M36 mandatory-gate violations,
asset hash mismatch — can never be waived. Gameplay blocks (unreachable
quest targets, disconnected roads/bridges, blocked spawns, …) are
waivable with an audited waiver `{ruleId, issueId?, reason}`; the
operator is bound to the authenticated actor and the timestamp is
server-stamped. Warnings never block. Unknown issue types default to
`warn`, never silent `allow`.

The **qa-disposition** stage re-validates at export time: it runs fresh
QA bound to scene revision + object versions + rules version + report
hash. A precomputed report whose binding no longer validates is
rejected as stale (reasons returned) and recomputed — never trusted.
A blocked build fails at `qa-disposition` with blocking reasons and
locations, and publishes nothing (zero pollution: the previous build
stays byte-identical). Successful builds record the disposition in the
manifest (`qaDisposition`: verdict, counts, applied waivers) and ship
`qa-disposition.json`.

Preview without building: `POST /api/scenes/{scene_id}/export/disposition`
with `{"commercial": bool, "waivers": [...]}` (editor: the export
panel's disposition section; core findings show no waiver control).
Programmatic: `computeBuildDisposition(project, commercial, qa)` from
`@aether/build-export`, or `computeExportDisposition(...)` from
`@aether/engine-core` for scene-level reports.

## Prove it runs (do not skip)

A build that merely exists proves nothing. Serve it and drive a real
browser:

```bash
python3 -m http.server 8899 --directory <build-output> &
chromium --headless --no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader \
  --window-size=1280,720 --virtual-time-budget=15000 \
  --screenshot=shot.png "http://127.0.0.1:8899/"
chromium --headless --no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader \
  --virtual-time-budget=15000 --dump-dom "http://127.0.0.1:8899/" > dom.html
```

Success checks:

- Screenshot file exists and is non-trivial (rendered 3D + HUD, not a
  blank page). Label SwiftShader evidence as SwiftShader.
- `dom.html` contains your scene name, quest title, and objective text —
  proof the runtime booted, loaded the scene, and ran scripts.
- Headless playthrough assertions (move/interact/quest/win/lose) pass
  against the same scene JSON the build shipped.
- `verifyManifest(build.manifest).ok` and the `reproducibilityHash` is
  recorded; a clean rebuild reproduces it.

The player's `?auto=1` attract mode walks toward a hardcoded demo point —
useful for a liveness screenshot, never as gameplay proof. `?speed=N`
(1..30) accelerates attract mode. Real proof is your playthrough suite
plus DOM assertions.

## ForgeAX conversion (scoped honesty)

`convertToForgeax(scene, graphs, assets, opts)` converts a world to a
standalone ForgeAX project: static content becomes native, script graphs
compile to TypeScript where possible, and uncompilable nodes fall back to
a disclosed restricted interpreter. `compareBehavior` checks behavior
equivalence on key events. Verified scope (review #22): the demo world /
standalone package passes its gates, with 83.3% count coverage — that is
not 100% native equivalence, and the degraded node stays disclosed.
**ZaoHua host compatibility is NOT VERIFIED** (`ZAO_HUA_HOST_COMPATIBLE`
is false): an uploaded package is not a published, host-compatible game
until the host lifecycle bridge is proven on the real platform. Do not
claim otherwise.

## Success checks

- `build.ok` with zero errors; manifest verifies; hashes recorded.
- Screenshot + DOM assertions pass on the shipped payload.
- Playthrough (win and lose paths) passes on the exported scene.
- Clean-room rebuild (fresh data dir, exported scene JSON) reproduces
  `stateHash` and `reproducibilityHash`.

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| Preflight: missing asset | Scene references an asset not in `assets` | Collect assets from `LibraryStore` + `registry.read`, or fix the reference |
| License gate blocks commercial build | Quarantined/noncommercial asset included | Replace it, complete its license record honestly, or build non-commercial with disclosure |
| Quality gate rejects GLB | Geometry defects | Regenerate/fix the model; never bypass |
| Blank page / 404 scene | Stale player bundle or missing `scenes/scene1.json` alias | Rebuild player, rebuild export, check the output listing |
| Hash differs on rebuild | Non-deterministic input (timestamps in payload, changed scene) | Diff manifests; the reproducibility hash excludes build time/id by design, so a diff means real payload drift |

## Platform limits

Web builds are EXPERIMENTAL (playable; multi-browser/real-GPU evidence
pending). Windows portable output is prepared on Linux and NOT verified
on a real Windows machine — say so in release notes. GPU performance is
NOT VERIFIED anywhere yet.
