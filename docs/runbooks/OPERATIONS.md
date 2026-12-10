# Running TARA in production

How TARA actually runs, where everything lives, and how to deploy, back up, restore and rebuild it. If the rack server and every laptop were lost, this file, the repo and the off-site secrets are enough to bring TARA back.

## Where it runs

| Piece | Where | Notes |
|---|---|---|
| TARA (API + web app) | Docker container `orchestrator-new` on the rack (`122.176.147.78`, ssh port 2222) | Built from this repo by `infra/Dockerfile` / `infra/docker-compose.yml`; listens on `127.0.0.1:9401` |
| Public address | `https://indev.eko.in/orchestrator/` | nginx on the rack (file `/etc/nginx/sites-available/csp-dashboard`, needs sudo) proxies `/orchestrator/` to `:9401` |
| Database | `/home/shumit/ORCH_NEW/repo/data/app.db` (SQLite), mounted into the container as `/app/data` | Migrations in `db/migrations/` run by themselves at start |
| Backups | `/home/shumit/ORCH_NEW/backups/` | `scripts/ops/backup.sh`, at 02:00, 08:00, 14:00 and 20:00; integrity-checked; the Watchdog alarms if one fails or is old |
| Senders (WhatsApp, email, leader report, RM mails, Login Day, inbox watcher) | `/home/shumit/ORCH_NEW/senders/` (Python venv `.venv`) | Source in `scripts/senders/`; run by cron (`infra/ops/crontab.tara`) |
| Mail server (tara@eko.co.in) | `/home/kapil/gmail-mcp-server/`, port 8077, nginx `/gmail/mcp` | Owned by Kapil's project. TARA's additions (`inbox_tools.py`, `authorize_read.py`) are kept in `apps/senders/mail_server/` |
| Source data | Dashboard database `csp_data.db`, mirrored every 10 min by `infra/ops/mirror_csp_data.py`; SBI scheme snapshot by `scripts/ops/export_scheme_snapshot.py` at 08:50 | Read-only for TARA |
| AI writer | Claude CLI mounted from `/home/shumit/ORCH_NEW/claude_cli`, login in `claude_home` | Off while its login is expired |

## Secrets: where each one lives (never in git)

| Secret | Lives in | Who can rotate |
|---|---|---|
| `SESSION_SECRET`, `APP_SECRET` | `/home/shumit/ORCH_NEW/repo/.env` (container `env_file`) | Rack admin. Rotating `SESSION_SECRET` signs everyone out |
| AI/LLM provider keys | Encrypted in `data/secrets.enc` (set in TARA under Settings) | An operator in TARA |
| Senders: TARA operator login, mail API key, Voxbot keys | `/home/shumit/ORCH_NEW/senders/.env` (template: `scripts/senders/.env.example`) | Rack admin |
| Gmail OAuth tokens for tara@eko.co.in | `/home/kapil/gmail-mcp-server/token.json` (send), `token_read.json` (read + send) | The owner of tara@eko.co.in, via `authorize_read.py` |
| Claude CLI login | `/home/shumit/ORCH_NEW/claude_home` | The account owner, with `claude login` |

Keep a copy of every `.env` in the company password manager. `backup.sh` deliberately does not copy them.

## Deploy

Rule: deploy only on the owner's explicit "deploy", with tests passing and a fresh backup.

1. Run the tests: `npm test`, plus `npm --prefix web test`. GitHub runs the same on every push (`.github/workflows/ci.yml`).
2. Bundle and copy the code:
   ```bash
   tar czf ../tara_deploy_ss.tgz --exclude=apps/server/src/public --exclude=node_modules migrations src apps/web/src scripts docs
   scp -P 2222 ../tara_deploy_ss.tgz <user>@122.176.147.78:/home/shumit/ORCH_NEW/deploy_staging/
   ```
3. Deploy on the rack: `bash /home/shumit/ORCH_NEW/repo/scripts/ops/deploy_rack.sh`. It backs up first and stops if the backup fails; then it builds, restarts and checks health.
4. Sender changes: copy the changed `scripts/senders/*.py` to `/home/shumit/ORCH_NEW/senders/`. Keep a `.bak_<reason>` of the old file first.

The Docker image no longer contains `data/` or `.env` (`.dockerignore`, 8 Dec 2026). Before that, every image carried a 5.2 GB copy of the database, which made builds take 10–15 minutes.

## Restore

```bash
docker compose -f /home/shumit/ORCH_NEW/repo/docker-compose.yml stop orchestrator
cp /home/shumit/ORCH_NEW/repo/data/app.db /home/shumit/ORCH_NEW/repo/data/app.db.before-restore
cp /home/shumit/ORCH_NEW/backups/app-YYYY-MM-DD-HHMM.db /home/shumit/ORCH_NEW/repo/data/app.db
rm -f /home/shumit/ORCH_NEW/repo/data/app.db-wal /home/shumit/ORCH_NEW/repo/data/app.db-shm
docker compose -f /home/shumit/ORCH_NEW/repo/docker-compose.yml start orchestrator
```

Restoring the senders' "already sent today" state matters as much as the database: without it, a rebuilt server could send today's messages a second time. It's in `backups/senders-<stamp>.tgz`.

## Rebuild the rack from nothing

1. Install Docker, Python 3, sqlite3 and nginx. Clone this repo to `/home/shumit/ORCH_NEW/repo`.
2. Put back `.env`, `data/` (latest backup) and `data/secrets.enc`.
3. `docker compose up -d --build`.
4. Senders: copy `scripts/senders/` to `/home/shumit/ORCH_NEW/senders/`, create the venv (`python3 -m venv .venv && .venv/bin/pip install requests mcp`), restore their `.env` and the state folders from `backups/senders-*.tgz`.
5. Cron: install the lines in `infra/ops/crontab.tara`.
6. nginx: proxy `/orchestrator/` to `127.0.0.1:9401`, with the login rate limit. See the current site file.

## The daily schedule (IST)

See `infra/ops/crontab.tara` for the exact lines. In order:
- **08:50:** SBI scheme snapshot.
- **09:50:** source sync, then the forecast.
- **11:00:** sheet syncs, RM morning mails.
- **11:10:** WhatsApp send.
- **11:20:** daily CSP email.
- **12:00:** leader report, checked by the Watchdog first and held if its figures don't match; RM noon mails at 12:05.
- **Every 2 h, 09:05–21:05:** inbox watcher.
- **Every 5 min:** email queue.
- **02:00, 08:00, 14:00, 20:00:** backups.
