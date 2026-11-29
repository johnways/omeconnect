-- Phase 27: automatic verification needs the customer's LOCATION and ACCOUNT NUMBER.
--
-- The required information is now exactly:
--   * location: municipality and barangay set, and inside the OMECO service areas
--   * account number: given and in a valid format
-- If either is missing, the system does NOT verify the customer; the request
-- stays Pending (with the reason) for staff, and the customer is told what to add.
-- Name and email/mobile are no longer required for automatic approval.
-- The safety checks stay (they protect other customers' bills):
--   number already linked to someone else, OMECO record in another municipality,
--   another customer asking for the same number, rejected before.

CREATE OR REPLACE FUNCTION public.verification_problems(p_request_id uuid)
RETURNS text[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  req public.account_verification_requests%ROWTYPE;
  u public.users%ROWTYPE;
  existing public.customer_accounts%ROWTYPE;
  acct text;
  problems text[] := '{}';
BEGIN
  SELECT * INTO req FROM public.account_verification_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RETURN ARRAY['Request not found']; END IF;
  SELECT * INTO u FROM public.users WHERE id = req.user_id;
  IF NOT FOUND THEN RETURN ARRAY['Customer profile not found']; END IF;

  -- Required 1: location
  IF COALESCE(u.municipality, '') = '' OR COALESCE(u.barangay, '') = '' THEN
    problems := problems || 'Location (municipality and barangay) is missing'::text;
  ELSIF NOT EXISTS (SELECT 1 FROM public.service_areas s WHERE s.municipality = u.municipality AND s.barangay = u.barangay) THEN
    problems := problems || 'Location is not in the OMECO service area list'::text;
  END IF;

  -- Required 2: account number
  acct := upper(btrim(COALESCE(req.account_number, '')));
  IF acct = '' THEN
    problems := problems || 'Account number is missing'::text;
  ELSIF acct !~ '^[A-Z0-9][A-Z0-9-]{4,24}$' OR length(regexp_replace(acct, '\D', '', 'g')) < 4 THEN
    problems := problems || 'Account number format looks wrong'::text;
  END IF;

  -- Safety checks
  IF acct <> '' THEN
    SELECT * INTO existing FROM public.customer_accounts WHERE upper(account_number) = acct;
    IF FOUND THEN
      IF existing.user_id IS NOT NULL AND existing.user_id <> req.user_id THEN
        problems := problems || 'Account number is already linked to another customer'::text;
      END IF;
      IF existing.service_area IS NOT NULL AND COALESCE(u.municipality, '') <> '' AND existing.service_area <> u.municipality THEN
        problems := problems || ('OMECO record is in ' || existing.service_area || ' but the customer is in ' || u.municipality);
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM public.account_verification_requests o
               WHERE upper(btrim(o.account_number)) = acct AND o.user_id <> req.user_id AND o.status = 'pending' AND o.id <> req.id) THEN
      problems := problems || 'Another customer is also asking for this account number'::text;
    END IF;
    IF EXISTS (SELECT 1 FROM public.account_verification_requests o
               WHERE upper(btrim(o.account_number)) = acct AND o.user_id = req.user_id AND o.status = 'rejected') THEN
      problems := problems || 'This account number was rejected before for this customer'::text;
    END IF;
  END IF;

  RETURN problems;
END;
$$;

-- The customer is told about what they can fix: location and account number.
CREATE OR REPLACE FUNCTION public.auto_verify_request(p_request_id uuid, p_notify boolean DEFAULT true)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  req public.account_verification_requests%ROWTYPE;
  enabled boolean;
  problems text[];
  for_customer text[];
BEGIN
  SELECT * INTO req FROM public.account_verification_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR req.status <> 'pending' THEN RETURN COALESCE(req.status, 'missing'); END IF;

  SELECT value = 'true'::jsonb INTO enabled FROM public.app_settings WHERE key = 'auto_verify_enabled';
  IF NOT COALESCE(enabled, false) THEN
    UPDATE public.account_verification_requests SET auto_decision = 'off', auto_reasons = '{}' WHERE id = p_request_id;
    RETURN 'off';
  END IF;

  problems := public.verification_problems(p_request_id);
  IF COALESCE(array_length(problems, 1), 0) = 0 THEN
    PERFORM public.link_verified_account(p_request_id, NULL, NULL,
      'Approved automatically: location and account number are complete.', NULL, true);
    RETURN 'approved';
  END IF;

  UPDATE public.account_verification_requests
  SET auto_decision = 'needs_review', auto_reasons = problems,
      review_note = 'Not verified by the system: ' || array_to_string(problems, '; ')
  WHERE id = p_request_id;

  SELECT array_agg(p) INTO for_customer FROM unnest(problems) AS p
  WHERE p LIKE 'Location%' OR p LIKE 'Account number is missing%' OR p LIKE 'Account number format%';
  IF p_notify AND COALESCE(array_length(for_customer, 1), 0) > 0 THEN
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (req.user_id, 'Not verified yet: information missing',
            'Your account was not verified because: ' || array_to_string(for_customer, '; ')
            || '. Add your location in Profile (or send the correct account number) and it is checked again automatically.',
            'account');
  END IF;
  RETURN 'needs_review';
END;
$$;

REVOKE ALL ON FUNCTION public.verification_problems(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.auto_verify_request(uuid, boolean) FROM PUBLIC, anon, authenticated;
