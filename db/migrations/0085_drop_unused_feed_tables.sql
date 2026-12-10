-- Five tables created in 0082 were never written by any code: what an operator feeds is kept as context_item (+ agent_feed, feed_hop),
-- so they are removed rather than left as empty scaffolding. contact_log stays: the gateway writes it.
DROP TABLE IF EXISTS feed_reply;
DROP TABLE IF EXISTS feed_delivery;
DROP TABLE IF EXISTS agent_feed_audience;
DROP TABLE IF EXISTS agent_feed_scope;
DROP TABLE IF EXISTS contact_limit;
