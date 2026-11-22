-- Retire the paid affiliate program without deleting historical accounting data.
-- The ordinary invite-friends credit referral remains available.

UPDATE public.profiles
SET affiliate_status = 'suspended',
    updated_at = now()
WHERE affiliate_status IN ('approved', 'pending');

-- Restore referral attribution for the ordinary credit reward. Paid commission
-- creation remains disabled because no account can retain approved status.
CREATE OR REPLACE FUNCTION public.claim_affiliate_referral(
  p_referred_id UUID,
  p_code TEXT,
  p_source TEXT DEFAULT 'signup_code'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_referred public.profiles%ROWTYPE;
  v_referrer_id UUID;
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

  SELECT id INTO v_referrer_id
  FROM public.profiles
  WHERE referral_code = v_code;

  IF v_referrer_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'code_not_found');
  END IF;
  IF v_referrer_id = p_referred_id THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'self_referral');
  END IF;

  UPDATE public.profiles
  SET referred_by = v_referrer_id, updated_at = now()
  WHERE id = p_referred_id AND referred_by IS NULL;

  INSERT INTO public.referrals (
    referrer_id,
    referred_id,
    status,
    attribution_source,
    attributed_at
  ) VALUES (
    v_referrer_id,
    p_referred_id,
    'pending',
    left(COALESCE(NULLIF(trim(p_source), ''), 'signup_code'), 50),
    now()
  ) ON CONFLICT (referred_id) DO NOTHING;

  RETURN jsonb_build_object('ok', true, 'linked', true);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_affiliate_referral(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_affiliate_referral(UUID, TEXT, TEXT)
  TO service_role;

-- These capabilities are intentionally unavailable while the paid program is retired.
REVOKE EXECUTE ON FUNCTION public.get_my_affiliate_summary() FROM authenticated;
