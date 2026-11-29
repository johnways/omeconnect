-- Phase 29: smart grouping of "no power" reports.
--
-- Many customers in the same town report the same outage. Instead of one
-- staff alert per report:
--   * An AREA report ("no power", one-tap "Report no power", or a concern that
--     does not point to one house) joins the open outage of the same
--     municipality from the last 12 hours (duplicate_of = the first report).
--     Staff get ONE alert for the first report, then a short update only when
--     the outage reaches 5, 20 and 50 reports.
--   * A SPECIFIC report (only one house, the meter, a wire, a pole, sparks,
--     fire, a transformer ...) is never grouped: it is its own concern with
--     its own alert, because it needs its own visit.
--   * When staff update the first report (e.g. Resolved), every grouped
--     report gets the same status, and each customer is notified.

ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS report_scope text,
  ADD COLUMN IF NOT EXISTS duplicate_of uuid REFERENCES public.complaints (id) ON DELETE SET NULL;
DO $$ BEGIN
  ALTER TABLE public.complaints ADD CONSTRAINT complaints_report_scope_check
    CHECK (report_scope IS NULL OR report_scope IN ('area', 'specific'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS complaints_duplicate_of_idx ON public.complaints (duplicate_of);
CREATE INDEX IF NOT EXISTS complaints_open_outages_idx ON public.complaints (municipality, created_at)
  WHERE complaint_type = 'Power interruptions' AND duplicate_of IS NULL;

-- Words that point to one house or to a danger that needs its own visit
-- (Filipino and English).
CREATE OR REPLACE FUNCTION public.power_report_is_specific(p_text text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- \m ... \M = whole words only (so "street" never matches "tree").
  SELECT COALESCE(lower(p_text), '') ~ (
    '\m(kami lang|kami-lang|amin lang|sa amin lang|bahay lang|bahay namin lang|only (our|my) (house|home)|just (our|my) (house|home)'
    || '|only us|only me|neighbou?rs? (have|has|still have) (power|electricity|kuryente)|kapitbahay.*(may|meron)|may kuryente.*kapitbahay'
    || '|metro|meters?|breakers?|fuse|piyus|service (drop|wire|entrance)|linya namin|kable namin|kawad|wires?|putol na (linya|kawad|kable)'
    || '|sparks?|sparking|kislap|apoy|sunog|nasunog|fire|usok|smoke|sumabog|putok|exploded|explosion|transformers?|poste|poles?|tumba|natumba|bagsak|fallen|trees?)\M'
  );
$$;

-- Before a concern is saved: decide area / specific and find the outage it belongs to.
CREATE OR REPLACE FUNCTION public.group_power_report()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE first_id uuid;
BEGIN
  NEW.duplicate_of := NULL; -- always decided here, never by the app
  IF NEW.complaint_type IS DISTINCT FROM 'Power interruptions' THEN
    NEW.report_scope := NULL;
    RETURN NEW;
  END IF;
  -- A danger or one-house problem written in the text always counts as specific.
  IF public.power_report_is_specific(NEW.description) THEN
    NEW.report_scope := 'specific';
  ELSIF NEW.report_scope IS DISTINCT FROM 'specific' THEN
    NEW.report_scope := 'area';
  END IF;

  IF NEW.report_scope = 'area' AND NEW.municipality IS NOT NULL THEN
    SELECT c.id INTO first_id FROM public.complaints c
    WHERE c.complaint_type = 'Power interruptions' AND c.report_scope = 'area' AND c.duplicate_of IS NULL
      AND c.municipality = NEW.municipality
      AND c.status NOT IN ('resolved', 'closed', 'rejected')
      AND c.created_at > now() - interval '12 hours'
    ORDER BY c.created_at LIMIT 1;
    NEW.duplicate_of := first_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS complaint_group_power_report ON public.complaints;
CREATE TRIGGER complaint_group_power_report
BEFORE INSERT ON public.complaints
FOR EACH ROW EXECUTE FUNCTION public.group_power_report();

-- Staff alerts: one per outage (plus 5 / 20 / 50 milestones), one per specific concern.
CREATE OR REPLACE FUNCTION public.notify_admins_of_new_item()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  customer_name text;
  cur_status text;
  cur_reasons text[];
  total int;
  areas int;
  first_tracking text;
BEGIN
  SELECT COALESCE(full_name, email, 'A customer') INTO customer_name FROM public.users WHERE id = NEW.user_id;

  IF TG_TABLE_NAME = 'account_verification_requests' THEN
    SELECT status, auto_reasons INTO cur_status, cur_reasons FROM public.account_verification_requests WHERE id = NEW.id;
    IF cur_status IS DISTINCT FROM 'pending' THEN
      RETURN NEW;
    END IF;
    INSERT INTO public.notifications (user_id, title, message, type)
    SELECT aa.user_id, 'New verification request',
           COALESCE(customer_name, 'A customer') || ' asked to link OMECO account ' || NEW.account_number || '.'
           || CASE WHEN COALESCE(array_length(cur_reasons, 1), 0) > 0
                   THEN ' Needs a check: ' || array_to_string(cur_reasons, '; ') || '.' ELSE '' END,
           'admin_verification'
    FROM public.admin_accounts AS aa;
    RETURN NEW;
  END IF;

  -- Concerns
  IF NEW.complaint_type = 'Power interruptions' AND NEW.duplicate_of IS NOT NULL THEN
    -- Same outage as an earlier report: no new alert, except at milestones.
    SELECT count(*), count(DISTINCT barangay) INTO total, areas FROM public.complaints
    WHERE id = NEW.duplicate_of OR duplicate_of = NEW.duplicate_of;
    IF total IN (5, 20, 50) THEN
      SELECT tracking_number INTO first_tracking FROM public.complaints WHERE id = NEW.duplicate_of;
      INSERT INTO public.notifications (user_id, title, message, type)
      SELECT aa.user_id, 'No power in ' || COALESCE(NEW.municipality, 'an area') || ': ' || total || ' reports',
             total || ' customers from ' || areas || ' barangay' || CASE WHEN areas = 1 THEN '' ELSE 's' END
             || ' have reported the same outage (grouped under ' || first_tracking || ').',
             'admin_complaint'
      FROM public.admin_accounts AS aa;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.complaint_type = 'Power interruptions' AND NEW.report_scope = 'area' THEN
    INSERT INTO public.notifications (user_id, title, message, type)
    SELECT aa.user_id, 'Possible outage: ' || COALESCE(NEW.municipality, 'unknown area'),
           COALESCE(customer_name, 'A customer') || ' reported no power in '
           || COALESCE('Brgy. ' || NEW.barangay || ', ', '') || COALESCE(NEW.municipality, 'their area')
           || ' (' || NEW.tracking_number || '). More reports from the same town are grouped into this one.',
           'admin_complaint'
    FROM public.admin_accounts AS aa;
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (user_id, title, message, type)
  SELECT aa.user_id,
         'New concern: ' || NEW.complaint_type || CASE WHEN NEW.report_scope = 'specific' THEN ' (specific place)' ELSE '' END,
         COALESCE(customer_name, 'A customer') || ' submitted concern ' || NEW.tracking_number || '.',
         'admin_complaint'
  FROM public.admin_accounts AS aa;
  RETURN NEW;
END;
$$;

-- Updating the first report updates every report grouped under it.
CREATE OR REPLACE FUNCTION public.update_complaint_status(p_complaint_id uuid, p_status text, p_note text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c public.complaints%ROWTYPE;
  new_status TEXT := lower(btrim(p_status));
  label TEXT;
  note TEXT := NULLIF(left(btrim(COALESCE(p_note, '')), 300), '');
  d record;
  grouped int := 0;
BEGIN
  IF NOT public.is_omeco_admin() OR NOT public.staff_can('concerns') THEN
    RAISE EXCEPTION 'Only OMECO staff handling concerns can update them.';
  END IF;
  label := CASE new_status
    WHEN 'submitted' THEN 'Submitted' WHEN 'under_review' THEN 'Under review' WHEN 'in_progress' THEN 'In progress'
    WHEN 'resolved' THEN 'Resolved' WHEN 'closed' THEN 'Closed' WHEN 'rejected' THEN 'Not accepted' END;
  IF label IS NULL THEN RAISE EXCEPTION 'Unknown status: %', p_status; END IF;

  SELECT * INTO c FROM public.complaints WHERE id = p_complaint_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Concern not found.'; END IF;
  IF c.status = new_status AND note IS NULL THEN
    RETURN jsonb_build_object('status', new_status, 'changed', FALSE);
  END IF;

  UPDATE public.complaints SET status = new_status, updated_at = NOW() WHERE id = p_complaint_id;
  INSERT INTO public.complaint_status_history (complaint_id, old_status, new_status, updated_by, note)
  VALUES (p_complaint_id, c.status, new_status, (SELECT id FROM public.users WHERE id = (SELECT auth.uid())), note);

  IF c.user_id IS NOT NULL THEN
    INSERT INTO public.notifications (user_id, title, message, type)
    VALUES (c.user_id, 'Concern update',
            'Your concern ' || c.tracking_number || ' is now: ' || label || COALESCE('. ' || note, '.')
              || CASE WHEN new_status IN ('resolved', 'closed') THEN ' Please rate our service in the app.' ELSE '' END,
            'complaint');
  END IF;

  PERFORM public.write_audit_log('complaint.status_changed', 'complaints', p_complaint_id::TEXT,
    jsonb_build_object('tracking_number', c.tracking_number, 'from', c.status, 'to', new_status, 'note', note));

  -- The same outage, reported by other customers: give them the same update.
  IF c.duplicate_of IS NULL THEN
    FOR d IN SELECT id FROM public.complaints WHERE duplicate_of = p_complaint_id AND status <> new_status LOOP
      PERFORM public.update_complaint_status(d.id, new_status,
        COALESCE(note || ' ', '') || '(Same outage as ' || c.tracking_number || '.)');
      grouped := grouped + 1;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('status', new_status, 'changed', TRUE, 'grouped_updated', grouped);
END;
$$;

REVOKE ALL ON FUNCTION public.group_power_report() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.power_report_is_specific(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.power_report_is_specific(text) TO authenticated;

-- Customers may say "only our house" (specific) or "whole area" when reporting;
-- duplicate_of is always set by the database.
GRANT INSERT (report_scope) ON public.complaints TO authenticated;
GRANT SELECT (report_scope, duplicate_of) ON public.complaints TO authenticated;
