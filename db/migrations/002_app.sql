-- Requests run as this role, so row-level security applies to them.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'algorush_user') THEN CREATE ROLE algorush_user NOLOGIN; END IF;
  EXECUTE format('GRANT algorush_user TO %I', current_user);
END $$;
GRANT USAGE ON SCHEMA public TO algorush_user;

CREATE TABLE strategy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  name text NOT NULL,
  definition jsonb NOT NULL,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX strategy_user_updated ON strategy (user_id, updated_at DESC);

CREATE TABLE entitlement (
  user_id text PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
  plan text NOT NULL CHECK (plan IN ('Free', 'Pro', 'Enterprise')),
  expires_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Entries outlive the account they describe, so there is no foreign key.
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  action text NOT NULL,
  target text,
  detail jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_actor ON audit_log (actor, at DESC);
CREATE FUNCTION refuse_audit_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_log is append-only'; END $$;
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_audit_change();

-- One row. Trading starts halted and must be released on purpose.
CREATE TABLE trading_control (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  halted boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO trading_control DEFAULT VALUES;

ALTER TABLE strategy ENABLE ROW LEVEL SECURITY;
ALTER TABLE entitlement ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE trading_control ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON strategy TO algorush_user;
GRANT SELECT ON entitlement TO algorush_user;
GRANT INSERT ON audit_log TO algorush_user;

CREATE POLICY strategy_owner ON strategy TO algorush_user
  USING (user_id = current_setting('app.user_id', true)) WITH CHECK (user_id = current_setting('app.user_id', true));
CREATE POLICY entitlement_owner ON entitlement FOR SELECT TO algorush_user
  USING (user_id = current_setting('app.user_id', true));
CREATE POLICY audit_own_actions ON audit_log FOR INSERT TO algorush_user
  WITH CHECK (actor = current_setting('app.user_id', true));
