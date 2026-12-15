-- ISOLATED PROOF ONLY (#727). Never apply to production.
-- Distinct fixture manager login; not a production identity/provisioning model.
-- The bootstrap administrator alone provisions manager identity and scope.
BEGIN;
CREATE ROLE tad_scope_manager_fixture LOGIN NOINHERIT;
CREATE ROLE tad_scope_management_owner_fixture NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA billing_private_fixture TO
  tad_scope_manager_fixture, tad_scope_management_owner_fixture;
GRANT USAGE ON SCHEMA public TO tad_scope_management_owner_fixture;

CREATE TABLE billing_private_fixture.scope_manager_fixture (
  login_role name PRIMARY KEY,
  manager_id uuid NOT NULL UNIQUE
);
CREATE TABLE billing_private_fixture.scope_manager_advertiser_fixture (
  manager_id uuid NOT NULL REFERENCES billing_private_fixture.scope_manager_fixture(manager_id),
  advertiser_id uuid NOT NULL REFERENCES public.advertisers(id),
  PRIMARY KEY (manager_id, advertiser_id)
);
CREATE TABLE billing_private_fixture.scope_change_audit_fixture (
  event_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  manager_id uuid NOT NULL,
  operator_id uuid NOT NULL,
  advertiser_id uuid NOT NULL,
  granted boolean NOT NULL,
  occurred_at timestamptz NOT NULL
);
REVOKE ALL ON billing_private_fixture.scope_manager_fixture,
  billing_private_fixture.scope_manager_advertiser_fixture,
  billing_private_fixture.scope_change_audit_fixture FROM PUBLIC;
CREATE TRIGGER scope_change_audit_append_only
  BEFORE UPDATE OR DELETE ON billing_private_fixture.scope_change_audit_fixture
  FOR EACH ROW EXECUTE FUNCTION public.guard_billing_reconciliation_fixture();

GRANT SELECT ON billing_private_fixture.scope_manager_fixture,
  billing_private_fixture.scope_manager_advertiser_fixture,
  public.billing_operator_login_fixture TO tad_scope_management_owner_fixture;
-- FOR SHARE requires UPDATE privilege on at least one column.
-- The owner cannot log in and is not granted to any caller.
GRANT UPDATE (manager_id) ON billing_private_fixture.scope_manager_fixture,
  billing_private_fixture.scope_manager_advertiser_fixture
  TO tad_scope_management_owner_fixture;
GRANT SELECT, INSERT, DELETE ON public.billing_operator_scope_fixture
  TO tad_scope_management_owner_fixture;
GRANT INSERT ON billing_private_fixture.scope_change_audit_fixture
  TO tad_scope_management_owner_fixture;

CREATE FUNCTION billing_private_fixture.change_operator_scope(
  p_operator uuid, p_advertiser uuid, p_grant boolean
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  manager uuid;
  affected bigint;
BEGIN
  SELECT manager_id INTO manager
    FROM billing_private_fixture.scope_manager_fixture
    WHERE login_role = session_user FOR SHARE;
  IF NOT FOUND OR p_operator IS NULL OR p_advertiser IS NULL
    OR p_grant IS NULL OR p_operator = manager THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope change not authorized';
  END IF;
  PERFORM 1 FROM billing_private_fixture.scope_manager_advertiser_fixture
    WHERE manager_id = manager AND advertiser_id = p_advertiser FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope change not authorized';
  END IF;
  -- Static fixture operator registry: real provisioning/deprovisioning
  -- and canonical Auth identity still require a reviewed contract.
  PERFORM 1 FROM public.billing_operator_login_fixture
    WHERE operator_id = p_operator;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope change not authorized';
  END IF;
  IF p_grant THEN
    INSERT INTO public.billing_operator_scope_fixture(operator_id, advertiser_id)
      VALUES (p_operator, p_advertiser) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.billing_operator_scope_fixture
      WHERE operator_id = p_operator AND advertiser_id = p_advertiser;
  END IF;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN
    RETURN 'UNCHANGED';
  END IF;
  INSERT INTO billing_private_fixture.scope_change_audit_fixture
    (manager_id, operator_id, advertiser_id, granted, occurred_at)
    VALUES (manager, p_operator, p_advertiser, p_grant, statement_timestamp());
  RETURN CASE WHEN p_grant THEN 'GRANTED' ELSE 'REVOKED' END;
END;
$fixture$;
REVOKE ALL ON FUNCTION billing_private_fixture.change_operator_scope(uuid, uuid, boolean) FROM PUBLIC;
ALTER FUNCTION billing_private_fixture.change_operator_scope(uuid, uuid, boolean)
  OWNER TO tad_scope_management_owner_fixture;
GRANT EXECUTE ON FUNCTION billing_private_fixture.change_operator_scope(uuid, uuid, boolean)
  TO tad_scope_manager_fixture;
COMMIT;
