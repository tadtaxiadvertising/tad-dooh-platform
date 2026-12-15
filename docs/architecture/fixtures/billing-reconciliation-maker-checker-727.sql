-- ISOLATED PROOF ONLY (#727). Never apply to production.
-- A grant requires two distinct, currently scoped managers; revocation is
-- immediate. Bootstrap and the NOLOGIN owner remain trusted fixture actors.
BEGIN;
CREATE ROLE tad_scope_checker_fixture LOGIN NOINHERIT;
GRANT USAGE ON SCHEMA billing_private_fixture TO tad_scope_checker_fixture;

-- A restored scope is a different authorization, even for the same UUIDs.
-- Only fixture bootstrap provisions these rows; managers cannot edit them.
ALTER TABLE billing_private_fixture.scope_manager_advertiser_fixture
  ADD COLUMN authorization_generation uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid();

-- A newly provisioned beneficiary is a new identity incarnation.
-- The existing registry is trusted fixture provisioning, not Supabase Auth.
ALTER TABLE public.billing_operator_login_fixture
  ADD COLUMN identity_generation uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid();
-- Needed for FOR SHARE; only the trusted NOLOGIN owner holds this privilege.
GRANT UPDATE (operator_id) ON public.billing_operator_login_fixture
  TO tad_scope_management_owner_fixture;

CREATE TABLE billing_private_fixture.scope_pair_fence_fixture (
  operator_id uuid NOT NULL,
  advertiser_id uuid NOT NULL,
  PRIMARY KEY (operator_id, advertiser_id)
);
CREATE TABLE billing_private_fixture.scope_grant_request_fixture (
  request_id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  operator_id uuid NOT NULL,
  advertiser_id uuid NOT NULL,
  maker_id uuid NOT NULL,
  maker_scope_generation uuid NOT NULL,
  beneficiary_generation uuid NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','APPROVED','CANCELLED')),
  resolved_by uuid,
  resolved_at timestamptz,
  CHECK (maker_id <> operator_id),
  CHECK ((state = 'PENDING' AND resolved_by IS NULL AND resolved_at IS NULL)
      OR (state <> 'PENDING' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)),
  CHECK (state <> 'APPROVED' OR (resolved_by <> maker_id AND resolved_by <> operator_id)),
  FOREIGN KEY (operator_id, advertiser_id)
    REFERENCES billing_private_fixture.scope_pair_fence_fixture(operator_id, advertiser_id)
);
CREATE UNIQUE INDEX scope_one_pending_fixture
  ON billing_private_fixture.scope_grant_request_fixture(operator_id, advertiser_id)
  WHERE state = 'PENDING';
REVOKE ALL ON billing_private_fixture.scope_pair_fence_fixture,
  billing_private_fixture.scope_grant_request_fixture FROM PUBLIC;
GRANT SELECT, INSERT ON billing_private_fixture.scope_pair_fence_fixture
  TO tad_scope_management_owner_fixture;
GRANT UPDATE (operator_id) ON billing_private_fixture.scope_pair_fence_fixture
  TO tad_scope_management_owner_fixture;
GRANT SELECT, INSERT ON billing_private_fixture.scope_grant_request_fixture
  TO tad_scope_management_owner_fixture;
GRANT UPDATE (state, resolved_by, resolved_at) ON billing_private_fixture.scope_grant_request_fixture
  TO tad_scope_management_owner_fixture;

-- The old direct grant/revoke path remains internal only.
REVOKE EXECUTE ON FUNCTION billing_private_fixture.change_operator_scope(uuid, uuid, boolean)
  FROM tad_scope_manager_fixture;

CREATE FUNCTION billing_private_fixture.current_scope_manager(p_operator uuid, p_advertiser uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  actor uuid;
BEGIN
  SELECT m.manager_id INTO actor FROM billing_private_fixture.scope_manager_fixture m
    JOIN billing_private_fixture.scope_manager_advertiser_fixture s USING (manager_id)
    WHERE m.login_role = session_user AND s.advertiser_id = p_advertiser
    FOR SHARE OF m, s;
  IF NOT FOUND OR p_operator IS NULL OR actor = p_operator THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope change not authorized';
  END IF;
  PERFORM 1 FROM public.billing_operator_login_fixture
    WHERE operator_id = p_operator FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope change not authorized';
  END IF;
  RETURN actor;
END;
$fixture$;

-- Stable pair lock serializes proposal, approval and revocation even when
-- the actual grant row does not exist. No caller receives direct DML.
CREATE FUNCTION billing_private_fixture.lock_scope_pair(p_operator uuid, p_advertiser uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp AS $fixture$
BEGIN
  INSERT INTO billing_private_fixture.scope_pair_fence_fixture VALUES (p_operator, p_advertiser)
    ON CONFLICT DO NOTHING;
  PERFORM 1 FROM billing_private_fixture.scope_pair_fence_fixture
    WHERE operator_id = p_operator AND advertiser_id = p_advertiser FOR UPDATE;
END;
$fixture$;

CREATE FUNCTION billing_private_fixture.propose_scope_grant(p_operator uuid, p_advertiser uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  actor uuid;
  generation uuid;
  target_generation uuid;
  result uuid;
BEGIN
  actor := billing_private_fixture.current_scope_manager(p_operator, p_advertiser);
  -- current_scope_manager holds a share lock on this exact grant row.
  SELECT authorization_generation INTO STRICT generation
    FROM billing_private_fixture.scope_manager_advertiser_fixture
    WHERE manager_id = actor AND advertiser_id = p_advertiser;
  -- The manager check also holds a share lock on the beneficiary registry.
  SELECT identity_generation INTO STRICT target_generation
    FROM public.billing_operator_login_fixture WHERE operator_id = p_operator;
  PERFORM billing_private_fixture.lock_scope_pair(p_operator, p_advertiser);
  IF EXISTS (SELECT 1 FROM public.billing_operator_scope_fixture
      WHERE operator_id = p_operator AND advertiser_id = p_advertiser) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Grant already active';
  END IF;
  INSERT INTO billing_private_fixture.scope_grant_request_fixture
    (operator_id, advertiser_id, maker_id, maker_scope_generation,
      beneficiary_generation, created_at, expires_at)
    VALUES (p_operator, p_advertiser, actor, generation, target_generation, statement_timestamp(),
      statement_timestamp() + interval '15 minutes')
    RETURNING request_id INTO result;
  RETURN result;
END;
$fixture$;

CREATE FUNCTION billing_private_fixture.approve_scope_grant(p_request uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  req billing_private_fixture.scope_grant_request_fixture%ROWTYPE;
  actor uuid;
BEGIN
  SELECT * INTO req FROM billing_private_fixture.scope_grant_request_fixture
    WHERE request_id = p_request;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope approval not authorized';
  END IF;
  actor := billing_private_fixture.current_scope_manager(req.operator_id, req.advertiser_id);
  PERFORM billing_private_fixture.lock_scope_pair(req.operator_id, req.advertiser_id);
  SELECT * INTO req FROM billing_private_fixture.scope_grant_request_fixture
    WHERE request_id = p_request FOR UPDATE;
  IF req.state <> 'PENDING' OR req.maker_id = actor
      OR req.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope approval not authorized';
  END IF;
  PERFORM 1 FROM billing_private_fixture.scope_manager_fixture m
    JOIN billing_private_fixture.scope_manager_advertiser_fixture s USING (manager_id)
    WHERE m.manager_id = req.maker_id AND s.advertiser_id = req.advertiser_id
      AND s.authorization_generation = req.maker_scope_generation
    FOR SHARE OF m, s;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope approval not authorized';
  END IF;
  -- The target row is locked by current_scope_manager. Restoring an
  -- operator UUID does not restore an earlier proposal's authority.
  PERFORM 1 FROM public.billing_operator_login_fixture
    WHERE operator_id = req.operator_id
      AND identity_generation = req.beneficiary_generation FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Scope approval not authorized';
  END IF;
  IF billing_private_fixture.change_operator_scope(req.operator_id, req.advertiser_id, true)
      <> 'GRANTED' THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'Grant state changed';
  END IF;
  UPDATE billing_private_fixture.scope_grant_request_fixture
    SET state = 'APPROVED', resolved_by = actor, resolved_at = clock_timestamp()
    WHERE request_id = p_request;
  RETURN 'APPROVED';
END;
$fixture$;

CREATE FUNCTION billing_private_fixture.revoke_operator_scope(p_operator uuid, p_advertiser uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $fixture$
DECLARE
  actor uuid;
  result text;
BEGIN
  actor := billing_private_fixture.current_scope_manager(p_operator, p_advertiser);
  PERFORM billing_private_fixture.lock_scope_pair(p_operator, p_advertiser);
  result := billing_private_fixture.change_operator_scope(p_operator, p_advertiser, false);
  UPDATE billing_private_fixture.scope_grant_request_fixture
    SET state = 'CANCELLED', resolved_by = actor, resolved_at = clock_timestamp()
    WHERE operator_id = p_operator AND advertiser_id = p_advertiser AND state = 'PENDING';
  RETURN result;
END;
$fixture$;

REVOKE ALL ON FUNCTION billing_private_fixture.current_scope_manager(uuid, uuid),
  billing_private_fixture.lock_scope_pair(uuid, uuid),
  billing_private_fixture.propose_scope_grant(uuid, uuid),
  billing_private_fixture.approve_scope_grant(uuid),
  billing_private_fixture.revoke_operator_scope(uuid, uuid) FROM PUBLIC;
ALTER FUNCTION billing_private_fixture.current_scope_manager(uuid, uuid) OWNER TO tad_scope_management_owner_fixture;
ALTER FUNCTION billing_private_fixture.lock_scope_pair(uuid, uuid) OWNER TO tad_scope_management_owner_fixture;
ALTER FUNCTION billing_private_fixture.propose_scope_grant(uuid, uuid) OWNER TO tad_scope_management_owner_fixture;
ALTER FUNCTION billing_private_fixture.approve_scope_grant(uuid) OWNER TO tad_scope_management_owner_fixture;
ALTER FUNCTION billing_private_fixture.revoke_operator_scope(uuid, uuid) OWNER TO tad_scope_management_owner_fixture;
GRANT EXECUTE ON FUNCTION billing_private_fixture.propose_scope_grant(uuid, uuid),
  billing_private_fixture.approve_scope_grant(uuid),
  billing_private_fixture.revoke_operator_scope(uuid, uuid)
  TO tad_scope_manager_fixture, tad_scope_checker_fixture;
COMMIT;
