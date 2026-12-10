-- 0074_orders_outbox_business.sql — orders and the local message record now say which business they belong to (tenant scoping, item 8).
-- Existing rows keep an empty business_id (they predate this); new rows carry it.
ALTER TABLE orders ADD COLUMN business_id TEXT REFERENCES business(id);
ALTER TABLE outbox ADD COLUMN business_id TEXT REFERENCES business(id);
CREATE INDEX orders_business ON orders (business_id);
CREATE INDEX outbox_business ON outbox (business_id);
