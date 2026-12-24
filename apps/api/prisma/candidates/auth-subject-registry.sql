-- AUTH-011 EXPAND rehearsal only. Deliberately outside Prisma migrations.
-- No backfill, no role grants, no automatic deployment, no Auth mutations.
BEGIN;

CREATE TABLE public.auth_subject_registry (
  auth_subject uuid PRIMARY KEY,
  origin text NOT NULL CHECK (origin IN ('DRIVER_REGISTRATION', 'ADMIN', 'ADVERTISER')),
  registration_correlation text UNIQUE,
  entity_id text,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'BOUND', 'REVOKED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_subject_registry_origin_correlation CHECK (
    (origin = 'DRIVER_REGISTRATION' AND registration_correlation IS NOT NULL
      AND registration_correlation ~ '^[a-f0-9]{64}$')
    OR (origin = 'ADMIN' AND registration_correlation IS NULL)
    OR (origin = 'ADVERTISER' AND (
      registration_correlation IS NULL OR registration_correlation ~ '^[a-f0-9]{64}
  ),
  CONSTRAINT auth_subject_registry_entity CHECK (
    (entity_id IS NULL OR (length(entity_id) BETWEEN 1 AND 128 AND entity_id = btrim(entity_id)))
    AND (state <> 'PENDING' OR entity_id IS NULL)
    AND (state <> 'BOUND' OR entity_id IS NOT NULL)
  ),
  -- Retain entity ownership even when revoked; reassignment requires reviewed
  -- recovery, not a generic upsert or an expiry cleanup.
  CONSTRAINT auth_subject_registry_origin_entity UNIQUE (origin, entity_id)
);

ALTER TABLE public.auth_subject_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_subject_registry FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.auth_subject_registry_preserve() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $registry$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Subject classifications cannot be removed' USING ERRCODE = '23514';
  END IF;
  IF NEW.auth_subject IS DISTINCT FROM OLD.auth_subject
    OR NEW.origin IS DISTINCT FROM OLD.origin
    OR NEW.registration_correlation IS DISTINCT FROM OLD.registration_correlation
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.entity_id IS NOT NULL AND NEW.entity_id IS DISTINCT FROM OLD.entity_id)
    OR (OLD.state = 'BOUND' AND NEW.state = 'PENDING')
    OR (OLD.state = 'REVOKED' AND (
      NEW.state IS DISTINCT FROM OLD.state OR NEW.entity_id IS DISTINCT FROM OLD.entity_id
    ))
  THEN
    RAISE EXCEPTION 'Immutable subject classification or invalid transition' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := statement_timestamp();
  RETURN NEW;
END;
$registry$;

REVOKE ALL ON FUNCTION public.auth_subject_registry_preserve() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER auth_subject_registry_preserve_row
BEFORE UPDATE OR DELETE ON public.auth_subject_registry
FOR EACH ROW EXECUTE FUNCTION public.auth_subject_registry_preserve();

CREATE TRIGGER auth_subject_registry_preserve_truncate
BEFORE TRUNCATE ON public.auth_subject_registry
FOR EACH STATEMENT EXECUTE FUNCTION public.auth_subject_registry_preserve();

COMMIT;

    ))
  ),
  CONSTRAINT auth_subject_registry_entity CHECK (
    (entity_id IS NULL OR (length(entity_id) BETWEEN 1 AND 128 AND entity_id = btrim(entity_id)))
    AND (state <> 'PENDING' OR entity_id IS NULL)
    AND (state <> 'BOUND' OR entity_id IS NOT NULL)
  ),
  -- Retain entity ownership even when revoked; reassignment requires reviewed
  -- recovery, not a generic upsert or an expiry cleanup.
  CONSTRAINT auth_subject_registry_origin_entity UNIQUE (origin, entity_id)
);

ALTER TABLE public.auth_subject_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_subject_registry FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.auth_subject_registry_preserve() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $registry$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'Subject classifications cannot be removed' USING ERRCODE = '23514';
  END IF;
  IF NEW.auth_subject IS DISTINCT FROM OLD.auth_subject
    OR NEW.origin IS DISTINCT FROM OLD.origin
    OR NEW.registration_correlation IS DISTINCT FROM OLD.registration_correlation
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (OLD.entity_id IS NOT NULL AND NEW.entity_id IS DISTINCT FROM OLD.entity_id)
    OR (OLD.state = 'BOUND' AND NEW.state = 'PENDING')
    OR (OLD.state = 'REVOKED' AND (
      NEW.state IS DISTINCT FROM OLD.state OR NEW.entity_id IS DISTINCT FROM OLD.entity_id
    ))
  THEN
    RAISE EXCEPTION 'Immutable subject classification or invalid transition' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := statement_timestamp();
  RETURN NEW;
END;
$registry$;

REVOKE ALL ON FUNCTION public.auth_subject_registry_preserve() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER auth_subject_registry_preserve_row
BEFORE UPDATE OR DELETE ON public.auth_subject_registry
FOR EACH ROW EXECUTE FUNCTION public.auth_subject_registry_preserve();

CREATE TRIGGER auth_subject_registry_preserve_truncate
BEFORE TRUNCATE ON public.auth_subject_registry
FOR EACH STATEMENT EXECUTE FUNCTION public.auth_subject_registry_preserve();

COMMIT;
