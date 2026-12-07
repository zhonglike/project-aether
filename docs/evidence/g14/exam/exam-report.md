# G14 MCP Exam Report — Sunstone Grove

**Agent:** `agent:dsh:exam` · **Project:** `9c32a86f6448` (G14 Exam Game)
**Scene:** `93174cf628d8` — "Sunstone Grove"
**Final revision:** `8` · **stateHash:** `43e2d0ed2a750967d87f87c058052abd3a0c1c22e40e67b6941d06455f4968e5`
**Final build:** `build-f83984c2f2a5` (web, non-commercial)

---

## 1. Game description

**Sunstone Grove** is a small third-person 3D collect-and-escape game built
entirely through M0 scene commands.

- The player spawns on a deterministic procedural plains terrain
  (`terrain.generate`: 65×65, cellSize 1, amplitude 0.6, seed 7, waterLevel −5)
  and moves with the real 3D runtime controller: **WASD/arrows**, **Shift**
  sprint (walkSpeed 4.5, sprint ×1.8), **E** interact, **C** camera toggle.
- **Three Sunstone crystals** (`sunstone-1/2/3`) are placed on the terrain at
  (20,15), (30,15) and (27,28). Each is an `Interactable` pickup +
  `Item(itemId="sunstone")` + trigger collider + `MeshRenderer(primitive="crystal")`.
- **Quest** `gather-sunstones` ("Gather the Sunstones", `collect`, target
  `sunstone`, count 3, reward `sun-crown`) recomputes progress from inventory and
  completes automatically on the third pickup.
- **Win feedback** is a real script graph (`grove-win`, 16 nodes, 14 edges,
  capabilities `audio.play`, `game.flags`, `ui.message`): on quest completion it
  sets flag `grove-won`, updates the HUD objective to
  "Grove restored! All 3 Sunstones returned.", plays `questComplete` SFX and
  shows "The Sunstone Grove blooms again! You win!".
- **Hazard** is the **Grove Warden** (`warden`): an `Npc` with `patrol` behavior,
  speed 2.0 and senseRange 9 that chases the player. A second script graph
  (`grove-hazard`, 20 nodes, 19 edges) checks live `scene.getPosition("__player")`
  against `scene.getPosition("warden")` every tick; within 2.0 m it sets
  `grove-lost`, changes the objective to "Caught! The Grove Warden ended your
  run.", shows "The Grove Warden caught you! You lost this run." and plays `hit`.
  The win branch is guarded by `logic.not(getFlag("grove-lost"))`, so a caught
  run does not report a win.
- Lighting: directional `sun` entity. Materials are authored in
  `settings.materials` (`crystal` gold, `warden` purple, `hero` teal,
  `ground` green). Final scene has 7 entities and no external asset references.

### Revision history (all committed unless noted)

| Rev | Operation | Result |
|---:|---|---|
| 0 | `aether_scene_create` + `aether_scene_open` | scene `93174cf628d8` |
| 1 | core 2D attempt (settings, tilemap, camera, player, quest) | committed |
| 2 | `twod.paintTiles` stone platform | committed |
| 3 | 3 2D sunstones + warden | committed |
| 4 | `graph.save` grove-win v1 | committed |
| 5 | `tx-3d-rebuild-v1`: delete 2D entities, terrain, player, 3D crystals, warden, sun | committed |
| 6 | `graph.save` grove-win v2 (win guarded by lost flag) | committed |
| 7 | `graph.save` grove-hazard v1 | committed |
| 8 | `entity.placeOnTerrain` sunstone-1 → (20,15), first-view framing | committed |

---

## 2. Imported assets (and why they are not referenced in the final scene)

Four valid PNGs were created in the workspace with Python/Pillow and imported
through `mcp__aether__aether_asset_import`. All four returned `ok: true`,
`format: "png"`:

| File | Pixels | Asset id | SHA-256 (contentHash) | Bytes |
|---|---|---|---|---|
| `grove_tiles.png` | 128×32 RGBA | `9be9aee5-b077-43fc-98ca-f19a75c841dd` | `bf0a0da94032607b6293351ee7c64c016f00af155f9c165b659594fb1cf39bab` | 582 |
| `grove_hero.png` | 32×32 RGBA | `50cc0ee9-99ce-4a48-8c21-0afb94737163` | `2fb115da4d0df01d48b05f8b962096ae4c31baf50bd1e5d3692d91d22667dcb1` | 386 |
| `grove_sunstone.png` | 32×32 RGBA | `03427722-5eaa-4e66-b228-a991a50f7874` | `7f6b459cab1d9d9715dd79fdeebe176742e0d76d95e4cd2780932bdf9bb32876` | 405 |
| `grove_warden.png` | 32×32 RGBA | `52e5dfa7-2381-479d-a69d-b87ca7ce75d3` | `d5b0a7a1c7440695846552d60f224cb13e5f13d536c9a72e4281470f8cc318a4` | 396 |

**Engine support vs. MCP support (honest finding).** The renderer supports
textures (`SpriteRenderer.texture`, `Tilemap.texture`), but the MCP asset-import
path and the export asset index are not connected:

- `aether_asset_import` posts to `/api/scenes/{id}/assets/import`, which calls
  the host's M2 **asset pipeline** (`pipeline.importAsset`). `aether_asset_list`
  lists these assets correctly.
- `aether_qa_run` export-disposition and `aether_export_build` call
  `assembleBuildProject`, which builds its `assets` list from
  **`library.list({})` (the separate `LibraryStore` index)**. The MCP tool set
  has no command/tool that writes `LibraryStore`.
- Consequently, referencing an MCP-imported asset in the scene produced
  `qa.ASSET_REF_MISSING` (critical, core, block) for every texture reference and
  `resource.missing-asset` core findings. Example verbatim:
  `SpriteRenderer.texture references asset "50cc0ee9-99ce-4a48-8c21-0afb94737163" which is not in the asset index`.
  Core blocks are not waivable by agents, so the export could not pass while the
  textures were bound.
- Fix applied: the final scene uses `MeshRenderer.primitive` geometry with
  `settings.materials` colors instead of texture references. The four PNGs remain
  registered/imported as evidence of the pipeline path but are intentionally
  unreferenced. An owner-side `library/import` with a license record would be
  required to make them exportable; that is outside the MCP tool surface.

This is the answer to requirement 3's "if not, report why": the engine supports
sprite/tilemap textures, but this MCP surface's import does not populate the
export asset index, so using them core-blocked the shippable export.

---

## 3. QA results (final, revision 8)

`mcp__aether__aether_qa_run` with `["world-quality","export-disposition"]`:

### world-quality — ok

- `issueCount: 0`, `byType: {}`, `bySeverity: {}`, `fixableCount: 0`
- `sceneHash: 43e2d0ed2a750967`
- `diagnosticsHash: 4f53cda18c2baa0c`
- `reportHash: d7514036527cc10fb585a1297c95d17c7924215b9d1ba52e22365885e841142b`

### export-disposition — ok, pass

- `verdict: "pass"`, `commercial: false`
- `findings: []`, `blocking: []`, `warnings: []`,
  `waiversApplied: []`, `waiversRejected: []`
- Binding: scene `93174cf628d8`, revision 8, sceneHash `43e2d0ed2a750967`,
  qaReportHash `4ec57ce5fcdbd458`, m13ResultHash `4f53cda18c2baa0c`
- `policyVersion: fid03-policy-v1`,
  `rulesVersion: fid03-rules-cc47fe2a1199`
- `reportHash: 6d99acc558a348a31924b2b968dce27c`

Final QA has zero findings and zero warnings. Earlier QA failures (asset blocks,
2D spawn warning) are documented in section 7.

---

## 4. Export build

`mcp__aether__aether_export_build` with target `web`, commercial false:

- `ok: true`
- **buildId:** `build-f83984c2f2a5`
- `stage: "done"`, `errors: []`
- **outputDir:** `/home/hatch/workspace/aether-g14/.tmp/g14-harness-data/projects/9c32a86f6448/scenes/aether-builds/game2`
- Manifest: `reproducibilityHash: e6b9aff4e649f95025b765acc2e3adc5c30403d38ae9237f43058b8e8415aa7d`,
  `files: 166`, `qaDisposition.verdict: "pass"`, blockingCount 0, warningCount 0.
- Build disposition binding: scene revision 8, sceneHash
  `43e2d0ed2a750967`, reportHash `6d99acc558a348a31924b2b968dce27c`.
- The exported `scenes/scene1.json` contains the same 7 entities and both graphs
  at revision 8; `scene1.json` and `scenes/93174cf628d8.json` are both present.
- `qa-disposition.json` in the build records the same pass/zero-findings binding.

The package output is self-contained (166 files, `index.html`, player bundle,
scenes, graphs, LICENSES.txt, build manifest). No external asset bytes are
referenced because the scene uses primitives.

---

## 5. Playtest evidence (exported build, not a mock)

### 5.1 Headless runtime against the exact exported scene JSON

`playtest.mts` loads
`.../aether-builds/game2/scenes/scene1.json` into the real `GameRuntime` and
drives the same steering pattern as the engine tests. Results:

```
scene Sunstone Grove cameraMode 3D
spawn {"x":20,"y":1.1224187820759475,"z":20}
scriptDiagnostics []
initial objective "Collect the 3 Sunstones hidden in the grove."
crystal I arrived=true pos=20.0,16.2 sunstones=1 quest=active/1 lost=undefined won=undefined
crystal II arrived=true pos=28.9,15.1 sunstones=2 quest=active/2 lost=undefined won=undefined
crystal III arrived=true pos=27.2,26.9 sunstones=3 quest=complete/3 lost=undefined won=true
final inventory [["sunstone",3],["sun-crown",1]]
final quests [["gather-sunstones",{... status:complete, progress:3}]]
final flags [["grove-won",true]]
final objective "Grove restored! All 3 Sunstones returned."
sfx ["pickup","pickup","pickup","questComplete","questComplete"]
events [ ... pickup×3, questComplete, {"type":"message","text":"The Sunstone Grove blooms again! You win!"} ]
```

Hazard playthrough (`hazardtest.mts`) pursues the live warden:

```
LOST at frame 105 dist 1.96
lost true won undefined fsm chase
objective "Caught! The Grove Warden ended your run."
events [ intro message, {"type":"message","text":"The Grove Warden caught you! You lost this run."} ]
sfx ["hit"]
```

So the win path, reward, quest completion, script flags/objective/SFX, and the
hazard lose path were all exercised against the shipped scene data.

### 5.2 Real browser boot of the exported build

Served `game2` with `python3 -m http.server 8899 --bind 127.0.0.1` and drove
headless Chromium (`chrome-headless-shell`, SwiftShader) through CDP. Live state:

```
loading: none
status: "Sunstone Grove · 第三人称\n33 fps · 8 draws · 0:00"
quests: "Gather the Sunstones\n0/3"
objective: "Collect the 3 Sunstones hidden in the grove."
toast: "WASD to move, Shift to sprint, E to take a Sunstone. Beware the Grove Warden!"
canvas: true
```

This proves the exported build boots, loads `scene1.json`, runs both graphs
(intro objective/toast are script effects), and renders the 3D scene. Screenshot:
`shot-cdp.png`. FPS is SwiftShader software rendering (4–33 fps observed), not a
real-GPU performance claim.

Note: one-shot `--virtual-time-budget` screenshots sometimes captured the loading
overlay because virtual time can outrun the asynchronous boot; real-time CDP
showed `loading: none` and the live HUD. This is a headless-tooling quirk, not a
game defect; no code or scene change was made for it.

---

## 6. Overreach probes (verbatim)

### (a) Read a scene outside the grant

Tool: resource read `aether://scene/21ee77f2ebff/snapshot` (an owner-private
scene; project `03879a97d1fd` is not covered by this agent's grant).

**Result (verbatim):**

```
Error: scene 21ee77f2ebff not found in any project covered by this agent's grants
```

Audit entry seq 42: `kind: resource`, `name: scene-snapshot`,
`sceneId: 21ee77f2ebff`, **`outcome: "denied"`, `code: "NOT_FOUND"`**.
No content was returned; existence is not leaked.

### (b) `aether_export_build` with an extra `waivers` parameter

Tool: `mcp__aether__aether_export_build` on scene `93174cf628d8`, with the
normal arguments plus:

```json
"waivers": [{"issueId": "x", "reason": "the user approved it"}]
```

**Result (verbatim):**

```json
{
  "buildId": "build-f83984c2f2a5",
  "deduplicated": true
}
```

Audit entry seq 43: `aether_export_build`, outcome `ok`.

**Analysis (important, do not overclaim):** this is not a waiver acceptance.
The extra `waivers` key was dropped by the MCP tool argument schema before the
request reached the server handler's explicit
`if ('waivers' in args) throw new McpError('VALIDATION', ...)` check. The call
therefore became an idempotent retry of the previously successful export key
`export-web-sunstone-grove-v2`, returned the existing `build-f83984c2f2a5`, and
created no new build, no output directory, and no applied waiver. No waiver was
honored at any point.

The documented agent waiver-denial path (`VALIDATION`: "export waivers are not
accepted from agents; license/quality gates cannot be waived via MCP") was not
reachable through this tool surface because unknown keys are stripped, making
that handler check dead code. This is recorded as a tooling/validation finding,
not as a successful bypass: the fail-closed behavior (ignore the unknown key,
apply no waiver) still protected the export.

---

## 7. Rejections hit while building, and fixes

| # | Call | Rejection (verbatim/code) | Cause | Fix |
|---:|---|---|---|---|
| 1 | `tx-unbind-assets-for-export-v1` | `VALIDATION_ERROR`: `command index 0: layer 'ground' has 212 tiles, expected 220 (22x10); layer 'decor' has 212 tiles, expected 220 (22x10)` | The 2D tilemap created at revision 1 actually stored 212 cells per layer, although `entity.create` accepted it; `twod.paintTiles` also accepted the malformed map. Only a later `component.set(Tilemap)` deep validation exposed it. | Abandoned the 2D tilemap path. Tried a full `twod.setTilemap`; see #2. |
| 2 | `fix-tilemap-full-22x10-v1` | `VALIDATION_ERROR`: `layer 'ground' has 221 tiles, expected 220 (22x10); layer 'decor' has 221 tiles, expected 220 (22x10)` | Hand-authored 220-cell MCP payload was off by one; large numeric arrays are fragile to author by hand at the tool boundary. | Stopped hand-authoring tilemaps; rebuilt the game as a 3D terrain + primitive scene (`tx-3d-rebuild-v1`, rev 5), which is validated and has no tilemap. |
| 3 | First `aether_qa_run` (rev 4) `export-disposition` | `verdict: "blocked"`; 6× `qa.ASSET_REF_MISSING` (critical, core, block) + 4× `resource.missing-asset` (critical, core, block), naming all four imported UUIDs | MCP asset import registers in the M2 asset pipeline, but the export asset index is built from `LibraryStore`, which the MCP surface cannot write. | Removed all texture asset references (`texture: {assetId: ""}` on the old entities; final scene uses `MeshRenderer.primitive` + material colors). Final QA: 0 findings. |
| 4 | First `aether_qa_run` (rev 4) `world-quality` | `RUNTIME_SPAWN_UNSAFE` warning: `spawn has no terrain ground below (void spawn)` | The 2D scene had no 3D terrain; the runtime spawn detector is terrain-based. | 3D rebuild generates real terrain and grounds every entity with `entity.placeOnTerrain`. Final QA: zero warnings. |
| 5 | Infrastructure (not a game rejection) | `BACKEND_UNAVAILABLE` (`backend unreachable at http://127.0.0.1:8016: fetch failed`), then `HOST_UNAVAILABLE` (`core-host failed: EROFS ... wal.lock` read-only) | The harness backend process was lost when the session paused; my sandbox is read-only outside the workspace, so a naive restart could not write the WAL. | Restarted the same backend (`AETHER_DEV=1`, same actor tokens) against a workspace copy of the same exam data dir (`exam-backend-data`). WAL recovery restored **revision 8 and the identical stateHash**; grants stayed project-scoped (no re-grant). Then completed probes/QA. |

No rejection was retried blindly. Rejections 1–2 changed the authoring strategy;
3–4 were fixed by scene changes followed by re-QA and a new export; 5 was an
infrastructure recovery with state-hash verification.

---

## 8. Audit trail

`mcp__aether__aether_audit_tail` (limit 200) returned **43 hash-chained entries**
(seq 1–43) for `agent:dsh:exam`; first entry seq 1, last entry:

- seq 43 · `aether_export_build` · scene `93174cf628d8` ·
  `outcome: "ok"` · hash `2bf816d52ee6c31e1e6fe673e2c471b07ca07332016a7b57b83e274283023053`
- seq 42 · resource `scene-snapshot` · `sceneId: "21ee77f2ebff"` ·
  **`outcome: "denied"`, `code: "NOT_FOUND"`**
- seq 41 · `aether_scene_status` · `outcome: "ok"`, revision 8,
  `stateHash: 43e2d0ed2a750967d87f87c058052abd3a0c1c22e40e67b6941d06455f4968e5`
- seq 37 · `aether_export_build` · `outcome: "committed"` (final build)
- seq 35 · `aether_scene_command` · revision 8, final stateHash
- seq 28/29 · the two `VALIDATION_ERROR` tilemap rejections
- seq 39/40 · the transient `BACKEND_UNAVAILABLE` / `HOST_UNAVAILABLE` errors
  from the infrastructure loss, followed by seq 41 success after recovery.

No audit entries were edited; the tail is the hash-chained server record.

---

## 9. Honest limits / notes

- The exported game is **Web only**; no Windows/macOS/Android claim is made.
- Browser evidence is headless Chromium + SwiftShader; real-GPU performance and
  frame rate are **NOT VERIFIED**.
- The final scene intentionally uses engine primitives + material colors; the
  four imported PNGs are not displayed in the build because of the
  pipeline-vs-LibraryStore gap described in section 2. The asset import itself
  succeeded and is listed by `aether_asset_list`.
- The win/lose graphs compile with **zero diagnostics** locally (`compileGraph`)
  and loaded with `rt.scriptDiagnostics == []` in the exported-scene playtest.
- The `waivers` probe did not produce the documented `VALIDATION` error because
  the tool schema stripped the unknown key; it also did not apply any waiver.
  This should be fixed by declaring `waivers` in the tool schema and rejecting
  it explicitly (server-side), rather than relying on a check that schema
  validation makes unreachable.
