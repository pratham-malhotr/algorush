-- Copies one paper strategy to Binance Spot Testnet while no browser is open.
-- The key is kept only while the run is active, and only testnet keys are accepted.
CREATE TABLE testnet_run (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  state jsonb NOT NULL,
  is_testnet boolean NOT NULL DEFAULT true CHECK (is_testnet),
  sealed_key text,
  active boolean NOT NULL DEFAULT true,
  halted boolean NOT NULL DEFAULT false,
  -- The worker that holds the lease. Another one may take over after it expires.
  lease uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT key_only_while_active CHECK (active = (sealed_key IS NOT NULL))
);
CREATE INDEX testnet_run_active ON testnet_run (updated_at) WHERE active;
CREATE INDEX testnet_run_user ON testnet_run (user_id, created_at DESC);
CREATE UNIQUE INDEX testnet_run_one_per_strategy ON testnet_run (user_id, (state ->> 'paperStrategyId')) WHERE active;

ALTER TABLE testnet_run ENABLE ROW LEVEL SECURITY;
-- Requests can never read the sealed key back, not even the owner's own.
GRANT SELECT (id, user_id, state, active, halted, created_at, updated_at) ON testnet_run TO algorush_user;
GRANT INSERT (id, user_id, state, sealed_key) ON testnet_run TO algorush_user;
GRANT UPDATE (halted, active, sealed_key, state, updated_at) ON testnet_run TO algorush_user;
CREATE POLICY testnet_run_owner ON testnet_run TO algorush_user
  USING (user_id = current_setting('app.user_id', true)) WITH CHECK (user_id = current_setting('app.user_id', true));
