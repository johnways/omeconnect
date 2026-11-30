-- Phase 30: the payment queue uses OMECO's real payment offices.
--
-- Before: one queue line per municipality (9 "offices"), but OMECO has only
-- three offices where customers pay. Each town is handled by one office:
--   Main Office (SAMARICA area), San Jose: San Jose, Magsaysay, Rizal, Calintaan
--   Sablayan Area Office:                   Sablayan
--   Mamburao Area Office (MAPSA area):      Mamburao, Abra de Ilog, Paluan, Santa Cruz
-- The customer's assigned office (from their town) is chosen for them; they
-- can still pick another office. Old tickets keep their old office text.

CREATE TABLE IF NOT EXISTS public.payment_offices (
  code text PRIMARY KEY,
  name text NOT NULL,
  short_name text NOT NULL,
  address text NOT NULL,
  towns text[] NOT NULL,
  hotline text,
  sort_order int NOT NULL DEFAULT 0
);
ALTER TABLE public.payment_offices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_offices FROM anon, authenticated;
DROP POLICY IF EXISTS "Signed-in users read payment offices" ON public.payment_offices;
CREATE POLICY "Signed-in users read payment offices" ON public.payment_offices FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.payment_offices TO authenticated;

INSERT INTO public.payment_offices (code, name, short_name, address, towns, hotline, sort_order) VALUES
  ('san-jose', 'Main Office (SAMARICA area)', 'Main Office, San Jose',
   'M.H. del Pilar St., Brgy. Poblacion 6, San Jose', ARRAY['San Jose', 'Magsaysay', 'Rizal', 'Calintaan'],
   '0908-884-5539 (Smart, 24/7 emergency)', 1),
  ('sablayan', 'Sablayan Area Office', 'Sablayan Area Office',
   'Q. Ordenes St. cor. C. Salvo, Brgy. Buenavista, Sablayan', ARRAY['Sablayan'],
   '0951-011-1454 (Smart) · 0906-490-0255 (Globe)', 2),
  ('mamburao', 'Mamburao Area Office (MAPSA area)', 'Mamburao Area Office',
   'Airport Road, Brgy. Payompon, Mamburao', ARRAY['Mamburao', 'Abra de Ilog', 'Paluan', 'Santa Cruz'],
   '0912-657-3998 (Smart) · 0916-610-5913 (Globe)', 3)
ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, short_name = EXCLUDED.short_name, address = EXCLUDED.address,
  towns = EXCLUDED.towns, hotline = EXCLUDED.hotline, sort_order = EXCLUDED.sort_order;

-- Name used in alerts ("... at the Sablayan Area Office").
CREATE OR REPLACE FUNCTION public.queue_office_name(p_office text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT COALESCE((SELECT short_name FROM public.payment_offices WHERE code = p_office), p_office || ' OMECO office');
$$;

-- The office that handles a town.
CREATE OR REPLACE FUNCTION public.office_for_town(p_town text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT code FROM public.payment_offices WHERE p_town = ANY (towns) ORDER BY sort_order LIMIT 1;
$$;

-- ---------------------------------------------------------------- customer
CREATE OR REPLACE FUNCTION public.queue_offices()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'offices', (SELECT jsonb_agg(jsonb_build_object('code', code, 'name', name, 'short_name', short_name,
                  'address', address, 'towns', to_jsonb(towns), 'hotline', hotline) ORDER BY sort_order)
                FROM public.payment_offices),
    'my_town', (SELECT municipality FROM public.users WHERE id = (SELECT auth.uid())),
    'mine', public.office_for_town((SELECT municipality FROM public.users WHERE id = (SELECT auth.uid()))),
    'open', public.queue_is_open(),
    'hours', (SELECT value FROM public.app_settings WHERE key = 'queue_hours'));
$$;

CREATE OR REPLACE FUNCTION public.queue_board(p_office text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Please sign in.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.payment_offices WHERE code = p_office) THEN
    RAISE EXCEPTION 'Unknown OMECO office.';
  END IF;
  RETURN public.queue_board_data(p_office);
END;
$$;

CREATE OR REPLACE FUNCTION public.take_queue_number(p_office text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE uid uuid := (SELECT auth.uid()); n int; today date := public.queue_today();
BEGIN
  IF uid IS NULL THEN RAISE EXCEPTION 'Please sign in.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_accounts WHERE user_id = uid AND verification_status = 'verified') THEN
    RAISE EXCEPTION 'Only verified customers can get a number. Link your OMECO account first.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.payment_offices WHERE code = p_office) THEN
    RAISE EXCEPTION 'Unknown OMECO office.';
  END IF;
  IF NOT public.queue_is_open() THEN
    RAISE EXCEPTION 'The office is closed now. You can get a number during office hours.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payment_queue_tickets WHERE user_id = uid AND queue_date = today AND status <> 'cancelled') THEN
    RAISE EXCEPTION 'You already have a number today. One number per customer per day.';
  END IF;

  INSERT INTO public.payment_queue_days (office, queue_date, last_number) VALUES (p_office, today, 1)
  ON CONFLICT (office, queue_date) DO UPDATE SET last_number = public.payment_queue_days.last_number + 1, updated_at = now()
  RETURNING last_number INTO n;
  INSERT INTO public.payment_queue_tickets (office, queue_date, number, user_id) VALUES (p_office, today, n, uid);
  PERFORM public.write_audit_log('queue.number_taken', 'payment_queue_tickets', p_office || ' #' || n, jsonb_build_object('office', p_office, 'number', n));
  PERFORM public.queue_send_near_alerts(p_office);
  RETURN public.my_queue_ticket();
END;
$$;

-- Board data now carries the office's display name.
CREATE OR REPLACE FUNCTION public.queue_board_data(p_office text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  d public.payment_queue_days%ROWTYPE;
  waiting int;
  served int;
  pace numeric;
  first_call timestamptz;
  last_call timestamptz;
  h jsonb;
BEGIN
  SELECT * INTO d FROM public.payment_queue_days WHERE office = p_office AND queue_date = public.queue_today();
  SELECT count(*) FILTER (WHERE status = 'waiting'),
         count(*) FILTER (WHERE status IN ('served', 'skipped', 'serving')),
         min(called_at), max(called_at)
    INTO waiting, served, first_call, last_call
  FROM public.payment_queue_tickets WHERE office = p_office AND queue_date = public.queue_today();
  SELECT value INTO h FROM public.app_settings WHERE key = 'queue_hours';
  IF served >= 3 AND last_call > first_call THEN
    pace := round(extract(epoch FROM (last_call - first_call)) / 60.0 / (served - 1), 1);
  END IF;
  RETURN jsonb_build_object(
    'office', p_office,
    'office_name', public.queue_office_name(p_office),
    'date', public.queue_today(),
    'now_serving', COALESCE(d.now_serving, 0),
    'numbers_given', COALESCE(d.last_number, 0),
    'waiting', COALESCE(waiting, 0),
    'minutes_per_customer', GREATEST(1, COALESCE(pace, (h->>'minutes_per_customer')::numeric, 4)),
    'open', public.queue_is_open(),
    'hours', h);
END;
$$;

-- ---------------------------------------------------------------- alerts use the office name
CREATE OR REPLACE FUNCTION public.queue_send_near_alerts(p_office text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t record; ahead int; nm text := public.queue_office_name(p_office);
BEGIN
  FOR t IN SELECT * FROM public.payment_queue_tickets
           WHERE office = p_office AND queue_date = public.queue_today() AND status = 'waiting'
             AND NOT near_alert_sent AND user_id IS NOT NULL
           ORDER BY number LOOP
    SELECT count(*) INTO ahead FROM public.payment_queue_tickets
    WHERE office = p_office AND queue_date = public.queue_today() AND status = 'waiting' AND number < t.number;
    EXIT WHEN ahead > 10;
    UPDATE public.payment_queue_tickets SET near_alert_sent = true WHERE id = t.id;
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (t.user_id, 'Your number is coming up: #' || t.number,
            CASE WHEN ahead = 0 THEN 'You are next at the ' || nm || '. Please go to the cashier now.'
                 ELSE ahead || ' ' || CASE WHEN ahead = 1 THEN 'person is' ELSE 'people are' END
                      || ' ahead of you at the ' || nm || '. Please start going to the office.' END,
            'queue');
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.queue_advance(p_office text, p_finish_as text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE nxt public.payment_queue_tickets%ROWTYPE; today date := public.queue_today();
BEGIN
  UPDATE public.payment_queue_tickets SET status = p_finish_as, finished_at = now()
  WHERE office = p_office AND queue_date = today AND status = 'serving';

  SELECT * INTO nxt FROM public.payment_queue_tickets
  WHERE office = p_office AND queue_date = today AND status = 'waiting'
  ORDER BY number LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF FOUND THEN
    UPDATE public.payment_queue_tickets SET status = 'serving', called_at = now() WHERE id = nxt.id;
    INSERT INTO public.payment_queue_days (office, queue_date, now_serving) VALUES (p_office, today, nxt.number)
    ON CONFLICT (office, queue_date) DO UPDATE SET now_serving = EXCLUDED.now_serving, updated_at = now();
    IF nxt.user_id IS NOT NULL THEN
      INSERT INTO public.notifications (user_id, title, message, type)
      VALUES (nxt.user_id, 'It''s your turn: #' || nxt.number,
              'Please go to the cashier at the ' || public.queue_office_name(p_office) || ' now.', 'queue');
    END IF;
  END IF;
  PERFORM public.queue_send_near_alerts(p_office);
  PERFORM public.write_audit_log('queue.call_next', 'payment_queue_days', p_office,
    jsonb_build_object('finished_as', p_finish_as, 'now_serving', nxt.number));
  RETURN public.queue_staff_board(p_office);
END;
$$;

CREATE OR REPLACE FUNCTION public.queue_call_again(p_office text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.payment_queue_tickets%ROWTYPE;
BEGIN
  PERFORM public.queue_staff_check();
  SELECT * INTO t FROM public.payment_queue_tickets
  WHERE office = p_office AND queue_date = public.queue_today() AND status = 'serving' LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'No number is being served right now.'; END IF;
  IF t.user_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (t.user_id, 'Calling #' || t.number || ' again',
            'The cashier at the ' || public.queue_office_name(p_office) || ' is calling your number. Please come now.', 'queue');
  END IF;
  RETURN public.queue_staff_board(p_office);
END;
$$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION public.queue_office_name(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.office_for_town(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_office_name(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.office_for_town(text) TO authenticated;
REVOKE ALL ON FUNCTION public.queue_board_data(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.queue_send_near_alerts(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.queue_advance(text, text) FROM PUBLIC, anon, authenticated;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['queue_offices()', 'queue_board(text)', 'take_queue_number(text)', 'queue_call_again(text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END $$;
