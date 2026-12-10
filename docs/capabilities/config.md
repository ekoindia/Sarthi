# Config & secrets (Factory capability pack)

Read ALL configuration through a single `config` module — never scatter
`process.env` reads across the codebase. Secrets are supplied as environment
variables; Factory injects them from an encrypted per-app vault at Build&Run / Ship,
so nothing sensitive is committed and `.env` never has to be hand-edited.

## The config module to implement
```ts
// config.ts — the ONE place that reads env. Validate + default here.
function required(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error('Missing required env var: ' + name)
  return v
}
export const config = {
  port: Number(process.env.PORT ?? 3001),
  databaseFile: process.env.DATABASE_FILE ?? 'data/app.db',
  // A signed-session secret — Factory auto-provisions this into the vault.
  sessionSecret: required('SESSION_SECRET'),
  // Add app-specific secrets here (read via required()/process.env), then document
  // them in .env.example. The user sets real values in Factory's Secrets panel.
}
```

## .env.example
List every var the app needs (no real values). Factory reads this to know which
secrets to prompt for and injects the vault's values at run/ship.
