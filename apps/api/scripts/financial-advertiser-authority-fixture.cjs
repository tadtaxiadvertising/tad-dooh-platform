"use strict";

// Shared disposable-fixture contract only. No ambient database connection,
// production schema changes or runtime registration. The callers own setup,
// isolation checks, transaction boundaries and synthetic enrollment.

async function createReviewedLinkTable(sql) {
  await sql(`CREATE TABLE fixture_advertiser_links (
    auth_user_id uuid PRIMARY KEY,
    advertiser_id uuid NOT NULL UNIQUE REFERENCES advertisers(id),
    correlation text NOT NULL UNIQUE REFERENCES idempotency_keys(key)
  )`);
}

async function installIdentityGenerations(sql) {
  for (const table of ["fixture_advertiser_links", "idempotency_keys", "campaigns"]) {
    await sql("ALTER TABLE " + table + " ADD COLUMN fixture_identity_generation bigint NOT NULL DEFAULT 0 CHECK (fixture_identity_generation >= 0)");
  }
  await sql(`CREATE FUNCTION fixture_advertiser_identity_generation()
    RETURNS trigger LANGUAGE plpgsql AS $advertiser_generation$
    DECLARE changed boolean;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'FIXTURE_ADVERTISER_GENERATION_IMMUTABLE';
      ELSIF TG_OP = 'INSERT' THEN
        IF NEW.fixture_identity_generation <> 0 THEN
          RAISE EXCEPTION 'FIXTURE_ADVERTISER_GENERATION_IMMUTABLE';
        END IF;
        RETURN NEW;
      END IF;
      IF NEW.fixture_identity_generation IS DISTINCT FROM OLD.fixture_identity_generation THEN
        RAISE EXCEPTION 'FIXTURE_ADVERTISER_GENERATION_IMMUTABLE';
      END IF;
      IF TG_TABLE_NAME = 'fixture_advertiser_links' THEN
        IF NEW.advertiser_id IS DISTINCT FROM OLD.advertiser_id THEN
          RAISE EXCEPTION 'FIXTURE_ADVERTISER_GENERATION_IMMUTABLE';
        END IF;
        changed := ROW(NEW.auth_user_id, NEW.correlation)
          IS DISTINCT FROM ROW(OLD.auth_user_id, OLD.correlation);
      ELSIF TG_TABLE_NAME = 'idempotency_keys' THEN
        IF ROW(NEW.id, NEW.key) IS DISTINCT FROM ROW(OLD.id, OLD.key) THEN
          RAISE EXCEPTION 'FIXTURE_ADVERTISER_GENERATION_IMMUTABLE';
        END IF;
        changed := ROW(NEW."driverId", NEW.path, NEW.method, NEW.request_hash, NEW."isLocked", NEW.response)
          IS DISTINCT FROM ROW(OLD."driverId", OLD.path, OLD.method, OLD.request_hash, OLD."isLocked", OLD.response);
      ELSE
        IF NEW.id IS DISTINCT FROM OLD.id THEN
          RAISE EXCEPTION 'FIXTURE_ADVERTISER_GENERATION_IMMUTABLE';
        END IF;
        changed := NEW.advertiser_id IS DISTINCT FROM OLD.advertiser_id;
      END IF;
      IF changed THEN NEW.fixture_identity_generation := OLD.fixture_identity_generation + 1; END IF;
      RETURN NEW;
    END;
    $advertiser_generation$`);
  for (const table of ["fixture_advertiser_links", "idempotency_keys", "campaigns"]) {
    await sql("CREATE TRIGGER fixture_advertiser_generation_guard BEFORE INSERT OR UPDATE OR DELETE ON " +
      table + " FOR EACH ROW EXECUTE FUNCTION fixture_advertiser_identity_generation()");
  }
}

function createAdvertiserAuthority(expected, campaignId, resolveFinancialAdvertiserLink) {
  const { authUserId: subject, entityId: advertiserId, correlation } = expected;
  const authority = client => ({
    async readUniqueLink(link) {
      const rows = await client.$queryRaw`
        SELECT auth_user_id AS "authUserId", advertiser_id AS "entityId", correlation
        FROM fixture_advertiser_links
        WHERE auth_user_id = ${link.authUserId}::uuid
           OR advertiser_id = ${link.entityId}::uuid OR correlation = ${link.correlation}
        LIMIT 2
      `;
      return rows.length === 1 ? rows[0] : null;
    },
  });
  const resolve = (client, input = expected) => resolveFinancialAdvertiserLink(
    client, authority(client), input.authUserId, input.entityId, input.correlation);
  async function lockSources(tx) {
    // Stable row identity before mutable values; never lock by a stale
    // subject alone. The receipt is validated again after obtaining locks.
    const [link] = await tx.$queryRaw`
      SELECT auth_user_id AS subject, correlation, fixture_identity_generation AS generation
      FROM fixture_advertiser_links WHERE advertiser_id = ${advertiserId}::uuid FOR SHARE
    `;
    if (!link || link.subject !== subject || link.correlation !== correlation)
      throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
    const [receipt] = await tx.$queryRaw`
      SELECT fixture_identity_generation AS generation FROM idempotency_keys
      WHERE key = ${correlation} FOR SHARE
    `;
    const [originalCampaign] = await tx.$queryRaw`
      SELECT advertiser_id AS owner, fixture_identity_generation AS generation
      FROM campaigns WHERE id = ${campaignId}::uuid FOR SHARE
    `;
    const accounts = await tx.$queryRaw`
      SELECT id FROM advertisers WHERE id = ${advertiserId}::uuid FOR SHARE
    `;
    if (!receipt || !originalCampaign || originalCampaign.owner !== advertiserId ||
        accounts.length !== 1) throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
    // Bind the reviewed original campaign, not an arbitrary replacement
    // belonging to the same advertiser.
    const stored = await tx.idempotencyKey.findUnique({ where: { key: correlation }, select: { response: true } });
    if (Buffer.byteLength(stored?.response || "", "utf8") > 4096)
      throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
    let decoded;
    try { decoded = JSON.parse(stored?.response || ""); }
    catch { throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED"); }
    if (decoded?.campaignId !== campaignId ||
        (await resolve(tx)).kind !== "advertiser-committed-link")
      throw new Error("FIXTURE_ADVERTISER_AUTHORITY_DENIED");
    return { link: link.generation, receipt: receipt.generation, campaign: originalCampaign.generation };
  }
  return { resolve, lockSources };
}

module.exports = { createReviewedLinkTable, installIdentityGenerations, createAdvertiserAuthority };
