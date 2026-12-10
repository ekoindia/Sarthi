-- 0071_contact_consent.sql — who must NOT be contacted, per business and channel.
-- One row per (business, channel, contact). `contact` is the normalised address: an email in lower case, or the last 10 digits of a phone.
-- channel 'all' blocks every channel. A person who opts back in has their row set to 'opted_in' (history is kept in reason/source).
CREATE TABLE contact_consent (
  business_id TEXT NOT NULL REFERENCES business(id),
  channel     TEXT NOT NULL CHECK (channel IN ('whatsapp','email','call','sms','all')),
  contact     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('opted_out','opted_in')),
  reason      TEXT,
  source      TEXT NOT NULL DEFAULT 'operator',
  created_at  INTEGER NOT NULL,
  created_by  TEXT NOT NULL,
  PRIMARY KEY (business_id, channel, contact)
);
CREATE INDEX contact_consent_contact ON contact_consent (business_id, contact);
