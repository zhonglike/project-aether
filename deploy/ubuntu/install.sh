#!/usr/bin/env bash
# Project Aether 2.0 — Ubuntu installer (idempotent).
#
# Installs: Node 20+ (NodeSource if missing), pnpm (corepack), Python 3.11+
# venv, project checkout, editor+player builds, data dir, .env, systemd
# units. Safe to re-run: existing checkout is updated in place, existing
# .env is never overwritten, data dir is preserved.
#
# Usage:
#   sudo bash install.sh [--dry-run] [--dir /opt/aether] [--user aether]
#                        [--repo https://github.com/zhonglike/project-aether.git]
#                        [--skip-nginx] [--no-start]
#
# --dry-run performs read-only checks and prints what would happen.
set -euo pipefail

DRY_RUN=0
INSTALL_DIR="/opt/aether"
SERVICE_USER="aether"
REPO_URL="https://github.com/zhonglike/project-aether.git"
SKIP_NGINX=0
NO_START=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --dir) INSTALL_DIR="$2"; shift ;;
    --user) SERVICE_USER="$2"; shift ;;
    --repo) REPO_URL="$2"; shift ;;
    --skip-nginx) SKIP_NGINX=1 ;;
    --no-start) NO_START=1 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

log() { echo "[aether-install] $*"; }
run() {
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] would run: $*"; else "$@"; fi
}
run_sh() {
  if [ "$DRY_RUN" = "1" ]; then echo "[dry-run] would run: $*"; else bash -c "$*"; fi
}

# --- read-only environment checks (also run under --dry-run) -----------------
log "target dir: $INSTALL_DIR, service user: $SERVICE_USER, repo: $REPO_URL"
if [ -r /etc/os-release ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  log "OS: ${PRETTY_NAME:-unknown}"
  if [ "${ID:-}" != "ubuntu" ]; then
    log "WARNING: this installer targets Ubuntu; continuing anyway."
  fi
fi
if command -v node >/dev/null 2>&1; then
  NODE_VER="$(node --version)"
  log "node: $NODE_VER"
else
  log "node: MISSING (will install Node 20 via NodeSource)"
fi
if command -v python3 >/dev/null 2>&1; then
  log "python3: $(python3 --version 2>&1)"
else
  log "python3: MISSING (will install via apt)"
fi
if command -v git >/dev/null 2>&1; then log "git: $(git --version)"; else log "git: MISSING (will install via apt)"; fi
if [ -d "$INSTALL_DIR/.git" ]; then log "existing checkout found at $INSTALL_DIR (will update in place)"; else log "no checkout at $INSTALL_DIR (will clone)"; fi
if [ -f "$INSTALL_DIR/.env" ]; then log "existing .env found (will be preserved)"; else log "no .env yet (will create from .env.example)"; fi

if [ "$DRY_RUN" = "1" ]; then
  log "dry-run: no changes made. Steps that would run:"
  log "  1. apt-get update; install git, python3, python3-venv, curl (if missing)"
  log "  2. Node 20 via NodeSource (if node missing or < 20); corepack pnpm"
  log "  3. create system user '$SERVICE_USER' (if missing)"
  log "  4. clone or update $REPO_URL -> $INSTALL_DIR"
  log "  5. pnpm install --frozen-lockfile; build editor + player"
  log "  6. python venv at services/backend/.venv; pip install backend deps"
  log "  7. mkdir $INSTALL_DIR/data; write .env from example (if absent)"
  log "  8. install systemd units aether-host + aether-backend; daemon-reload; enable"
  [ "$SKIP_NGINX" = "1" ] || log "  9. install nginx site example (if nginx present)"
  [ "$NO_START" = "1" ] || log " 10. start services; run update-check; print access URLs"
  exit 0
fi

# --- real install -------------------------------------------------------------
if [ "$(id -u)" != "0" ]; then
  echo "install.sh must run as root (sudo). Re-run: sudo bash install.sh $*" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
log "apt-get update"
timeout 300 apt-get update -qq
log "installing base packages"
timeout 600 apt-get install -y -qq git curl python3 python3-venv ca-certificates

# Node 20+
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$MAJOR" -ge 20 ] 2>/dev/null; then NEED_NODE=0; fi
fi
if [ "$NEED_NODE" = "1" ]; then
  log "installing Node 20 via NodeSource"
  timeout 120 bash -c 'curl -fsSL https://deb.nodesource.com/setup_20.x | bash -'
  timeout 600 apt-get install -y -qq nodejs
fi
log "node: $(node --version)"
log "enabling pnpm via corepack"
timeout 120 corepack enable
timeout 120 corepack prepare pnpm@12.25.1 --activate || timeout 180 npm install -g pnpm@12.25.1
log "pnpm: $(pnpm --version)"

# Python >= 3.11
PY_OK="$(python3 -c 'import sys; print(1 if sys.version_info >= (3,11) else 0)')"
if [ "$PY_OK" != "1" ]; then
  echo "Python >= 3.11 required, found: $(python3 --version 2>&1). Install a newer python3 and re-run." >&2
  exit 1
fi

# Service user
if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  log "creating system user $SERVICE_USER"
  useradd --system --create-home --home-dir "$INSTALL_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
fi

# Checkout
if [ -d "$INSTALL_DIR/.git" ]; then
  log "updating existing checkout"
  timeout 300 git -C "$INSTALL_DIR" fetch --quiet origin
  timeout 120 git -C "$INSTALL_DIR" pull --ff-only --quiet || {
    echo "git pull --ff-only failed (local changes?). Resolve manually, then re-run." >&2; exit 1; }
else
  log "cloning $REPO_URL"
  mkdir -p "$(dirname "$INSTALL_DIR")"
  timeout 600 git clone --quiet "$REPO_URL" "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"
log "pnpm install"
timeout 900 pnpm install --frozen-lockfile
log "building player"
timeout 600 pnpm --filter @aether/player build
log "building editor"
timeout 600 bash -c 'cd apps/editor && npx vite build --base=./'

log "python venv + backend deps"
if [ ! -x services/backend/.venv/bin/python ]; then
  timeout 300 python3 -m venv services/backend/.venv
fi
timeout 600 services/backend/.venv/bin/pip install -q --upgrade pip
timeout 600 services/backend/.venv/bin/pip install -q -e services/backend

log "data dir + .env"
mkdir -p "$INSTALL_DIR/data"
if [ ! -f "$INSTALL_DIR/.env" ]; then
  cp deploy/ubuntu/.env.example "$INSTALL_DIR/.env"
  log "created $INSTALL_DIR/.env from example (review it before exposing publicly)"
fi

log "installing systemd units"
sed "s|/opt/aether|$INSTALL_DIR|g; s|User=aether|User=$SERVICE_USER|g" deploy/ubuntu/aether-host.service > /etc/systemd/system/aether-host.service
sed "s|/opt/aether|$INSTALL_DIR|g; s|User=aether|User=$SERVICE_USER|g" deploy/ubuntu/aether-backend.service > /etc/systemd/system/aether-backend.service
timeout 60 systemctl daemon-reload
timeout 60 systemctl enable aether-host.service aether-backend.service

if [ "$SKIP_NGINX" = "0" ] && command -v nginx >/dev/null 2>&1; then
  log "installing nginx site example"
  sed "s|/opt/aether|$INSTALL_DIR|g" deploy/ubuntu/nginx-aether.conf > /etc/nginx/sites-available/aether
  ln -sf /etc/nginx/sites-available/aether /etc/nginx/sites-enabled/aether
  timeout 30 nginx -t && timeout 30 systemctl reload nginx || log "WARNING: nginx reload failed; check 'nginx -t'"
elif [ "$SKIP_NGINX" = "0" ]; then
  log "nginx not installed; skipping site config (install nginx and copy deploy/ubuntu/nginx-aether.conf manually, or serve dists any way you like)"
fi

chown -R "$SERVICE_USER":"$SERVICE_USER" "$INSTALL_DIR"
chmod 600 "$INSTALL_DIR/.env" || true

if [ "$NO_START" = "0" ]; then
  log "starting services"
  timeout 60 systemctl start aether-backend.service
  sleep 2
  if timeout 15 curl -fsS http://127.0.0.1:8000/api/health >/dev/null; then
    log "backend health OK"
  else
    log "WARNING: backend health check failed; see: journalctl -u aether-backend -n 50"
  fi
fi

log "startup update check:"
timeout 30 ./node_modules/.bin/tsx tools/cli/src/cli.ts update-check --project "$INSTALL_DIR" || true

cat <<EOF

[aether-install] done.
  Editor:  http://127.0.0.1:8080/        (via nginx, localhost only by default)
  Player:  http://127.0.0.1:8080/player/
  Backend: http://127.0.0.1:8000/api/health
  Status:  systemctl status aether-backend
  Logs:    journalctl -u aether-backend -f
  Update:  sudo bash $INSTALL_DIR/deploy/ubuntu/update.sh

Security: services bind 127.0.0.1 by default. Before any public exposure,
read docs/DEPLOY_UBUNTU.md (TLS + reverse-proxy auth required; the engine
is single-writer local-first with no multi-user auth yet).
EOF
