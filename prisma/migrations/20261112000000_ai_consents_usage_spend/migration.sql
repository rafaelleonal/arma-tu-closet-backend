-- AI permissions, quotas, spend and idempotency (stage C). Idempotent, like
-- every migration here: it must survive being run again after a partial failure.

-- Personal: explicit, revocable permission per function and provider.
CREATE TABLE IF NOT EXISTS "ai_consents" (
  "user_id" UUID NOT NULL,
  "function" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "revoked_at" TIMESTAMPTZ(6),
  CONSTRAINT "ai_consents_pkey" PRIMARY KEY ("user_id", "function", "provider"),
  CONSTRAINT "ai_consents_user_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE
);

-- Operational: calls per person, function and time window. `function` is
-- 'all' for the per-minute rate, which covers every function together.
CREATE TABLE IF NOT EXISTS "ai_usage" (
  "user_id" UUID NOT NULL,
  "function" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "used" INTEGER NOT NULL DEFAULT 0,
  "reserved" INTEGER NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("user_id", "function", "period"),
  CONSTRAINT "ai_usage_user_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "ai_usage_counts_not_negative" CHECK ("used" >= 0 AND "reserved" >= 0)
);
CREATE INDEX IF NOT EXISTS "idx_ai_usage_expires" ON "ai_usage" ("expires_at");

-- Operational: provider spend per day and per month, in millionths of a dollar.
-- No person appears here.
CREATE TABLE IF NOT EXISTS "ai_spend" (
  "period" TEXT NOT NULL,
  "reserved_microusd" BIGINT NOT NULL DEFAULT 0,
  "actual_microusd" BIGINT NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "ai_spend_pkey" PRIMARY KEY ("period"),
  CONSTRAINT "ai_spend_amounts_not_negative"
    CHECK ("reserved_microusd" >= 0 AND "actual_microusd" >= 0)
);
CREATE INDEX IF NOT EXISTS "idx_ai_spend_expires" ON "ai_spend" ("expires_at");

-- Operational: one row per Idempotency-Key and person. `response` stays NULL
-- for anything derived from a photo.
CREATE TABLE IF NOT EXISTS "idempotency_keys" (
  "user_id" UUID NOT NULL,
  "key" TEXT NOT NULL,
  "function" TEXT NOT NULL,
  "request_hash" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "response" JSONB,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("user_id", "key"),
  CONSTRAINT "idempotency_keys_user_fkey" FOREIGN KEY ("user_id")
    REFERENCES "users" ("id") ON DELETE CASCADE,
  CONSTRAINT "idempotency_keys_state_known"
    CHECK ("state" IN ('in_progress', 'completed', 'failed'))
);
CREATE INDEX IF NOT EXISTS "idx_idempotency_keys_expires"
  ON "idempotency_keys" ("expires_at");

ALTER TABLE "ai_consents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_spend" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "ai_consents_api_runtime" ON "ai_consents";
CREATE POLICY "ai_consents_api_runtime" ON "ai_consents"
  FOR ALL TO outfit_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "ai_usage_api_runtime" ON "ai_usage";
CREATE POLICY "ai_usage_api_runtime" ON "ai_usage"
  FOR ALL TO outfit_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "ai_spend_api_runtime" ON "ai_spend";
CREATE POLICY "ai_spend_api_runtime" ON "ai_spend"
  FOR ALL TO outfit_app USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "idempotency_keys_api_runtime" ON "idempotency_keys";
CREATE POLICY "idempotency_keys_api_runtime" ON "idempotency_keys"
  FOR ALL TO outfit_app USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE "ai_consents" FROM PUBLIC;
REVOKE ALL ON TABLE "ai_usage" FROM PUBLIC;
REVOKE ALL ON TABLE "ai_spend" FROM PUBLIC;
REVOKE ALL ON TABLE "idempotency_keys" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE "ai_consents" TO outfit_app;
GRANT SELECT, INSERT, UPDATE ON TABLE "ai_usage" TO outfit_app;
GRANT SELECT, INSERT, UPDATE ON TABLE "ai_spend" TO outfit_app;
GRANT SELECT, INSERT, UPDATE ON TABLE "idempotency_keys" TO outfit_app;

-- Real deletion of what a person owns, the moment they delete their account.
-- It refuses an account that has not asked to be deleted, so a bug in the API
-- cannot wipe an active one.
CREATE OR REPLACE FUNCTION erase_user_data(target_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = target_user_id AND deletion_requested_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'account has not requested deletion';
  END IF;
  DELETE FROM public.ai_consents WHERE user_id = target_user_id;
  DELETE FROM public.ai_usage WHERE user_id = target_user_id;
  DELETE FROM public.idempotency_keys WHERE user_id = target_user_id;
END $$;

-- Operational rows leave when they expire, and only then.
CREATE OR REPLACE FUNCTION purge_expired_operational_rows()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  removed INTEGER;
  total INTEGER := 0;
BEGIN
  DELETE FROM public.ai_usage WHERE expires_at < now();
  GET DIAGNOSTICS removed = ROW_COUNT;
  total := total + removed;
  DELETE FROM public.idempotency_keys WHERE expires_at < now();
  GET DIAGNOSTICS removed = ROW_COUNT;
  total := total + removed;
  DELETE FROM public.ai_spend WHERE expires_at < now();
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN total + removed;
END $$;

REVOKE ALL ON FUNCTION erase_user_data(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION purge_expired_operational_rows() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION erase_user_data(UUID) TO outfit_app;
GRANT EXECUTE ON FUNCTION purge_expired_operational_rows() TO outfit_app;

-- Supabase grants its API roles access to new objects by default.
DO $$
DECLARE
  api_role TEXT;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format(
        'REVOKE ALL ON TABLE public.ai_consents, public.ai_usage, public.ai_spend, public.idempotency_keys FROM %I',
        api_role
      );
      EXECUTE format('REVOKE ALL ON FUNCTION public.erase_user_data(UUID) FROM %I', api_role);
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.purge_expired_operational_rows() FROM %I',
        api_role
      );
    END IF;
  END LOOP;
END $$;
