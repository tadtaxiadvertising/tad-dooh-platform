-- EXPAND candidate only. Not a migration or a deployed ingestion endpoint.
-- Durable intake is intentionally separate from the billable playback_events.
CREATE TABLE public.playback_event_receipts (
  device_row_id uuid NOT NULL REFERENCES public.devices(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  event_id uuid NOT NULL,
  driver_id text NOT NULL REFERENCES public.drivers(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  device_generation bigint NOT NULL CHECK (device_generation > 0),
  device_id_snapshot text NOT NULL,
  video_id text NOT NULL CHECK (
    length(video_id) BETWEEN 1 AND 256 AND btrim(video_id) = video_id
  ),
  event_type text NOT NULL CHECK (event_type IN ('START','END','ERROR')),
  occurred_at_ms bigint NOT NULL CHECK (
    occurred_at_ms BETWEEN 0 AND 253402300799999
  ),
  lat double precision CHECK (lat BETWEEN -90 AND 90),
  lng double precision CHECK (lng BETWEEN -180 AND 180),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (device_row_id, event_id)
);
ALTER TABLE public.playback_event_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.playback_event_receipts FROM PUBLIC, anon, authenticated, service_role;
-- The receipt is immutable evidence of intake, not a billing decision.
CREATE FUNCTION public.prevent_playback_receipt_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $guard$
BEGIN
  RAISE EXCEPTION 'Playback receipt history is immutable' USING ERRCODE='23514';
END
$guard$;
REVOKE ALL ON FUNCTION public.prevent_playback_receipt_mutation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER playback_receipt_immutable BEFORE UPDATE OR DELETE ON public.playback_event_receipts
FOR EACH ROW EXECUTE FUNCTION public.prevent_playback_receipt_mutation();
CREATE TRIGGER playback_receipt_no_truncate BEFORE TRUNCATE ON public.playback_event_receipts
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_playback_receipt_mutation();
-- No runtime grants, backfill, auto-promotion or production writer.
