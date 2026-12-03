#!/usr/bin/env bash
set -euo pipefail

die() {
  printf 'Fixture validation refused: %s\n' "$1" >&2
  exit 2
}

[[ $# -eq 1 ]] || die 'expected one mode'
case "$1" in
  --check-input|--validate) ;;
  *) die 'unknown mode' ;;
esac

case "${PORTAL:-}" in
  driver|advertiser|admin) ;;
  *) die 'unsupported portal' ;;
esac
[[ "${SOURCE_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || die 'invalid source SHA'
[[ "${DIGEST:-}" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'invalid digest'

if [[ "$1" == '--check-input' ]]; then
  printf 'Fixture input accepted; no publication or deployment authorized.\n'
  exit 0
fi

image="ghcr.io/tadtaxiadvertising/tad-dooh-platform-${PORTAL}-fixture@${DIGEST}"
docker pull "$image"
[[ "$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")" == "$SOURCE_SHA" ]] || die 'source SHA label mismatch'
[[ "$(docker image inspect --format '{{ index .Config.Labels "com.tad.release-purpose" }}' "$image")" == 'synthetic-fixture-not-for-production' ]] || die 'fixture label missing'
[[ "$(docker image inspect --format '{{ .Config.User }}' "$image")" == 'nextjs' ]] || die 'unexpected container user'

container=''
cleanup() {
  if [[ -n "$container" ]]; then
    docker rm -f "$container" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
container="$(docker run -d --pull never --network none --cap-drop ALL \
  --security-opt no-new-privileges --memory 768m --cpus 2 --pids-limit 128 \
  --env PORT=3000 \
  --env NEXT_PUBLIC_SUPABASE_URL=https://fixture.supabase.invalid \
  --env NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-anon-key \
  --env NEXT_PUBLIC_API_URL=http://127.0.0.1:5999 \
  --env BACKEND_INTERNAL_URL=http://127.0.0.1:5999 \
  "$image")"

healthy=false
for _ in {1..24}; do
  status="$(docker inspect --format '{{ .State.Status }}' "$container")"
  [[ "$status" == 'running' ]] || die 'container not running'
  if [[ "$(docker inspect --format '{{ if .State.Health }}{{ .State.Health.Status }}{{ end }}' "$container")" == 'healthy' ]]; then
    healthy=true
    break
  fi
  sleep 5
done
[[ "$healthy" == true ]] || die 'health check did not become healthy'

check_route() {
  local status
  status="$(docker exec "$container" curl --silent --show-error --max-time 10 \
    --output /tmp/tad-fixture-smoke.html --write-out '%{http_code}' \
    "http://127.0.0.1:3000/$1")"
  [[ "$status" == '200' ]] || die 'expected HTTP 200'
  docker exec "$container" test -s /tmp/tad-fixture-smoke.html
}

check_route "$PORTAL/login"
if [[ "$PORTAL" == 'driver' ]]; then
  check_route aviso-legal
  docker exec "$container" grep -Fq 'TAD Taxi Advertising' /tmp/tad-fixture-smoke.html
fi

printf 'PASS: immutable fixture, source label, non-root user, isolated health and login route.\n'
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf 'Isolated fixture runtime PASS: %s\nSource SHA: %s\nNo production or EasyPanel deployment performed.\n' "$image" "$SOURCE_SHA" >> "$GITHUB_STEP_SUMMARY"
fi
