-- 0066 — TARA's own messaging "Channels" are gone: WhatsApp and email are sent by the platform senders on the rack over MCP.
-- The per-business credential table (SMTP / goinfinito) and the circuit-breaker table that went with it are no longer used.
DROP TABLE IF EXISTS business_channel_setting;
DROP TABLE IF EXISTS channel_provider_health;
