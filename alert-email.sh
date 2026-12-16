#!/bin/bash
# Alertas operacionales TAD. La configuración se inyecta por entorno.
set -euo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
exec python3 -I "$SCRIPT_DIR/scripts/alert-email.py" "$@"
