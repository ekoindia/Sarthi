## What and why
<!-- One or two lines: what was wrong or wanted, and how we will know it is fixed. -->

## Checklist (the definition of done)
- [ ] `make check` passes (secret scan, tests, web build)
- [ ] A new behaviour has a test, or the PR says why not
- [ ] A new migration is a new numbered file; no applied migration was edited
- [ ] No secrets, `.env`, database or `.bak` files
- [ ] Nothing here can message a real CSP, RM or leader from a test
- [ ] Docs and `CHANGELOG.md` updated if people will notice the change
- [ ] Senders changed? Tested with `--preview`

## How it was tested
<!-- Commands run, pages clicked, screenshots. -->

## Rollback
<!-- Revert this PR; or the extra step if a migration needs one. -->
