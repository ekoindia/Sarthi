# Changelog

Newest first. One line per release: what people will notice. Format: `vYYYY.MM.DD-N`.

## Unreleased

## v2026.12.10-3
- Restructure steps 2+3: src/server -> apps/server/src, web -> apps/web, senders -> apps/senders/jobs (+ requirements.txt), migrations -> db/migrations, Dockerfile and compose -> infra/. See docs/architecture/REPO_LAYOUT.md.
- 1997 server/tools tests and 297 web tests pass; the web build and the sender compile check pass. No change to how the live TARA runs.

## v2026.12.10-2
- Restructure step 1: docs sorted into architecture/ product/ specs/ runbooks/ generated/ (links fixed); scripts/ and ops/ merged into tools/ and infra/ops/; three duplicate copies of backup.sh and export_scheme_snapshot.py removed; mail_server moved to apps/senders/.
- tools/__tests__ (build-check, coverage-check) now run in npm test.

## v2026.12.10-1
- Fixed: `migration-runner` test no longer hard-codes the first 40 migrations (works for any count, checks no gaps or duplicates).
- Cleanup: removed the older duplicate `plans/ReviewQueue.tsx` (the app uses `plans/components/ReviewQueue.tsx`).
- Cleanup: moved to `legacy/` (not deleted): three stale tests, and the two screens that were never mounted (`AgentMapPage`, `CommissionPage`). See `legacy/README.md` and `docs/KNOWN_ISSUES.md`.
- Result: 1984 of 1984 tests pass; the whole-app reachability guard is green. No change to how TARA runs.

## v2026.12.10-0 (baseline)
- First commit of the repository `tara1`: a clean copy of the running TARA (server, web app, migrations, tests, docs) and of the senders (WhatsApp, email, leader report, inbox watcher), with secrets, data and `.bak` copies left out.
- New: `docs/runbooks/SDLC.md`, `docs/runbooks/RELEASE.md`, CI workflow, pull request template, pre-commit secret scan, `.dockerignore`.
- Nothing about how TARA runs changed; production still runs from `ORCH_NEW/repo` until the owner says "deploy" from this repository.
