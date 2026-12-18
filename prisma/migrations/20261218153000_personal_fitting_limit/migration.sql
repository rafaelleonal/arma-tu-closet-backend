-- Optional owner-managed beta allowance. The application can read, never grant it.
BEGIN;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS try_on_daily_limit INTEGER
  CHECK (try_on_daily_limit BETWEEN 1 AND 20);
REVOKE INSERT, UPDATE ON TABLE public.users FROM outfit_app;
GRANT INSERT (id, created_at, deletion_requested_at, identity_deleted_at),
      UPDATE (deletion_requested_at, identity_deleted_at) ON TABLE public.users TO outfit_app;
COMMIT;
