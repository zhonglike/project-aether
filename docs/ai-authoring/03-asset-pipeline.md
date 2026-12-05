# 03 — Asset pipeline

**When to use:** adding meshes, textures, or sounds beyond the built-in
primitives; generating models; preparing a commercial export.
**Inputs:** asset bytes or generator params, plus license facts.
**Outputs:** published, license-judged assets placeable via `asset.place`.

## Primitives first

Many games need no asset files at all. `MeshRenderer.primitive` accepts
`sphere`, `cone`, `cylinder`, `rock`, `tree`, `bush`, `capsule`,
`crystal`, and `box` (the default), with `mesh: {assetId: ""}`. Primitives
have known diagnostics bounds, zero license risk, and no import step. Use
file assets when a silhouette actually matters.

## Formats and validation

`detectFormat(bytes)` and `validateAsset(format, bytes)` gate every
import. Supported kinds include `glb`, `gltf`, `obj`, `stl`, `png`,
`jpeg`, `webp`, `wav`, `mp3`, `ogg`, `json`, `text` (see the manifest
`assets.formats` for support levels). Validation is structural: a file
that claims to be a GLB but is not one never reaches the library.

## The library: import → judge → publish

`LibraryStore` is the license-governed registry over a scene directory:

```ts
const registry = new AssetRegistry(sceneDir);
const library = new LibraryStore(sceneDir, registry);
const outcome = library.importAsset(bytes, 'inn.glb', { license: record });
```

Import stages the bytes, validates the format, checks license
completeness, publishes into the `AssetRegistry` (the executor's asset
validator + byte store), and registers the entry. An asset whose license
record is incomplete or unverified still publishes — into **quarantine**:
it can be placed and previewed, but `judgeLicense` keeps it out of the
commercial menu and commercial exports refuse it.

License records have four layers (asset, model weights, model code,
generated output), each judged separately. Build layers from the catalog
with `layerFromCatalog(id)` — catalog ids: `Aether-Procedural-1.0`,
`CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC-BY-ND-4.0`, `CC-BY-NC-4.0`,
`CC-BY-NC-SA-4.0`, `CC-BY-NC-ND-4.0`, `MIT`, `Apache-2.0`. An unknown id
produces an unverified layer, never a silent pass. `judgeLicense(record)`
returns a menu: `commercial`, `noncommercial`, or `unverified`
(quarantine beats denial beats allowance). Tool-claimed licenses are
recorded as declarations (`DECLARED` / `VERIFIED` / `CONFLICTED` states);
a declaration alone never grants commercial use.

Useful library operations: `list(query)`, `get(assetId)`,
`judgement(entry)`, `menuOf(assetId)`, `counts()`. Reference safety:
`buildReferenceReport(scenes, entries)`, `deletionGuard`,
`findDuplicates`, `mergeImpact` — check references before deleting or
merging assets a scene uses.

## Procedural generation (no external service)

`@aether/modeling` generators produce license-clean GLB geometry locally:
`house`, `furniture`, `prop`, `vegetation`, `rock`, `banner`, `door`
(params per generator in the manifest). Output follows the engine
conventions — metres, Y-up, bottom-centre origin — and must pass
`gateGlbBytes` (manifold, degenerate-face, flipped-normal, UV,
self-intersection, internal-face checks) before import. `writeGlb`
serializes; the build pipeline re-runs the quality gate at export time.
Procedural output under `Aether-Procedural-1.0` is commercial-menu.

World generation sources building assets through the same gates
(`WorldAssetSourcer`); when no gated asset fits, it falls back to
`world.placeBuilding` and reports the fallback in
`report.assetReport.fallbacks` — never a silent substitution.

## Placing assets

```ts
await submit('asset.place', { entityId: 'inn', assetId, contentHash });
```

The executor validates that the asset is published and (when given) that
the hash matches; failures are `ASSET_NOT_PUBLISHED`,
`ASSET_HASH_MISMATCH`, or `ASSET_MISSING`. Note the boundary:
`component.set` can write a `MeshRenderer.mesh.assetId` without that
validation — the QA asset detector exists precisely to catch such
references (`ASSET_REF_MISSING`), and its repair is a deliberate rebind
via `asset.place`, never an invented replacement.

## Remote sources and external tools (honesty box)

Remote adapters (`polyhaven`, `ambientcg`, `kenney`, `quaternius`) can
search/download when network is available; treat everything they return
as untrusted until validated and license-judged. AI generation providers
are PARTIALLY VERIFIED: real end-to-end generation needs the owner's
credentials, which you must never request in chat or invent. External
tools (CLI/HTTP/file-drop/MCP channels) follow the staging rule: output
lands in staging → asset validation → quality gate → license quarantine.
There is no tool path that writes the scene directly.

## Export gate

`checkExport(assets, {commercial})` decides exportability: commercial
exports require every asset commercial-menu; non-commercial exports
always pass the gate but still emit the `LICENSES.txt` manifest via
`buildLicensesManifest`. The build pipeline runs this gate for you
([08-build-and-export](08-build-and-export.md)); a blocked commercial
build names the offending assets.

## Success checks

- `library.counts()` shows the asset in the expected menu.
- `asset.place` commits; `diagnoseQa` with a real `assetIndex` reports no
  `ASSET_REF_MISSING` / `ASSET_LICENSE_BLOCKED` errors.
- A commercial build passes the license gate with the asset included.

## Common errors and recovery

| Symptom | Cause | Recovery |
| --- | --- | --- |
| `ASSET_NOT_PUBLISHED` | Placing before import/publish | Import via `LibraryStore` first; check `get(assetId)` |
| Asset stuck in quarantine | License record incomplete/unverified | Complete the record with verifiable facts; re-judge. Never fabricate license terms |
| `ASSET_REF_MISSING` in QA | Scene references an unknown assetId (often via `component.set`) | Rebind with `asset.place` to a published asset, or remove the reference |
| Quality gate rejects a GLB | Non-manifold/flipped/degenerate geometry | Fix the generator params or source mesh; do not bypass the gate |
| Commercial build blocked | Non-commercial or quarantined asset included | Replace the asset or export non-commercially with disclosure |

## Platform limits

Asset handling is platform-identical. GPU-side texture/mesh performance is
NOT VERIFIED (headless runs use SwiftShader); keep texture sizes modest
and measure on real hardware before claiming performance.
