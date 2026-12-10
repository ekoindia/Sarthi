# Contributing

Short version: branch, build small, `make check`, pull request, one review, squash-merge, tag.
The full flow, environments, rules and roles are in [`docs/runbooks/SDLC.md`](docs/runbooks/SDLC.md). Releases and rollback: [`docs/runbooks/RELEASE.md`](docs/runbooks/RELEASE.md).

First time in a clone:

```bash
make hooks     # turns on the pre-commit safety check
make setup     # installs dependencies, prepares a local database with sample data
make check     # what CI runs
```

Never commit: `.env` files, databases, `*.bak` copies, keys, tokens. The hook blocks them; if it fires, the file is the problem, not the hook.
