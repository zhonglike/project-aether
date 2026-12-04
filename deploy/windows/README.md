# Deploy Project Aether on Windows

Full guide （中文）: [`docs/DEPLOY_WINDOWS.md`](../../docs/DEPLOY_WINDOWS.md).

This is a **script-based deployment package** (PowerShell), not an
NSIS/MSI installer. It has been statically reviewed but **not yet
verified on a real Windows PC** — run the verification checklist in the
guide on your machine and report the results.

## Quick start (3 steps)

```powershell
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
powershell -ExecutionPolicy Bypass -File deploy\windows\install.ps1
```

Prerequisites: Node.js 20+, Python 3.11+, Git (for updates). Missing
prerequisites stop with download links; add `-InstallDeps` to opt in to
winget installs. `-DryRun` previews every step without changing anything.

After install: editor at `http://127.0.0.1:8080/`, player at
`http://127.0.0.1:8080/player/`, backend health at
`http://127.0.0.1:8000/api/health`.

## Files

| File | Purpose |
| --- | --- |
| `install.ps1` | Idempotent installer (`-DryRun` previews; `-InstallDeps` opts in to winget; `-NoStart` skips auto-start) |
| `start.ps1` | Startup update check, then backend + web server (PID files, logs); `-Foreground` supervises and restarts |
| `stop.ps1` | Stop process trees by PID file (`-ForceHosts` also kills stray Core Hosts) |
| `status.ps1` | PIDs, ports, health, last update check, task state, log tails |
| `install-service.ps1` | Per-user Scheduled Task at logon (supervised, restart on failure); NSSM alternative documented in the guide |
| `uninstall-service.ps1` | Remove the Scheduled Task and stop the engine |
| `update.ps1` | Record rollback point, pull (or `-Release <tag>`), rebuild, restart, health-check |
| `serve.mjs` | Dependency-free Node static server: editor at `/`, player at `/player/`, `/api` proxy to the backend |
| `aether-common.ps1` | Shared helpers (env parsing, timeout-guarded commands, update check) |
| `.env.example` | Environment template (data dir, dev mode, ports) |

## Startup update check

Every engine start runs `aether update-check`: it compares the local
version with the latest GitHub release (and main-branch commits), prints
whether an update exists, and writes `data/update-status.json`. The
editor shows a dismissible notice when an update is available. Checking
is mandatory, updating is optional — run `update.ps1` when you choose.
Offline or failed checks never block startup.

## Security defaults

Everything binds `127.0.0.1`. The engine is single-writer local-first
with no multi-user auth yet: do not expose it to the internet without
TLS + authentication in front, or reach it via VPN/SSH tunnel instead.

## Known Windows boundaries

- Real install/boot/service behavior is unverified until run on a
  Windows PC (see the checklist in `docs/DEPLOY_WINDOWS.md`).
- Scene Core Host IPC and Windows file-lock behavior require PC
  verification; concurrent export/directory-allocation paths stay
  fail-closed until the lock behavior is verified. Do not treat this
  package as proof of Windows concurrency safety.
- No NSIS/MSI installer yet; portable/script deployment only.
