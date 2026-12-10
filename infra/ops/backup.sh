#!/bin/bash
# Backup of TARA's database (cron: 02:00 every night, plus 08:00, 14:00 and 20:00 — so at most 6 hours of work can be lost).
#  - takes a consistent copy with SQLite's own online backup (safe while TARA is running)
#  - CHECKS the copy with SQLite's integrity check — an unchecked backup is a hope, not a backup
#  - keeps the stored secrets file next to it
#  - keeps the 02:00 copy of every night for 14 days, the other copies of the day for 2 days, and one copy per week (Sunday) for 8 weeks
#    (hard links: no extra space until the daily one expires)
#  - also saves the senders (WhatsApp, email, Login Day): their scripts, the 'already sent today' state files, the daily sheets, and the rack
#    cron lines for them. Their .env (passwords and API keys) is deliberately NOT copied — keep those in a password manager.
#  - writes backup_status.json where the Ops Watchdog reads it, so a failed, old, damaged or cut-short backup raises an alarm
# Settings can be overridden with environment variables (used for testing): TARA_DB, BACKUP_DIR, BACKUP_STATUS, TARA_SECRETS.
set -u
DB="${TARA_DB:-/home/shumit/ORCH_NEW/repo/data/app.db}"
DIR="${BACKUP_DIR:-/home/shumit/ORCH_NEW/backups}"
STATUS="${BACKUP_STATUS:-/home/shumit/ORCH_NEW/repo/data/ops_feed/backup_status.json}"
SECRETS="${TARA_SECRETS:-/home/shumit/ORCH_NEW/repo/data/secrets.enc}"
SENDERS_PARENT="${TARA_SENDERS_PARENT:-/home/shumit/ORCH_NEW}"

stamp="$(date +%F-%H%M)"
out="$DIR/app-$stamp.db"
tmp="$out.partial"
mkdir -p "$DIR" "$(dirname "$STATUS")"

# writes the status file in one move, so the watchdog never reads half of it
write_status() { # status file bytes live_bytes integrity detail
  python3 - "$STATUS" "$@" <<'PY'
import json, os, sys, datetime
path, status, file, nbytes, live, integrity, detail = sys.argv[1:8]
tz = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
doc = {"status": status, "at": datetime.datetime.now(tz).isoformat(timespec="seconds"), "file": file,
       "bytes": int(nbytes or 0), "live_bytes": int(live or 0), "integrity": integrity, "detail": detail}
tmp = path + ".tmp"
with open(tmp, "w") as f:
    json.dump(doc, f)
os.replace(tmp, path)
PY
}

live_bytes="$(stat -c%s "$DB" 2>/dev/null || echo 0)"

if ! err="$(sqlite3 "$DB" ".backup '$tmp'" 2>&1)"; then
  rm -f "$tmp"
  write_status failed "" 0 "$live_bytes" "" "sqlite3 .backup failed: ${err:0:200}"
  echo "$(date -Is) BACKUP FAILED: $err" >&2
  exit 1
fi

integrity="$(sqlite3 "$tmp" 'PRAGMA integrity_check;' 2>&1 | head -1)"
bytes="$(stat -c%s "$tmp")"
if [ "$integrity" != "ok" ]; then
  mv "$tmp" "$out.BAD"      # kept for a look, never counted as a good backup, never used by retention below
  write_status ok "$(basename "$out.BAD")" "$bytes" "$live_bytes" "$integrity" ""
  echo "$(date -Is) BACKUP DID NOT PASS THE INTEGRITY CHECK: $integrity" >&2
  exit 2
fi
mv "$tmp" "$out"
[ -f "$SECRETS" ] && cp -p "$SECRETS" "$DIR/secrets-$stamp.enc"

# the senders' own files: without their 'already sent' state a rebuilt server could send today's messages a second time.
# Not part of the pass/fail of the database backup: a problem here is reported but never blocks it.
if [ -d "$SENDERS_PARENT/senders" ]; then
  tar czf "$DIR/senders-$stamp.tgz" -C "$SENDERS_PARENT" --exclude='apps/senders/jobs/.venv' --exclude='apps/senders/jobs/__pycache__' --exclude='apps/senders/jobs/*.log'       --exclude='apps/senders/jobs/.env' --exclude='apps/senders/jobs/.env.*' --exclude='apps/senders/jobs/.*.lock' senders 2>/dev/null     || echo "$(date -Is) warning: could not save the senders folder" >&2
fi
crontab -l 2>/dev/null | grep -E 'ORCH_NEW' > "$DIR/cron-$stamp.txt" || true
# the same lines, where TARA's Schedule page reads them (so the page always shows what the rack really does)
crontab -l 2>/dev/null | grep -E 'ORCH_NEW|tara_mirror' | grep -v '^#' > "$(dirname "$STATUS")/rack_schedule.txt.tmp" && mv "$(dirname "$STATUS")/rack_schedule.txt.tmp" "$(dirname "$STATUS")/rack_schedule.txt" || true

# one copy per week (Sunday) kept for 8 weeks; hard link, so it costs nothing until the daily file is deleted
if [ "$(date +%u)" = "7" ]; then ln -f "$out" "$DIR/weekly-$(date +%F).db"; fi

find "$DIR" -name 'app-*-0200.db' -mtime +14 -delete
find "$DIR" -name 'app-*.db' -not -name 'app-*-0200.db' -mtime +2 -delete
find "$DIR" -name 'secrets-*.enc' -mtime +30 -delete
find "$DIR" \( -name 'senders-*.tgz' -o -name 'cron-*.txt' \) -mtime +14 -delete
find "$DIR" -name 'weekly-*.db' -mtime +56 -delete
find "$DIR" -name 'app-*.partial' -mtime +1 -delete

write_status ok "$(basename "$out")" "$bytes" "$live_bytes" "ok" ""
echo "$(date -Is) backup ok: $(basename "$out") ($bytes bytes, integrity ok)"
