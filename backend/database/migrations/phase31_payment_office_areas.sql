-- Phase 31: a short description of the area each payment office handles.
ALTER TABLE public.payment_offices ADD COLUMN IF NOT EXISTS area text;
ALTER TABLE public.payment_offices ADD COLUMN IF NOT EXISTS description text;

UPDATE public.payment_offices SET area = 'South',
  description = 'Handles the southern towns of Occidental Mindoro: San Jose, Magsaysay, Rizal and Calintaan.'
WHERE code = 'san-jose';
UPDATE public.payment_offices SET area = 'Central',
  description = 'Handles the central town of Occidental Mindoro: Sablayan.'
WHERE code = 'sablayan';
UPDATE public.payment_offices SET area = 'North',
  description = 'Handles the northern towns of Occidental Mindoro: Mamburao, Abra de Ilog, Paluan and Santa Cruz.'
WHERE code = 'mamburao';

CREATE OR REPLACE FUNCTION public.queue_offices()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'offices', (SELECT jsonb_agg(jsonb_build_object('code', code, 'name', name, 'short_name', short_name,
                  'area', area, 'description', description,
                  'address', address, 'towns', to_jsonb(towns), 'hotline', hotline) ORDER BY sort_order)
                FROM public.payment_offices),
    'my_town', (SELECT municipality FROM public.users WHERE id = (SELECT auth.uid())),
    'mine', public.office_for_town((SELECT municipality FROM public.users WHERE id = (SELECT auth.uid()))),
    'open', public.queue_is_open(),
    'hours', (SELECT value FROM public.app_settings WHERE key = 'queue_hours'));
$$;
REVOKE ALL ON FUNCTION public.queue_offices() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.queue_offices() TO authenticated;
