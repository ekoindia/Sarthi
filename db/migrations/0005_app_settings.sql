-- 0005_app_settings.sql — non-secret app settings (Verify-gate item #3, Task a).
-- Stores the LLM provider selection and the OpenRouter model — configuration, not
-- secrets, and must be auditable (docs/architecture/llm-provider-architecture.md §5). Actual API
-- keys never live here; they live in the encrypted data/secrets.enc file
-- (apps/server/src/settings/secrets.js).
CREATE TABLE IF NOT EXISTS app_setting (
  key        TEXT PRIMARY KEY,     -- e.g. 'llm.provider', 'llm.openrouter.model'
  value      TEXT,
  updated_at INTEGER NOT NULL,
  updated_by TEXT                  -- actor.userId
);
