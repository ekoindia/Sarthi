#!/usr/bin/env python3
"""
Mirrors the rack server's csp_data.db into TARA's data folder so TARA's Ops
Watchdog can read it live (read-only) from inside its container.

Why a mirror and not a mount: the container can only reach what is inside
the folders it already mounts, and the source lives in dashboard_agent/ next
to credential/token files that must never be exposed to the app. Copying just
this one file keeps the exposure to exactly the data TARA is meant to use.

Safe by construction:
  - the source is opened READ-ONLY (never written, never locked for long);
  - the copy uses SQLite's own backup API, so it is a consistent snapshot even
    if the daily rebuild is mid-write;
  - the mirror is built in a temp file and renamed into place atomically, so
    TARA never sees a half-written database;
  - the mirror keeps the SOURCE file's modification time, so a "this data is
    X hours old" check measures the real source, not the copy time;
  - unchanged source -> nothing is copied.

Run from cron every 10 minutes. Exits 0 even when there is nothing to do.
"""
import os
import sqlite3
import sys
import time

SOURCE = os.environ.get("CSP_DATA_SOURCE", "/home/shumit/sbikisok/dashboard_agent/csp_data.db")
DEST_DIR = os.environ.get("CSP_DATA_DEST_DIR", "/home/shumit/ORCH_NEW/repo/data/ops_feed")
DEST = os.path.join(DEST_DIR, "csp_data.db")


def main():
    try:
        src_stat = os.stat(SOURCE)
    except OSError as e:
        print(f"{time.strftime('%F %T')} source unreadable: {e}", file=sys.stderr)
        return 1

    if os.path.exists(DEST) and abs(os.stat(DEST).st_mtime - src_stat.st_mtime) < 1:
        return 0  # already mirrored this exact version

    os.makedirs(DEST_DIR, exist_ok=True)
    tmp = DEST + ".tmp"
    if os.path.exists(tmp):
        os.remove(tmp)

    src = sqlite3.connect(f"file:{SOURCE}?mode=ro", uri=True, timeout=30)
    dst = sqlite3.connect(tmp)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()

    os.chmod(tmp, 0o644)
    os.utime(tmp, (src_stat.st_atime, src_stat.st_mtime))
    os.replace(tmp, DEST)
    print(f"{time.strftime('%F %T')} mirrored {os.path.getsize(DEST)} bytes (source mtime {time.ctime(src_stat.st_mtime)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
