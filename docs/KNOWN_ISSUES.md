# Known issues

Written 2026-12-10 when the repository was created. An item leaves this file when it is fixed or decided.

| # | Issue | Impact | Next step |
|---|---|---|---|
| 1 | `AgentMapPage` and `CommissionPage` were built but never mounted (now in `legacy/web-unmounted/`) | none for users today; they never appeared | owner decides: mount or retire |
| 2 | Three stale tests (now in `legacy/stale-tests/`) | none; they were already failing | rewrite or delete |
| 3 | The AI writer is off whenever the container's Claude login has expired (`ORCH_NEW/claude_home`) | leader replies are a plain acknowledgement | log in again, see `docs/runbooks/RELEASE.md` |
| 4 | Leader feedback ("Dear Team", "Vimal Sir") is not applied in the report greeting | leaders see the wrong greeting | `docs/leader-instructions.md`, first work item |
| 5 | The package is still named `goal-based-agent-builder` | cosmetic | rename in a PR when convenient |
| 6 | Two copies exist until the first deploy from this repository: `ORCH_NEW/repo` and `ORCH_NEW/senders` (live) and `tara1` | confusion risk | after the first successful deploy from `tara1`, archive the live folders |

| 7 | tools/__tests__/seedData.test.js and seedAcceptance.test.js were never part of npm test; seedData has one failing check ("non-trivial progress": the sample seed has no at_risk goal) | none for users | fix the seed data or the test, then add it to the npm test list |
