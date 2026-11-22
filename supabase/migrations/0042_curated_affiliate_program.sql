-- Make the affiliate program curated. An account must apply, accept the
-- affiliate terms, and be approved before its referral code can attribute a
-- writer or earn commission.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS affiliate_status TEXT NOT NULL DEFAULT 'not_applied',
  ADD COLUMN IF NOT EXISTS affiliate_approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS affiliate_terms_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS affiliate_terms_version TEXT;

ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_affiliate_status_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_affiliate_status_check
  CHECK (affiliate_status IN ('not_applied', 'pending', 'approved', 'declined', 'suspended'));

ALTER TABLE public.affiliate_applications
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS terms_version TEXT;

ALTER TABLE public.affiliate_applications DROP CONSTRAINT IF EXISTS affiliate_applications_platform_check;
ALTER TABLE public.affiliate_applications
  ADD CONSTRAINT affiliate_applications_platform_check
  CHECK (platform IN ('YouTube', 'TikTok', 'Instagram', 'X', 'Substack', 'Blog', 'Podcast', 'Other'));

CREATE INDEX IF NOT EXISTS affiliate_applications_user_idx
  ON public.affiliate_applications(user_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS affiliate_applications_pending_user_idx
  ON public.affiliate_applications(user_id)
  WHERE status = 'pending' AND user_id IS NOT NULL;

-- Preserve any historic approved applications if this migration is installed
-- over a database that already reviewed applicants.
UPDATE public.profiles AS profile
SET affiliate_status = 'approved',
    affiliate_approved_at = COALESCE(profile.affiliate_approved_at, application.reviewed_at, now()),
    affiliate_terms_accepted_at = COALESCE(profile.affiliate_terms_accepted_at, application.terms_accepted_at),
    affiliate_terms_version = COALESCE(profile.affiliate_terms_version, application.terms_version),
    updated_at = now()
FROM public.affiliate_applications AS application
WHERE application.user_id = profile.id
  AND application.status = 'approved';

CREATE OR REPLACE FUNCTION public.submit_affiliate_application(
  p_user_id UUID,
  p_name TEXT,
  p_email TEXT,
  p_platform TEXT,
  p_url TEXT,
  p_audience_size TEXT,
  p_about TEXT,
  p_terms_version TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_application_id UUID;
  v_accepted_at TIMESTAMPTZ := now();
BEGIN
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'profile_not_found');
  END IF;
  IF lower(v_profile.email) <> lower(trim(p_email)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'email_mismatch');
  END IF;
  IF v_profile.affiliate_status = 'approved' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_approved');
  END IF;
  IF v_profile.affiliate_status = 'suspended' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'account_suspended');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.affiliate_applications
    WHERE user_id = p_user_id AND status = 'pending'
  ) THEN
    RETURN jsonb_build_object('ok', true, 'already_submitted', true);
  END IF;

  INSERT INTO public.affiliate_applications (
    user_id, name, email, platform, url, audience_size, about,
    terms_accepted_at, terms_version
  ) VALUES (
    p_user_id, p_name, lower(trim(p_email)), p_platform, p_url,
    p_audience_size, p_about, v_accepted_at, p_terms_version
  )
  RETURNING id INTO v_application_id;

  UPDATE public.profiles
  SET affiliate_status = 'pending',
      affiliate_terms_accepted_at = v_accepted_at,
      affiliate_terms_version = p_terms_version,
      updated_at = now()
  WHERE id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'application_id', v_application_id);
END;
$$;

REVOKE ALL ON FUNCTION public.submit_affiliate_application(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_affiliate_application(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.review_affiliate_application(
  p_application_id UUID,
  p_decision TEXT,
  p_admin_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_application public.affiliate_applications%ROWTYPE;
BEGIN
  IF p_decision NOT IN ('approved', 'declined') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  END IF;

  SELECT * INTO v_application
  FROM public.affiliate_applications
  WHERE id = p_application_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'application_not_found');
  END IF;
  IF v_application.user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'application_not_linked');
  END IF;
  IF v_application.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'application_already_reviewed');
  END IF;

  UPDATE public.affiliate_applications
  SET status = p_decision,
      reviewed_at = now(),
      admin_note = left(NULLIF(trim(COALESCE(p_admin_note, '')), ''), 1000)
  WHERE id = p_application_id;

  UPDATE public.profiles
  SET affiliate_status = p_decision,
      affiliate_approved_at = CASE WHEN p_decision = 'approved' THEN now() ELSE NULL END,
      affiliate_terms_accepted_at = v_application.terms_accepted_at,
      affiliate_terms_version = v_application.terms_version,
      updated_at = now()
  WHERE id = v_application.user_id;

  RETURN jsonb_build_object(
    'ok', true,
    'user_id', v_application.user_id,
    'name', v_application.name,
    'email', v_application.email,
    'decision', p_decision
  );
END;
$$;

REVOKE ALL ON FUNCTION public.review_affiliate_application(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_affiliate_application(UUID, TEXT, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.set_affiliate_account_status(
  p_user_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_status NOT IN ('approved', 'suspended') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_status');
  END IF;

  UPDATE public.profiles
  SET affiliate_status = p_status,
      affiliate_approved_at = CASE
        WHEN p_status = 'approved' THEN COALESCE(affiliate_approved_at, now())
        ELSE affiliate_approved_at
      END,
      updated_at = now()
  WHERE id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'profile_not_found');
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', p_status);
END;
$$;

REVOKE ALL ON FUNCTION public.set_affiliate_account_status(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_affiliate_account_status(UUID, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.claim_affiliate_referral(
  p_referred_id UUID,
  p_code TEXT,
  p_source TEXT DEFAULT 'affiliate_link'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_referred public.profiles%ROWTYPE;
  v_referrer_id UUID;
  v_affiliate_status TEXT;
  v_code TEXT := upper(trim(COALESCE(p_code, '')));
BEGIN
  IF v_code !~ '^[A-Z0-9]{8}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_code');
  END IF;

  SELECT * INTO v_referred
  FROM public.profiles
  WHERE id = p_referred_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'profile_not_found');
  END IF;
  IF v_referred.referred_by IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'linked', false, 'reason', 'already_attributed');
  END IF;

  SELECT id, affiliate_status INTO v_referrer_id, v_affiliate_status
  FROM public.profiles
  WHERE referral_code = v_code;

  IF v_referrer_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'code_not_found');
  END IF;
  IF v_referrer_id = p_referred_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'self_referral');
  END IF;
  IF v_affiliate_status <> 'approved' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'affiliate_not_approved');
  END IF;

  UPDATE public.profiles
  SET referred_by = v_referrer_id, updated_at = now()
  WHERE id = p_referred_id AND referred_by IS NULL;

  INSERT INTO public.referrals (
    referrer_id, referred_id, status, attribution_source, attributed_at
  ) VALUES (
    v_referrer_id, p_referred_id, 'pending',
    left(COALESCE(NULLIF(trim(p_source), ''), 'affiliate_link'), 50), now()
  ) ON CONFLICT (referred_id) DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'linked', true);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_affiliate_referral(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_affiliate_referral(UUID, TEXT, TEXT)
  TO service_role;

-- Replace the final Founder-only activation function with the same payment
-- behavior plus an approval check at conversion time. Suspending an affiliate
-- stops new commissions without rewriting legitimate historic records.
CREATE OR REPLACE FUNCTION public.activate_paid_order(
  p_order_id UUID,
  p_user_id UUID,
  p_payment_id TEXT DEFAULT NULL,
  p_subscription_id TEXT DEFAULT NULL,
  p_purchased_at TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_next_reset TIMESTAMPTZ;
  v_referrer_id UUID;
  v_commission_cents INT;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Paid order does not belong to supplied user';
  END IF;
  IF v_order.plan_purchased NOT IN ('hobbyist', 'founder_circle') THEN
    RAISE EXCEPTION 'Unsupported paid plan: %', v_order.plan_purchased;
  END IF;
  IF v_order.amount_cents IS NULL OR v_order.amount_cents <= 0 THEN
    RAISE EXCEPTION 'Paid order is missing its purchase amount';
  END IF;
  IF v_order.status = 'paid' THEN
    RETURN jsonb_build_object('ok', true, 'already_active', true);
  END IF;

  v_next_reset := p_purchased_at + INTERVAL '1 month';
  UPDATE public.orders
  SET status = 'paid', dodo_payment_id = COALESCE(p_payment_id, dodo_payment_id), updated_at = now()
  WHERE id = p_order_id;

  UPDATE public.profiles
  SET plan = v_order.plan_purchased,
      is_lifetime = CASE WHEN v_order.plan_purchased = 'founder_circle' THEN true ELSE is_lifetime END,
      subscription_status = 'active',
      dodo_subscription_id = COALESCE(p_subscription_id, dodo_subscription_id),
      trial_ends_at = NULL,
      ai_requests_this_month = 0,
      requests_reset_at = p_purchased_at,
      credits_reset_at = v_next_reset,
      updated_at = now()
  WHERE id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found for paid order user'; END IF;

  IF v_order.plan_purchased = 'founder_circle' THEN
    SELECT referrer.id INTO v_referrer_id
    FROM public.profiles AS referred
    JOIN public.profiles AS referrer ON referrer.id = referred.referred_by
    WHERE referred.id = p_user_id
      AND referrer.affiliate_status = 'approved';

    IF v_referrer_id IS NOT NULL AND v_referrer_id <> p_user_id THEN
      v_commission_cents := ROUND(v_order.amount_cents * 0.40)::INT;
      INSERT INTO public.affiliate_commissions (
        referrer_id, referred_id, order_id, gross_amount_cents,
        commission_rate_bps, commission_amount_cents, currency, available_at
      ) VALUES (
        v_referrer_id, p_user_id, p_order_id, v_order.amount_cents,
        4000, v_commission_cents, v_order.currency, p_purchased_at + INTERVAL '30 days'
      ) ON CONFLICT DO NOTHING;

      UPDATE public.referrals
      SET status = 'completed', completed_at = COALESCE(completed_at, now())
      WHERE referred_id = p_user_id;

      UPDATE public.profiles
      SET referral_count = (
        SELECT COUNT(*)::INT FROM public.affiliate_commissions
        WHERE referrer_id = v_referrer_id AND status <> 'reversed'
      ), updated_at = now()
      WHERE id = v_referrer_id;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'plan', v_order.plan_purchased,
    'credits_reset_at', v_next_reset,
    'affiliate_commission_cents', COALESCE(v_commission_cents, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.activate_paid_order(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_paid_order(UUID, UUID, TEXT, TEXT, TIMESTAMPTZ)
  TO service_role;
