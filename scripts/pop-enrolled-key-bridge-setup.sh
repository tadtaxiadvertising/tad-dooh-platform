#!/usr/bin/env bash
# Synthetic PostgreSQL fixture only. Caller owns checked graceful cleanup.
set -euo pipefail
test "$#" -eq 2
name="$1"
socket="$2"
[[ "$name" =~ ^tad-device-authority-[0-9]+-[0-9]+$ ]]
[[ "$socket" =~ ^/tmp/tad-enrolled-key-[A-Za-z0-9]+/sock$ ]]
test -d "$socket"
test ! -L "$socket"
test ! -e "$socket/.s.PGSQL.5432"
db=tad_device_credential_fixture
cd "$(dirname "$0")/.."
docker run --rm -d --network none --name "$name" --mount "type=bind,source=$socket,target=/var/run/postgresql" -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB="$db" postgres:16
for trial in $(seq 1 60); do
  if docker exec "$name" pg_isready -U postgres -d "$db" >/dev/null 2>&1 && test "$(docker exec "$name" cat /proc/1/comm)" = postgres; then break; fi
  sleep 1
done
docker cp apps/api/prisma/candidates/device-credential-authority.sql "$name:/tmp/device-credential-authority.sql"
docker cp apps/api/prisma/candidates/device-credential-authority.contract.sql "$name:/tmp/device-credential-authority.contract.sql"
docker cp apps/api/prisma/candidates/device-authority-lifecycle-fence.sql "$name:/tmp/device-authority-lifecycle-fence.sql"
docker cp apps/api/prisma/candidates/device-authority-lifecycle-fence.contract.sql "$name:/tmp/device-authority-lifecycle-fence.contract.sql"
docker cp apps/api/prisma/candidates/device-authority-least-privilege.contract.sql "$name:/tmp/device-authority-least-privilege.contract.sql"
docker cp apps/api/prisma/candidates/device-authority-rotation-receipts.contract.sql "$name:/tmp/device-authority-rotation-receipts.contract.sql"
docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" -f /tmp/device-authority-rotation-receipts.contract.sql
bash scripts/device-authority-rotation-concurrency.sh "$name"
docker cp apps/api/prisma/candidates/auth-subject-registry.sql "$name:/tmp/auth-subject-registry.sql"
docker cp apps/api/prisma/candidates/device-rotation-admin-fence.contract.sql "$name:/tmp/device-rotation-admin-fence.contract.sql"
docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" -f /tmp/device-rotation-admin-fence.contract.sql
bash scripts/device-rotation-admin-fence-concurrency.sh "$name"
docker cp apps/api/prisma/candidates/device-possession-consumption.contract.sql "$name:/tmp/device-possession-consumption.contract.sql"
docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" -f /tmp/device-possession-consumption.contract.sql
bash scripts/device-possession-consumption-concurrency.sh "$name"
node --experimental-strip-types scripts/device-possession-crypto-sql-rehearsal.mjs "$name"
docker cp apps/api/prisma/candidates/device-first-key-enrollment.contract.sql "$name:/tmp/device-first-key-enrollment.contract.sql"
docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" -f /tmp/device-first-key-enrollment.contract.sql
bash scripts/device-first-key-enrollment-concurrency.sh "$name"
node --experimental-strip-types scripts/device-first-key-crypto-sql-rehearsal.mjs "$name"
for file in playback-event-receipts.sql device-playback-enrolled-key-view.contract.sql device-playback-rotation-key-history.contract.sql device-playback-key-reservation.contract.sql device-playback-signed-current-key.contract.sql; do
  docker cp "apps/api/prisma/candidates/$file" "$name:/tmp/$file"
  docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" -f "/tmp/$file"
done
docker exec "$name" psql -X -v ON_ERROR_STOP=1 -U postgres -d "$db" -c 'CREATE TABLE public.playback_events(id uuid PRIMARY KEY,verified boolean NOT NULL)'
