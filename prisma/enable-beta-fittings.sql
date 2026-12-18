-- Deliberate staging operation, never run as a migration. Return no identity.
-- Fail closed on an empty, stale, ambiguous, deleted or already reassigned cohort.
DO $$
DECLARE
  tester uuid;
BEGIN
  LOCK TABLE public.ai_usage IN SHARE MODE;
  SELECT DISTINCT user_id INTO STRICT tester
  FROM public.ai_usage WHERE function = 'try-on' AND (used > 0 OR reserved > 0);
  IF EXISTS (SELECT FROM public.users WHERE try_on_daily_limit IS NOT NULL AND id <> tester)
    OR NOT EXISTS (SELECT FROM public.ai_usage WHERE user_id = tester
      AND function = 'try-on' AND used > 0 AND expires_at > now()) THEN
    RAISE EXCEPTION 'Cannot confirm a unique active tester';
  END IF;
  UPDATE public.users SET try_on_daily_limit = 20
    WHERE id = tester AND deletion_requested_at IS NULL AND identity_deleted_at IS NULL
    AND created_at < TIMESTAMPTZ '2026-12-18 15:25:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'No eligible tester'; END IF;
END $$;
