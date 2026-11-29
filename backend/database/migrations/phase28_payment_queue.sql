-- Phase 28: payment queue ("Pila") at the OMECO offices.
--
-- Instead of waiting at the office, a verified customer takes a number in the
-- app (e.g. #195) and sees the number being served now (e.g. #45), how many
-- are ahead and an estimated wait. Alerts arrive when the number is 10 away
-- and when it is their turn. The cashier calls numbers from the staff console.
--
--   * one line per OMECO office (one per municipality), numbers start at 1 daily
--   * app users only; verified customers; one number per customer per day
--   * only during office hours (app_settings.queue_hours, Asia/Manila time)
--
-- Tables:  payment_queue_days (one row per office per day: last number given,
--          number being served) and payment_queue_tickets (one row per number).
-- Customer RPCs: queue_offices, queue_board, take_queue_number, my_queue_ticket,
--                cancel_queue_number
-- Staff RPCs (bills area): queue_staff_board, queue_call_next, queue_skip_current,
--                queue_call_again, set_queue_hours (supervisor)

-- ---------------------------------------------------------------- settings
INSERT INTO public.app_settings (key, value)
VALUES ('queue_hours', '{"open": "08:00", "close": "17:00", "days": [1, 2, 3, 4, 5, 6], "minutes_per_customer": 4}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ---------------------------------------------------------------- tables
CREATE TABLE IF NOT EXISTS public.payment_queue_days (
  office text NOT NULL,
  queue_date date NOT NULL,
  last_number integer NOT NULL DEFAULT 0,
  now_serving integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (office, queue_date)
);

CREATE TABLE IF NOT EXISTS public.payment_queue_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office text NOT NULL,
  queue_date date NOT NULL,
  number integer NOT NULL,
  user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'serving', 'served', 'skipped', 'cancelled')),
  near_alert_sent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  called_at timestamptz,
  finished_at timestamptz,
  UNIQUE (office, queue_date, number)
);
-- One number per customer per day (a cancelled number does not count).
CREATE UNIQUE INDEX IF NOT EXISTS payment_queue_one_per_day
  ON public.payment_queue_tickets (user_id, queue_date) WHERE status <> 'cancelled' AND user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS payment_queue_tickets_line ON public.payment_queue_tickets (office, queue_date, status, number);
CREATE INDEX IF NOT EXISTS payment_queue_tickets_user ON public.payment_queue_tickets (user_id);

ALTER TABLE public.payment_queue_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_queue_tickets ENABLE ROW LEVEL SECURITY;
-- All reads and writes go through the functions below.
REVOKE ALL ON public.payment_queue_days, public.payment_queue_tickets FROM anon, authenticated;
DROP POLICY IF EXISTS "Customers see own queue numbers" ON public.payment_queue_tickets;
CREATE POLICY "Customers see own queue numbers" ON public.payment_queue_tickets
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()) OR public.is_omeco_admin());
GRANT SELECT ON public.payment_queue_tickets TO authenticated;

-- ---------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION public.queue_today()
RETURNS date LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT (now() AT TIME ZONE 'Asia/Manila')::date;
$$;

-- Office hours: {open, close, days (1 = Monday ... 7 = Sunday)}
CREATE OR REPLACE FUNCTION public.queue_is_open()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE h jsonb; local_now timestamp := now() AT TIME ZONE 'Asia/Manila';
BEGIN
  SELECT value INTO h FROM public.app_settings WHERE key = 'queue_hours';
  IF h IS NULL THEN RETURN false; END IF;
  IF NOT (h->'days') @> to_jsonb(extract(isodow FROM local_now)::int) THEN RETURN false; END IF;
  RETURN local_now::time >= (h->>'open')::time AND local_now::time < (h->>'close')::time;
END;
$$;

-- Live numbers for one office today, plus an estimated minutes per customer
-- (from today's pace once a few numbers were served; else the setting).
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
    'date', public.queue_today(),
    'now_serving', COALESCE(d.now_serving, 0),
    'numbers_given', COALESCE(d.last_number, 0),
    'waiting', COALESCE(waiting, 0),
    'minutes_per_customer', GREATEST(1, COALESCE(pace, (h->>'minutes_per_customer')::numeric, 4)),
    'open', public.queue_is_open(),
    'hours', h);
END;
$$;

-- Sends the "10 numbers away" alerts for an office (once per ticket).
CREATE OR REPLACE FUNCTION public.queue_send_near_alerts(p_office text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t record; ahead int;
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
            CASE WHEN ahead = 0 THEN 'You are next at the ' || p_office || ' OMECO office. Please go to the cashier now.'
                 ELSE ahead || ' ' || CASE WHEN ahead = 1 THEN 'person is' ELSE 'people are' END
                      || ' ahead of you at the ' || p_office || ' OMECO office. Please start going to the office.' END,
            'queue');
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------- customer functions
-- Offices = the municipalities OMECO serves; the customer's own comes first.
CREATE OR REPLACE FUNCTION public.queue_offices()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'offices', (SELECT jsonb_agg(m ORDER BY o) FROM (SELECT municipality m, min(municipality_order) o FROM public.service_areas GROUP BY municipality) x),
    'mine', (SELECT municipality FROM public.users WHERE id = (SELECT auth.uid())),
    'open', public.queue_is_open(),
    'hours', (SELECT value FROM public.app_settings WHERE key = 'queue_hours'));
$$;

CREATE OR REPLACE FUNCTION public.queue_board(p_office text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Please sign in.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.service_areas WHERE municipality = p_office) THEN
    RAISE EXCEPTION 'Unknown OMECO office.';
  END IF;
  RETURN public.queue_board_data(p_office);
END;
$$;

-- The customer's number today (if any) with live position.
CREATE OR REPLACE FUNCTION public.my_queue_ticket()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.payment_queue_tickets%ROWTYPE; ahead int;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Please sign in.'; END IF;
  SELECT * INTO t FROM public.payment_queue_tickets
  WHERE user_id = (SELECT auth.uid()) AND queue_date = public.queue_today() AND status <> 'cancelled'
  ORDER BY created_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('ticket', NULL); END IF;
  SELECT count(*) INTO ahead FROM public.payment_queue_tickets
  WHERE office = t.office AND queue_date = t.queue_date AND status = 'waiting' AND number < t.number;
  RETURN jsonb_build_object(
    'ticket', jsonb_build_object('id', t.id, 'number', t.number, 'office', t.office, 'status', t.status,
                                 'created_at', t.created_at, 'called_at', t.called_at,
                                 'ahead', CASE WHEN t.status = 'waiting' THEN ahead ELSE 0 END),
    'board', public.queue_board_data(t.office));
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
  IF NOT EXISTS (SELECT 1 FROM public.service_areas WHERE municipality = p_office) THEN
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

CREATE OR REPLACE FUNCTION public.cancel_queue_number()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.payment_queue_tickets%ROWTYPE;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN RAISE EXCEPTION 'Please sign in.'; END IF;
  UPDATE public.payment_queue_tickets SET status = 'cancelled', finished_at = now()
  WHERE user_id = (SELECT auth.uid()) AND queue_date = public.queue_today() AND status = 'waiting'
  RETURNING * INTO t;
  IF NOT FOUND THEN RAISE EXCEPTION 'You have no waiting number to cancel.'; END IF;
  PERFORM public.queue_send_near_alerts(t.office);
  RETURN jsonb_build_object('cancelled', t.number);
END;
$$;

-- ---------------------------------------------------------------- staff (cashier) functions
CREATE OR REPLACE FUNCTION public.queue_staff_check()
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.is_omeco_admin() OR NOT public.staff_can('bills') THEN
    RAISE EXCEPTION 'Only cashier (billing) staff and supervisors can run the payment queue.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.queue_staff_board(p_office text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.queue_staff_check();
  RETURN public.queue_board_data(p_office) || jsonb_build_object(
    'serving', (SELECT jsonb_build_object('id', t.id, 'number', t.number, 'name', u.full_name, 'called_at', t.called_at)
                FROM public.payment_queue_tickets t LEFT JOIN public.users u ON u.id = t.user_id
                WHERE t.office = p_office AND t.queue_date = public.queue_today() AND t.status = 'serving'
                ORDER BY t.called_at DESC LIMIT 1),
    'tickets', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'number', t.number, 'status', t.status,
                                 'name', u.full_name, 'account', (SELECT a.account_number FROM public.customer_accounts a WHERE a.user_id = t.user_id ORDER BY a.created_at LIMIT 1),
                                 'created_at', t.created_at, 'called_at', t.called_at) ORDER BY t.number)
                FROM public.payment_queue_tickets t LEFT JOIN public.users u ON u.id = t.user_id
                WHERE t.office = p_office AND t.queue_date = public.queue_today()), '[]'::jsonb));
END;
$$;

-- Finish the current number (served or skipped) and call the next waiting one.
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
              'Please go to the cashier at the ' || p_office || ' OMECO office now.', 'queue');
    END IF;
  END IF;
  PERFORM public.queue_send_near_alerts(p_office);
  PERFORM public.write_audit_log('queue.call_next', 'payment_queue_days', p_office,
    jsonb_build_object('finished_as', p_finish_as, 'now_serving', nxt.number));
  RETURN public.queue_staff_board(p_office);
END;
$$;

CREATE OR REPLACE FUNCTION public.queue_call_next(p_office text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.queue_staff_check();
  RETURN public.queue_advance(p_office, 'served');
END;
$$;

CREATE OR REPLACE FUNCTION public.queue_skip_current(p_office text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.queue_staff_check();
  RETURN public.queue_advance(p_office, 'skipped');
END;
$$;

-- Ring the current number again (customer did not come yet).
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
            'The cashier at the ' || p_office || ' OMECO office is calling your number. Please come now.', 'queue');
  END IF;
  RETURN public.queue_staff_board(p_office);
END;
$$;

-- Put a skipped number back in line (customer arrived late).
CREATE OR REPLACE FUNCTION public.queue_return_skipped(p_ticket_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE t public.payment_queue_tickets%ROWTYPE;
BEGIN
  PERFORM public.queue_staff_check();
  UPDATE public.payment_queue_tickets SET status = 'waiting', finished_at = NULL, near_alert_sent = true
  WHERE id = p_ticket_id AND status = 'skipped' AND queue_date = public.queue_today()
  RETURNING * INTO t;
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a number skipped today can be put back in line.'; END IF;
  RETURN public.queue_staff_board(t.office);
END;
$$;

CREATE OR REPLACE FUNCTION public.set_queue_hours(p_open text, p_close text, p_days int[], p_minutes_per_customer int)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF NOT public.is_omeco_admin() OR public.staff_role() IS DISTINCT FROM 'supervisor' THEN
    RAISE EXCEPTION 'Only a supervisor can change the office hours.';
  END IF;
  IF p_open::time >= p_close::time THEN RAISE EXCEPTION 'Closing time must be after opening time.'; END IF;
  IF p_days IS NULL OR array_length(p_days, 1) IS NULL OR EXISTS (SELECT 1 FROM unnest(p_days) d WHERE d < 1 OR d > 7) THEN
    RAISE EXCEPTION 'Choose at least one day.';
  END IF;
  v := jsonb_build_object('open', to_char(p_open::time, 'HH24:MI'), 'close', to_char(p_close::time, 'HH24:MI'),
                          'days', to_jsonb(p_days), 'minutes_per_customer', GREATEST(1, LEAST(60, COALESCE(p_minutes_per_customer, 4))));
  INSERT INTO public.app_settings (key, value, updated_at) VALUES ('queue_hours', v, now())
  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  PERFORM public.write_audit_log('settings.queue_hours', 'app_settings', 'queue_hours', v);
  RETURN v;
END;
$$;

-- ---------------------------------------------------------------- privileges
REVOKE ALL ON FUNCTION public.queue_today() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.queue_is_open() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.queue_board_data(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.queue_send_near_alerts(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.queue_advance(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.queue_staff_check() FROM PUBLIC, anon, authenticated;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['queue_offices()', 'queue_board(text)', 'my_queue_ticket()', 'take_queue_number(text)',
    'cancel_queue_number()', 'queue_staff_board(text)', 'queue_call_next(text)', 'queue_skip_current(text)',
    'queue_call_again(text)', 'queue_return_skipped(uuid)', 'set_queue_hours(text, text, int[], int)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION public.queue_today() TO authenticated;
GRANT EXECUTE ON FUNCTION public.queue_is_open() TO authenticated;
