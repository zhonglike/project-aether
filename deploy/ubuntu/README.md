# Deploy Project Aether on Ubuntu

Full guide: [`docs/DEPLOY_UBUNTU.md`](../../docs/DEPLOY_UBUNTU.md).

## Quick start

```bash
git clone https://github.com/zhonglike/project-aether.git
cd project-aether
sudo bash deploy/ubuntu/install.sh
```

That installs Node 20+/pnpm/Python venv, builds the editor and player,
creates `/opt/aether/data` + `.env`, and enables two systemd units:

- `aether-host.service` — startup preflight + update check (oneshot).
- `aether-backend.service` — FastAPI backend on `127.0.0.1:8000`
  (spawns per-scene Core Host processes).

With nginx installed, the editor is at `http://127.0.0.1:8080/` and the
player at `http://127.0.0.1:8080/player/`.

## Files

| File | Purpose |
| --- | --- |
| `install.sh` | Idempotent installer (`--dry-run` previews everything) |
| `update.sh` | Pull latest main (or `--release <tag>`), rebuild, restart, health-check; prints rollback point |
| `aether-host.service` | Oneshot: runtime preflight + startup update check |
| `aether-backend.service` | Backend service; `ExecStartPre` re-runs the update check on every start (non-fatal) |
| `nginx-aether.conf` | Static editor/player + `/api/` proxy; localhost by default |
| `.env.example` | Environment template (`AETHER_DATA_DIR`, `AETHER_DEV`) |

## Startup update check

Every engine start runs `aether update-check`: it compares the local
version with the latest GitHub release (and main-branch commits), prints
whether an update exists, and writes `data/update-status.json`. The
editor shows a dismissible notice when an update is available. Checking
is mandatory, updating is optional — run `update.sh` when you choose.
Offline or failed checks never block startup.

## Security defaults

Everything binds `127.0.0.1`. The engine is single-writer local-first
with no multi-user auth yet: do not expose it to the internet without
TLS + authentication in front (see the nginx example), or reach it via
SSH tunnel / VPN instead.
