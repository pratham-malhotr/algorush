-- One simulated account per user. No real money is involved.
CREATE TABLE paper_account (
  user_id text PRIMARY KEY REFERENCES "user" (id) ON DELETE CASCADE,
  state jsonb NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  active boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- The background worker visits only accounts with something running, oldest first.
CREATE INDEX paper_account_active ON paper_account (updated_at) WHERE active;

ALTER TABLE paper_account ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON paper_account TO algorush_user;
CREATE POLICY paper_account_owner ON paper_account TO algorush_user
  USING (user_id = current_setting('app.user_id', true)) WITH CHECK (user_id = current_setting('app.user_id', true));
