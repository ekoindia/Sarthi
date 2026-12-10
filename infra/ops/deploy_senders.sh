#!/bin/bash
# Copies the sender CODE from this repository to where cron runs it (ORCH_NEW/senders).
# Never touches: .env, *_state folders, logs, email_sheets, .venv. Run with --dry-run first.
# Only the owner says when a sender change goes live; test it first with `python <script>.py --preview`.
set -eu
SRC="$(cd "$(dirname "$0")/../.." && pwd)/apps/senders/jobs/"
DST="${SENDERS_DIR:-/home/shumit/ORCH_NEW/senders}/"
opt=""
[ "${1:-}" = "--dry-run" ] && opt="--dry-run"
rsync -av $opt \
  --include='*.py' --include='*.txt' --include='*.md' --include='*.example' \
  --exclude='*' \
  "$SRC" "$DST"
echo "done ${opt:+(dry run: nothing copied)}"
