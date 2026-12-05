# M17 Web Platform Evidence

- Date: 2026-12-05
- Runner: `tests/m17-web-evidence.mts` (CDP against headless Chrome, reusing repo E2E patterns)
- Builds under test (production, from current tree):
  - `pnpm --filter @aether/player build` — vite build OK (dist/index.html + 5.1 MB bundle)
  - `cd apps/editor && npx vite build --base=./` — vite build OK (dist + preview-worker bundle)
- Serving: editor `dist` via a plain static file server (no vite dev server) with `/api` proxied to the real backend; exported game via a fresh `python3 -m http.server` with the backend killed first.
- **Rendering label: SOFTWARE-RENDERING (SwiftShader) — GPU NOT VERIFIED.** All screenshots and fps numbers come from SwiftShader; they prove functional behavior, not GPU performance or real-hardware rendering quality.
- Machine-readable results: [summary.json](summary.json) (environment fingerprint, hash flow, export manifest summary, security scan, 26 checks).

## Per-domain results (10 domains, review #22)

| Domain | Result | Evidence |
|---|---|---|
| install/start | PASS | Backend (uvicorn, pinned deps) starts; `/api/dev/session` 200. Production editor dist served statically loads in Chrome. |
| IPC | N/A (documented) | Web delivery has no IPC channel: editor↔backend is HTTP/JSON; the exported game has no backend dependency at all (played with backend killed). Core Host IPC is a Linux/Windows host concern, covered in Linux evidence. |
| filesystem | PASS (browser-sandboxed) | Web code has no direct filesystem access. Player save via pause menu writes `localStorage` slot `aether-save-slot1` (verified in-page). Editor persistence goes through the backend. |
| persistence | PASS | Scene close/reopen preserves state hash exactly (`7cf4ffe99ea0…`); editor page reload recovers the open scene with all entities. |
| lifecycle | PASS | Backend killed → exported game still loads and plays from a fresh static server; editor reload recovers scene. (Host crash/recovery lifecycle is covered in Linux evidence.) |
| editor | PASS | Project+scene created via API (recorded route); production editor loads the scene in a real browser (hierarchy shows all 9 entities incl. probe). `entity.create` → Undo → Redo hash-checked twice: via API and via the editor's own 撤销/重做 buttons (h0 `522e1ef438dc…` → h1 `7cf4ffe99ea0…` → undo h0 → redo h1). |
| runtime | PASS | Live preview Worker runs in the production editor: lever opens door to y=4.5, crystal pickup completes quest (gem+star+coin). Exported game: real CDP keyboard input (W held 3 s) changes the rendered frame; scripted auto-input drives quest progress 0/1 → 1/1 with inventory 水晶×1·gem×1·coin×1·star×1. |
| assets | PASS (scope noted) | Exported bundle is self-contained: `index.html`, player JS, `scenes/scene1.json`, `graphs/door-quest.json`, `build-manifest.json`, `LICENSES.txt`. The evidence scene uses primitive meshes only (no external asset files); external-asset bundling is covered by M8 evidence (demo world with library assets). |
| build | PASS | Web export via API (`POST /api/scenes/{id}/export/build`) succeeds; states reach `PACKAGE_VERIFIED`; manifest recorded in summary.json. |
| security | PASS | Bundle scan: zero hits for `X-Aether-Token`, `127.0.0.1:8000`, `localhost:8000`, `/api/`, `AETHER_DEV`, `AETHER_DATA_DIR`, `sk-ant-`, `Bearer `; index.html uses relative asset paths, no absolute backend URL. Network capture during exported-game play: 7 requests, all same-origin, zero external. |

## Screenshots (all SwiftShader software rendering)

- [web-01-editor.png](web-01-editor.png) — production editor with the evidence scene loaded
- [web-02-editor-after-redo.png](web-02-editor-after-redo.png) — after UI undo/redo cycle
- [web-03-preview.png](web-03-preview.png) — live preview after lever + quest play
- [web-04-exported-before-input.png](web-04-exported-before-input.png) — exported game, quest 0/1
- [web-05-exported-after-keyboard.png](web-05-exported-after-keyboard.png) — after scripted W-key input
- [web-06-exported-quest-complete.png](web-06-exported-quest-complete.png) — quest complete 1/1, rewards in inventory

## Boundaries / gaps

- Single browser engine (headless Chromium) — Firefox/Safari/WebKit not tested.
- SwiftShader only: real-GPU rendering, WebGPU, and frame-rate claims are NOT VERIFIED. Per the platform matrix definition, SUPPORTED requires real-machine evidence; this run is real-browser functional evidence on software rendering, so Web stays EXPERIMENTAL (see docs/PLATFORM_MATRIX.md).
- Project/scene creation used the API route (the editor UI path for creation is covered by earlier editor E2Es); editing/undo/redo/preview were driven in the browser.
- Evidence scene uses primitive meshes; textured/GLB asset rendering in the exported bundle rests on M8 evidence, not re-proven here.
