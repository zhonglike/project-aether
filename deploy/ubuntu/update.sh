#!/usr/bin/env bash
# Project Aether 2.0 — update an Ubuntu deployment in place.
#
# Records the current HEAD (rollback point), pulls the latest main (or a
# release tag with --release <tag>), reinstalls deps, rebuilds editor +
# player, restarts the backend, and verifies health. Data dir and .env are
# never touched. Rollback: re-run with --release <previous-tag> or
#   git -C /opt/aether checkout <previous-sha> && sudo bash update.sh --no-pull
set -euo pipefail

INSTALL_DIR="/opt/aether"
RELEASE_TAG=""
NO_PULL=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; shift ;;
    --release) RELEASE_TAG="$2"; shift ;;
    --no-pull) NO_PULL=1 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

log() { echo "[aether-update] $*"; }

if [ "$(id -u)" != "0" ]; then
  echo "update.sh must run as root (sudo)." >&2
  exit 1
fi
if [ ! -d "$INSTALL_DIR/.git" ]; then
  echo "no git checkout at $INSTALL_DIR — run install.sh first." >&2
  exit 1
fi

cd "$INSTALL_DIR"
PREV_SHA="$(git rev-parse HEAD)"
log "current HEAD: $PREV_SHA (rollback point)"

log "pre-update check:"
timeout 30 ./node_modules/.bin/tsx tools/cli/src/cli.ts update-check --project "$INSTALL_DIR" || true

if [ "$NO_PULL" = "0" ]; then
  timeout 300 git fetch --quiet origin --tags
  if [ -n "$RELEASE_TAG" ]; then
    log "checking out release $RELEASE_TAG"
    timeout 120 git checkout --quiet "$RELEASE_TAG"
  else
    log "pulling latest main"
    timeout 120 git checkout --quiet main
    timeout 300 git pull --ff-only --quiet || {
      echo "git pull --ff-only failed. Rollback: git -C $INSTALL_DIR checkout $PREV_SHA" >&2; exit 1; }
  fi
fi
NEW_SHA="$(git rev-parse HEAD)"
log "new HEAD: $NEW_SHA"

log "pnpm install"
timeout 900 pnpm install --frozen-lockfile
log "building player + editor"
timeout 600 pnpm --filter @aether/player build
timeout 600 bash -c 'cd apps/editor && npx vite build --base=./'
log "backend deps"
timeout 600 services/backend/.venv/bin/pip install -q -e services/backend

log "restarting backend"
timeout 60 systemctl restart aether-backend.service
sleep 2
if timeout 15 curl -fsS http://127.0.0.1:8000/api/health >/dev/null; then
  log "backend health OK"
else
  echo "backend health check FAILED after update. Logs: journalctl -u aether-backend -n 50" >&2
  echo "Rollback: git -C $INSTALL_DIR checkout $PREV_SHA && sudo bash $INSTALL_DIR/deploy/ubuntu/update.sh --no-pull" >&2
  exit 1
fi

log "post-update check:"
timeout 30 ./node_modules/.bin/tsx tools/cli/src/cli.ts update-check --project "$INSTALL_DIR" || true
log "updated $PREV_SHA -> $NEW_SHA. Rollback point kept above; data dir untouched."
