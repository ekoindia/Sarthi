# Repository layout

```
apps/
  server/src/      the Node server: one folder per feature (agent, leaders, commission, ...), tests beside the code
  web/             the React app (src/features/<area>), built into apps/server/src/public
  senders/
    jobs/          the cron jobs (daily_*.py, inbox_watch.py, ...) -- deployed to ORCH_NEW/senders by infra/ops/deploy_senders.sh
    mail_server/   Gmail inbox helper scripts
    requirements.txt
db/migrations/     numbered SQL files 0001..N; the only folder the server reads
infra/             Dockerfile, docker-compose.yml, ops/ (backup.sh, crontab.txt, deploy_*.sh, mirror/export scripts)
tools/             developer scripts (build-check, setup, seed, schema docs), lib/, camps/, reports/, hooks/ (secret scan), __tests__/
tests/             end-to-end (Playwright) tests that span server and web
docs/              architecture/ product/ specs/ runbooks/ generated/ adr/  (+ SDLC.md in runbooks)
legacy/            kept for reference, nothing runs from here
```

Rules of thumb
- A new feature: `apps/server/src/<feature>/` + its tests next to it; screens in `apps/web/src/features/<area>/`.
- A database change: a new numbered file in `db/migrations/`; never edit an applied one.
- A cron job: `apps/senders/jobs/`, then `infra/ops/deploy_senders.sh --dry-run`.
- Generated files go in `docs/generated/` (re-create them with the tool that wrote them).
- Docker: build from the repository root: `docker compose -f infra/docker-compose.yml build`.

Where the paths are written in code: the migration folder in each `db.js` (`db/migrations`), the web build output in `apps/web/vite.config.ts`.
