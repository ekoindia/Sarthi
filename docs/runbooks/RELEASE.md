# Release and rollback

Production is the container `orchestrator-new` (image `repo-orchestrator`), reached at https://indev.eko.in/orchestrator/ through nginx.
**Deploy only when the owner has said "deploy".** Never during 10:10–11:45 IST (the daily send chain).

## Before

1. `main` is green in CI and the change was tested on staging.
2. Tag it: `git tag vYYYY.MM.DD-N && git push --tags` (when a remote exists).
3. Back up and **verify** the backup:
   - `infra/ops/backup.sh` (online SQLite backup, integrity-checked, writes `backup_status.json` for the Watchdog).
   - Confirm the newest file in `ORCH_NEW/backups` passes its check. An unchecked backup is a hope, not a backup.
4. Note the current image id (for rollback): `docker inspect orchestrator-new --format '{{.Image}}'`.
5. Read the migrations in this release. If one drops or rewrites data, write the undo down now.

## Deploy

1. Build the image from the tagged commit: `docker compose build` (slow when the server is busy; it builds the web app inside the image, so `apps/web/src` must be in the tree).
2. Start the new container: `docker compose up -d orchestrator`. Migrations run on start.
3. Smoke check: the sign-in page loads, `GET /api/health` answers 200, the dashboard opens, the Watchdog shows no new alarm.
4. Watch the next scheduled run (cron) end to end.

## Rollback

1. Start the previous image (the id from step 4 above): `docker compose up -d` with the old tag.
2. Database: only if a migration in this release changed data in a way the old code cannot read, restore the verified backup taken before deploy. Otherwise leave the data as it is.
3. Write down what happened in `CHANGELOG.md` under the failed tag.

## Senders (cron scripts)

`apps/senders/jobs/` is copied to `ORCH_NEW/senders` by `infra/ops/deploy_senders.sh`. That script copies code only and never touches `.env`, state folders or logs. A sender change is tested with `--preview` (reads and prints, sends nothing) before it goes live.

## Claude login for the AI writer

The container reads its login from `ORCH_NEW/claude_home` (mounted as `/root/.claude`). If the AI writer is off, check `docker exec orchestrator-new /opt/claude_cli/node_modules/.bin/claude auth status` first.
