-- Opt-in staging operation. A rerun in the same UTC month never extends it.
-- Refuse to transfer the allowance, identify anyone in logs or reset spend.
DO $$
DECLARE
  tester uuid;
  deadline timestamptz := (date_trunc('month', now() AT TIME ZONE 'UTC')
    + interval '1 month') AT TIME ZONE 'UTC';
BEGIN
  LOCK TABLE public.ai_usage IN SHARE MODE;
  SELECT DISTINCT user_id INTO STRICT tester
  FROM public.ai_usage WHERE function = 'try-on' AND (used > 0 OR reserved > 0);
  IF EXISTS (SELECT FROM public.users WHERE id <> tester
      AND (try_on_daily_limit IS NOT NULL OR try_on_monthly_until > now()))
    OR NOT EXISTS (SELECT FROM public.ai_usage WHERE user_id = tester
      AND function = 'try-on' AND used > 0 AND expires_at > now()) THEN
    RAISE EXCEPTION 'Cannot confirm a unique active tester';
  END IF;
  UPDATE public.users
    SET try_on_monthly_limit = 620, try_on_monthly_until = deadline
    WHERE id = tester AND try_on_daily_limit = 20
      AND deletion_requested_at IS NULL AND identity_deleted_at IS NULL
      AND created_at < TIMESTAMPTZ '2026-12-18 15:25:00+00';
  IF NOT FOUND THEN RAISE EXCEPTION 'No eligible daily tester'; END IF;
END $$;
