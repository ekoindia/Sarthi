# legacy/

Nothing here runs, builds or is tested. It is kept so that nothing is lost. Each item says why it is here and what to do with it.
After 90 days without a reason to come back, an item is deleted (git history still has it).

| Item | Why it is here | Decision needed |
|---|---|---|
| `prototype/` | an early prototype, copied from `ORCH_NEW/repo/prototype` | delete if no one needs it |
| `scp_root/` | files from an old copy job, copied from `ORCH_NEW/repo/scp_root` | delete if no one needs it |
| `stale-tests/` | three tests (`messageLog`, `leadership`, `plansRouterVisibility`) that call code that has since moved or been renamed. They already failed before this repository existed | rewrite against the current code, or delete |
| `web-unmounted/agents/AgentMapPage.tsx` (+ test) | a built screen that was never mounted in the app, so users never saw it | mount it in the router, or delete |
| `web-unmounted/commission/CommissionPage.tsx` (+ css, test) | same: built on 2 Nov, never mounted | mount it in the router, or delete |
