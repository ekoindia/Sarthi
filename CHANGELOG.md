# Changelog

Newest first. One line per release: what people will notice. Format: `vYYYY.MM.DD-N`.

## Unreleased

## v2026.12.10-0 (baseline)
- First commit of the repository `tara1`: a clean copy of the running TARA (server, web app, migrations, tests, docs) and of the senders (WhatsApp, email, leader report, inbox watcher), with secrets, data and `.bak` copies left out.
- New: `docs/SDLC.md`, `docs/RELEASE.md`, CI workflow, pull request template, pre-commit secret scan, `.dockerignore`.
- Nothing about how TARA runs changed; production still runs from `ORCH_NEW/repo` until the owner says "deploy" from this repository.
