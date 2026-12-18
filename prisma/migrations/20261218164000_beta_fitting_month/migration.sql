-- Only the owner can assign a temporary allowance. As for the daily
-- override, outfit_app only has column-specific INSERT and UPDATE grants.
BEGIN;
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS try_on_monthly_limit INTEGER
    CHECK (try_on_monthly_limit BETWEEN 1 AND 620),
  ADD COLUMN IF NOT EXISTS try_on_monthly_until TIMESTAMPTZ(6);
COMMIT;
