-- 0078 — files attached to a Workspace message (images, PDFs, plain-text files). They belong to a message of a conversation and are only
-- readable by people who may open that conversation. The agent reads them (images and PDFs as the model's own image/document input;
-- text files as text). The bytes live here so nothing else on the server has to be configured.
CREATE TABLE workspace_attachment (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  message_id  TEXT NOT NULL,
  name        TEXT NOT NULL,
  mime        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  data        BLOB NOT NULL,
  created_by  TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX ix_workspace_attachment_session ON workspace_attachment (session_id, created_at);
CREATE INDEX ix_workspace_attachment_message ON workspace_attachment (message_id);
