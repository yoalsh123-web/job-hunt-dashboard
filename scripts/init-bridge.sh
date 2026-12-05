#!/usr/bin/env bash
# Usage: scripts/init-bridge.sh <path-to-job-hunt-data-clone> <knowledge-base.md>
set -euo pipefail
DIR=$1; KB=$2; HERE=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$DIR/inbox" "$DIR/cvs"
cp "$HERE/bridge-template/PROMPT.md" "$HERE/bridge-template/README.md" "$DIR/"
cp "$KB" "$DIR/knowledge-base.md"
[ -f "$DIR/inbox/jobs.json" ] || echo '{"updated_at":null,"items":[]}' > "$DIR/inbox/jobs.json"
touch "$DIR/cvs/.gitkeep"
git -C "$DIR" add -A && git -C "$DIR" commit -qm "Initialize job-hunt-data mailbox"
git -C "$DIR" branch -M main
git -C "$DIR" push -q -u origin main && echo "initialized $DIR"
