-- Reduced synthetic schema; use only the disposable local fixture.
DO $guard$
BEGIN
 IF current_database()<>'tad_pop_receipt_fixture' OR inet_server_addr() IS NOT NULL
 THEN RAISE EXCEPTION 'Refusing non-fixture database'; END IF;
END
$guard$;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE TABLE public.drivers(id text PRIMARY KEY);
CREATE TABLE public.devices(
 id uuid PRIMARY KEY,device_id text NOT NULL UNIQUE,
 driver_id_text_217 text REFERENCES public.drivers(id),status_enum_217 text NOT NULL
);
-- Sentinel for existing commercial records. The receipt writer must never touch it.
CREATE TABLE public.playback_events(id uuid PRIMARY KEY,verified boolean NOT NULL);
INSERT INTO public.drivers VALUES ('fixture-driver-a'),('fixture-driver-b');
INSERT INTO public.devices VALUES
 ('00000000-0000-4000-8000-000000000001','fixture-a','fixture-driver-a','OPERATIVO'),
 ('00000000-0000-4000-8000-000000000002','fixture-b','fixture-driver-b','OPERATIVO');
\ir device-credential-authority.sql
\ir playback-event-receipts.sql
INSERT INTO public.device_credential_authority(device_row_id,driver_id,generation)
VALUES ('00000000-0000-4000-8000-000000000001','fixture-driver-a',1),
 ('00000000-0000-4000-8000-000000000002','fixture-driver-b',1);

-- Trusted, already authenticated fixture context; NOT an authentication API.
-- The actual service must derive device/generation from a verified credential.
CREATE FUNCTION public.fixture_receive_playback(
 p_device uuid,p_generation bigint,p_event uuid,p_video text,p_type text,
 p_occurred bigint,p_lat double precision,p_lng double precision
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $receive$
DECLARE
 dev public.devices%ROWTYPE;
 authority public.device_credential_authority%ROWTYPE;
 existing public.playback_event_receipts%ROWTYPE;
 inserted uuid;
BEGIN
 IF p_device IS NULL OR p_event IS NULL OR p_generation IS NULL OR p_generation<=0
 OR p_video IS NULL OR length(p_video) NOT BETWEEN 1 AND 256 OR btrim(p_video)<>p_video
 OR p_type IS NULL OR p_type NOT IN ('START','END','ERROR')
 OR p_occurred IS NULL OR p_occurred NOT BETWEEN 0 AND 253402300799999
 OR p_occurred>floor(extract(epoch FROM clock_timestamp())*1000)+60000
 OR (p_lat IS NOT NULL AND NOT (p_lat BETWEEN -90 AND 90))
 OR (p_lng IS NOT NULL AND NOT (p_lng BETWEEN -180 AND 180))
 THEN RETURN 'DENIED'; END IF;
 SELECT * INTO dev FROM public.devices WHERE id=p_device FOR SHARE;
 IF NOT FOUND OR dev.status_enum_217<>'OPERATIVO' OR dev.driver_id_text_217 IS NULL
 THEN RETURN 'DENIED'; END IF;
 SELECT * INTO authority FROM public.device_credential_authority WHERE device_row_id=p_device FOR SHARE;
 IF NOT FOUND OR authority.revoked_at IS NOT NULL OR authority.generation<>p_generation
 OR authority.driver_id IS DISTINCT FROM dev.driver_id_text_217
 THEN RETURN 'DENIED'; END IF;
 INSERT INTO public.playback_event_receipts
 (device_row_id,event_id,driver_id,device_generation,device_id_snapshot,video_id,event_type,occurred_at_ms,lat,lng)
 VALUES(p_device,p_event,authority.driver_id,p_generation,dev.device_id,p_video,p_type,p_occurred,p_lat,p_lng)
 ON CONFLICT(device_row_id,event_id) DO NOTHING RETURNING event_id INTO inserted;
 IF FOUND THEN RETURN 'RECEIVED_NEW'; END IF;
 SELECT * INTO existing FROM public.playback_event_receipts
 WHERE device_row_id=p_device AND event_id=p_event;
 IF FOUND AND existing.driver_id=authority.driver_id
 AND existing.device_generation=p_generation AND existing.device_id_snapshot=dev.device_id
 AND existing.video_id=p_video AND existing.event_type=p_type AND existing.occurred_at_ms=p_occurred
 AND existing.lat IS NOT DISTINCT FROM p_lat AND existing.lng IS NOT DISTINCT FROM p_lng
 THEN RETURN 'RECEIVED_REPLAY'; END IF;
 RETURN 'CONFLICT';
END
$receive$;
REVOKE ALL ON FUNCTION public.fixture_receive_playback(uuid,bigint,uuid,text,text,bigint,double precision,double precision)
FROM PUBLIC, anon, authenticated, service_role;

DO $test$
DECLARE
 d constant uuid:='00000000-0000-4000-8000-000000000001';
 e constant uuid:='10000000-0000-4000-8000-000000000001';
 other constant uuid:='10000000-0000-4000-8000-000000000002';
 old_ms constant bigint:=1700000000123;
BEGIN
 IF public.fixture_receive_playback(d,1,e,'archived-video','START',old_ms,NULL,NULL)<>'RECEIVED_NEW'
 OR public.fixture_receive_playback(d,1,e,'archived-video','START',old_ms,NULL,NULL)<>'RECEIVED_REPLAY'
 OR public.fixture_receive_playback(d,1,e,'archived-video','END',old_ms,NULL,NULL)<>'CONFLICT'
 OR public.fixture_receive_playback(d,1,e,'archived-video','START',old_ms,0,NULL)<>'CONFLICT'
 OR public.fixture_receive_playback(d,1,other,'archived-video','END',old_ms,NULL,NULL)<>'RECEIVED_NEW'
 OR public.fixture_receive_playback(d,0,other,'archived-video','END',old_ms,NULL,NULL)<>'DENIED'
 OR public.fixture_receive_playback(d,1,other,'archived-video','END',old_ms,'NaN'::float8,NULL)<>'DENIED'
 OR public.fixture_receive_playback(d,1,other,'archived-video','END',253402300799999,NULL,NULL)<>'DENIED'
 THEN RAISE EXCEPTION 'Receipt semantics failed'; END IF;
 IF (SELECT count(*) FROM public.playback_event_receipts)<>2
 OR EXISTS(SELECT 1 FROM public.playback_events)
 THEN RAISE EXCEPTION 'Receipt count or billing isolation failed'; END IF;
 IF has_table_privilege('authenticated','public.playback_event_receipts','INSERT')
 OR has_table_privilege('anon','public.playback_event_receipts','SELECT')
 OR has_function_privilege('service_role','public.fixture_receive_playback(uuid,bigint,uuid,text,text,bigint,double precision,double precision)','EXECUTE')
 THEN RAISE EXCEPTION 'Untrusted grant'; END IF;
 BEGIN
  UPDATE public.playback_event_receipts SET event_type='ERROR';
  RAISE EXCEPTION 'Mutable receipt';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 BEGIN
  DELETE FROM public.playback_event_receipts;
  RAISE EXCEPTION 'Deleted receipt';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
 BEGIN
  TRUNCATE public.playback_event_receipts;
  RAISE EXCEPTION 'Truncated receipt';
 EXCEPTION WHEN check_violation THEN NULL;
 END;
END
$test$;
BEGIN;
SELECT public.fixture_receive_playback('00000000-0000-4000-8000-000000000001',1,'10000000-0000-4000-8000-000000000003','archived-video','END',1700000000123,NULL,NULL);
ROLLBACK;
DO $test$
BEGIN
 IF (SELECT count(*) FROM public.playback_event_receipts)<>2 THEN RAISE EXCEPTION 'Rollback failed'; END IF;
END
$test$;
\echo TAD_POP_DURABLE_RECEIPT_BASE_PASS
