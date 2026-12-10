-- 0083 — a feed is either a MESSAGE (goes out exactly as written) or CONTEXT (information for an agent; nothing is sent).
-- Context feeds are saved once at the agent they are for (a part of the bank, or one CSP) and every CSP under it reads them.
ALTER TABLE agent_feed ADD COLUMN mode TEXT NOT NULL DEFAULT 'message' CHECK (mode IN ('message', 'context'));
