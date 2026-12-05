#!/usr/bin/env bash
# Example 06 — Backend quickstart over HTTP (the editor's transport).
# Start the backend first (from the repo root):
#   AETHER_DATA_DIR=/tmp/aether-data AETHER_DEV=1 \
#     services/backend/.venv/bin/uvicorn app.main:app --app-dir services/backend --host 127.0.0.1 --port 8000
# AETHER_DEV=1 enables GET /api/dev/session, which returns the local token.
# Without it, read the token from <data-dir>/backend-token (mode 0600).
set -euo pipefail
BASE="${AETHER_BASE:-http://127.0.0.1:8000}"

echo "== health (public) =="
curl -s "$BASE/api/health"; echo

TOKEN=$(curl -s "$BASE/api/dev/session" | python3 -c "import sys,json; print(json.load(sys.stdin)['token'])")
AUTH=(-H "X-Aether-Token: $TOKEN" -H "Content-Type: application/json")

echo "== create project =="
PROJECT_ID=$(curl -s "${AUTH[@]}" -X POST "$BASE/api/projects" -d '{"name":"Guide Demo"}' | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])")
echo "project: $PROJECT_ID"

echo "== create scene =="
SCENE_ID=$(curl -s "${AUTH[@]}" -X POST "$BASE/api/projects/$PROJECT_ID/scenes" -d '{"name":"First Scene"}' | python3 -c "import sys,json; print(json.load(sys.stdin)['id'])")
echo "scene: $SCENE_ID"

echo "== open scene (starts the Core Host) =="
curl -s "${AUTH[@]}" -X POST "$BASE/api/scenes/$SCENE_ID/open"; echo

echo "== read state -> revision for baseRevision =="
REV=$(curl -s "${AUTH[@]}" "$BASE/api/scenes/$SCENE_ID/state" | python3 -c "import sys,json; print(json.load(sys.stdin)['revision'])")
echo "revision: $REV"

echo "== submit entity.create =="
curl -s "${AUTH[@]}" -X POST "$BASE/api/scenes/$SCENE_ID/commands" -d "{
  \"command\": {
    \"commandId\": \"curl-1\", \"actor\": \"owner\", \"baseRevision\": $REV,
    \"type\": \"entity.create\",
    \"params\": {\"entityId\": \"hero\", \"name\": \"Hero\"}
  }
}"; echo

echo "== undo =="
curl -s "${AUTH[@]}" -X POST "$BASE/api/scenes/$SCENE_ID/undo" -d '{}'; echo

echo "== history =="
curl -s "${AUTH[@]}" "$BASE/api/scenes/$SCENE_ID/history?limit=5"; echo
