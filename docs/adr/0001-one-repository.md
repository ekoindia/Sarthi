# 0001: One repository, `tara1`, for everything that runs

Date: 2026-12-10. Status: accepted by the owner.

## Context
TARA's code lived in three unversioned places: the app in `ORCH_NEW/repo`, the senders in `ORCH_NEW/senders` (plus an older copy in `repo/scripts/senders`), and the backup scripts beside them. History was kept as `.bak` copies (about 30), some of them copies of `.env` files. There was no git on the rack, no `.dockerignore` (the image once carried 5 GB of data), and no written release or rollback steps.

## Decision
- One git repository, `tara1`, holds the app, the web app, migrations, tests, docs, the senders and the rack scripts.
- Secrets, databases, state folders and logs are never in git (`.gitignore`, `.dockerignore`, pre-commit scan, CI scan).
- History is git history. `.bak` files are archived outside the repository and removed once git has the history.
- Changes follow `docs/runbooks/SDLC.md`; production changes only on an explicit "deploy".
- The running TARA is not touched by creating the repository. Production keeps running from `ORCH_NEW/repo` until a deploy is done from `tara1`.

## Consequences
- Anything can be rolled back to a tagged commit.
- The senders and the app can be changed together and reviewed together.
- Two copies exist during the switch-over; the old folders are archived after the first successful deploy from `tara1`, not before.
