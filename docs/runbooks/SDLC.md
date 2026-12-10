# How we build and ship TARA (the SDLC)

One page, the same for every change, big or small. If a step is skipped, the change is not done.

## 1. Where things live

| What | Where |
|---|---|
| This repository (the only source of truth) | `/home/shumit/ORCH_NEW/tara1` (git, branch `main`) |
| Server code | `apps/server/src/<feature>/` (one folder per feature) |
| Web app | `apps/web/src/features/<feature>/` |
| Database changes | `db/migrations/` (numbered, forward-only) |
| Senders (WhatsApp, email, leader report, inbox) | `apps/senders/jobs/` (code only; their `.env` and state stay on the rack) |
| Rack scripts (backup, snapshots, crontab copy) | `ops/` |
| Everything we decided, and why | `docs/` (decisions in `docs/adr/`) |
| Old experiments kept for reference only | `legacy/` (nothing runs from here) |
| Secrets | **never in git.** `.env` files and `data/secrets.enc` stay on the server; keep a copy in the password manager. |

## 2. Environments

| Environment | What it is | Who changes it |
|---|---|---|
| local | a laptop or the rack, `make setup && npm run dev`, its own SQLite file | anyone |
| staging | `ORCH_NEW/deploy_staging`, a copy of production data is NOT used; seeded demo data only | after a merged PR |
| production | container `orchestrator-new`, https://indev.eko.in/orchestrator/ | only on an explicit "deploy" from the owner |

## 3. The flow of one change

1. **Write it down.** One line: what is wrong or wanted, and how we will know it is fixed.
2. **Branch** from `main`: `feat/<short-name>`, `fix/<short-name>`, `docs/<short-name>`, `chore/<short-name>`.
3. **Build it small.** Commit often. Messages in the form `type: what changed` (`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`).
4. **Check locally:** `make check` (unit tests, web build, secret scan). The pre-commit hook (`make hooks`, once) blocks secrets, `.env`, `.db` and `.bak` files.
5. **Pull request** into `main`, using the template. One person other than the author reviews it. The checklist in the template is the definition of done.
6. **CI** (`.github/workflows/ci.yml`) must pass: tests, web build, secret scan, migration numbering check.
7. **Merge** (squash). `main` is always deployable.
8. **Release:** tag `vYYYY.MM.DD-N` on `main`, add a line to `CHANGELOG.md`.
9. **Staging first:** build the image with that tag, run it on staging, click through the pages the change touches.
10. **Production, only on "deploy":** see `docs/runbooks/RELEASE.md` (backup and integrity check first; never inside 10:10–11:45 IST, the daily send chain).
11. **After:** watch the Ops Watchdog and the 12:00 leader report. If anything is wrong, roll back first, investigate second.

## 4. Rules that do not bend

- **Database:** a migration is a new numbered file; an applied migration is never edited. Test it on a copy of the production database before release. Take a backup and verify it before deploy.
- **Real messages:** nothing is sent to CSPs, RMs or leaders from a test. Tests use `.test` addresses and test numbers.
- **Secrets:** never committed, never pasted in chat or tickets. A leaked key is rotated the same day.
- **Numbers:** a figure that leaders see is recounted by the Watchdog from the database before it goes out. Do not bypass it.
- **No `.bak` copies:** git is the history. To keep something, commit it or tag it.
- **Leader feedback is a requirement.** Each reply from a leader about wording or content becomes a line in `docs/leader-instructions.md` and every later mail follows it.

## 5. Roles

| Role | Does |
|---|---|
| Owner | decides what is built, says "deploy" and "push", holds secrets |
| Developer | branches, builds, tests, opens PRs |
| Reviewer | reads the diff, runs it if the risk is high, approves or asks for changes |
| TARA agents | never merge or deploy; they only open drafts and report |

## 6. Cleanup rule

Anything not used for 90 days and not referenced by a cron line, a doc or a test is moved to `legacy/` first, and deleted one release later.
