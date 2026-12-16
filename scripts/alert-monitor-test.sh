#!/bin/bash
set -euo pipefail
ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT
mkdir "$TMP/bin"
cp "$ROOT/alert-monitor.sh" "$TMP/alert-monitor.sh"
export FIXTURE_CHECKS="$TMP/checks" FIXTURE_ALERTS="$TMP/alerts"
cat > "$TMP/bin/curl" <<'MOCK'
#!/bin/bash
set -eu
printf '%s\n' "${@: -1}" >> "$FIXTURE_CHECKS"
for arg in "$@"; do
  [[ "$arg" != -k && "$arg" != --insecure ]] || exit 99
done
case "${@: -1}" in
  *tad.adm.*) exit 7;;
  *tad.api.*|*tad.driver.*|*tad.player.*) printf '200';;
  *) exit 99;;
esac
MOCK
cat > "$TMP/alert-email.sh" <<'MOCK'
#!/bin/bash
printf '%s\n' "$*" >> "$FIXTURE_ALERTS"
exit 1
MOCK
chmod +x "$TMP/bin/curl"
export PATH="$TMP/bin:$PATH"
(cd /; bash "$TMP/alert-monitor.sh" --once) > "$TMP/output"
[[ $(wc -l < "$FIXTURE_CHECKS") -eq 4 ]]
[[ $(wc -l < "$FIXTURE_ALERTS") -eq 1 ]]
grep -q 'HTTP 000' "$FIXTURE_ALERTS"
grep -q 'Aceptación SMTP no confirmada' "$TMP/output"
grep -q 'Player' "$TMP/output"
: > "$FIXTURE_CHECKS"
: > "$FIXTURE_ALERTS"
(cd /; bash "$TMP/alert-monitor.sh" --once --no-email) > "$TMP/output"
[[ $(wc -l < "$FIXTURE_CHECKS") -eq 4 ]]
[[ ! -s "$FIXTURE_ALERTS" ]]
echo 'TAD_ALERT_MONITOR_FIXTURE_PASS'
