#!/usr/bin/env bash
# One-click push to GitHub (full history). Requires GITHUB_TOKEN env var
# (fine-grained PAT with Contents: Read and write on this repo).
# Usage: GITHUB_TOKEN=... bash scripts/push.sh [branch]
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "GITHUB_TOKEN is not set. Create a fine-grained PAT (Contents: Read and write, this repo only) and run:"
  echo "  GITHUB_TOKEN=<token> bash scripts/push.sh"
  exit 1
fi
BRANCH="${1:-main}"
echo "Pushing $(git rev-parse --short HEAD) -> $BRANCH ..."
GIT_TERMINAL_PROMPT=0 git push "https://x-access-token:${GITHUB_TOKEN}@github.com/zhonglike/project-aether.git" "HEAD:$BRANCH"
echo "Done: https://github.com/zhonglike/project-aether/tree/$BRANCH"
