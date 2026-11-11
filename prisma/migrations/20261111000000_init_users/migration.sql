-- Accounts (stage B). Idempotent: `prisma migrate deploy` does not wrap this
-- file in a transaction, so a retry after a partial failure must succeed.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outfit_app') THEN
    RAISE EXCEPTION 'Role outfit_app must exist before migrating. See README.';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "users" (
  "id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "deletion_requested_at" TIMESTAMPTZ(6),
  "identity_deleted_at" TIMESTAMPTZ(6),
  CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "users_identity_deleted_after_request"
    CHECK ("identity_deleted_at" IS NULL OR "deletion_requested_at" IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS "idx_users_pending_deletion"
  ON "users" ("deletion_requested_at")
  WHERE "deletion_requested_at" IS NOT NULL;

-- Only the API role reaches the table. RLS without a policy for `anon` or
-- `authenticated` keeps it closed if Supabase's data API ever exposes it.
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "users_api_runtime" ON "users";
CREATE POLICY "users_api_runtime" ON "users"
  FOR ALL TO outfit_app USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE "users" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE "users" TO outfit_app;

-- The runtime role has no DELETE. Personal rows leave only through this
-- function, and only once the identity is gone and the tombstone has outlived
-- any access token issued before the deletion.
CREATE OR REPLACE FUNCTION purge_deleted_users(tombstone_age INTERVAL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  purged INTEGER;
BEGIN
  IF tombstone_age < INTERVAL '1 hour' THEN
    RAISE EXCEPTION 'tombstone_age must cover the access token lifetime';
  END IF;
  DELETE FROM public.users
  WHERE identity_deleted_at IS NOT NULL
    AND identity_deleted_at < now() - tombstone_age;
  GET DIAGNOSTICS purged = ROW_COUNT;
  RETURN purged;
END $$;

REVOKE ALL ON FUNCTION purge_deleted_users(INTERVAL) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_deleted_users(INTERVAL) TO outfit_app;

-- Supabase grants its API roles access to new objects by default.
DO $$
DECLARE
  api_role TEXT;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE public.users FROM %I', api_role);
      EXECUTE format(
        'REVOKE ALL ON FUNCTION public.purge_deleted_users(INTERVAL) FROM %I',
        api_role
      );
    END IF;
  END LOOP;
END $$;
