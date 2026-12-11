-- Run once as a migration owner distinct from the web runtime role.
BEGIN;
CREATE SCHEMA omh_hosted;
REVOKE ALL ON SCHEMA omh_hosted FROM PUBLIC;

CREATE TABLE omh_hosted.records (
  account_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN (
    'chat', 'task', 'workflow', 'schedule', 'skill', 'memory', 'log', 'settings', 'mcp'
  )),
  id uuid NOT NULL,
  payload jsonb NOT NULL CHECK (
    jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 32768
  ),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (account_id, kind, id)
);
CREATE INDEX records_recent ON omh_hosted.records
  (account_id, kind, updated_at DESC, id DESC);

REVOKE ALL ON TABLE omh_hosted.records FROM PUBLIC;
ALTER TABLE omh_hosted.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE omh_hosted.records FORCE ROW LEVEL SECURITY;
CREATE POLICY account_boundary ON omh_hosted.records
  FOR ALL
  USING (account_id = NULLIF(current_setting('omh.account_id', true), '')::uuid)
  WITH CHECK (account_id = NULLIF(current_setting('omh.account_id', true), '')::uuid);
COMMIT;
