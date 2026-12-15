#!/usr/bin/env bash
# Covex security-header parity gate. deploy/security-headers.mjs is the ONE source of the header
# set the site serves; deploy/render-security-headers.mjs writes it into every managed block of
# deploy/nginx-covex-site.conf and deploy/nginx-covex-staging.conf. This gate regenerates both in
# memory and demands the files on disk match, so an edit to a config that bypassed the source, or
# an edit to the source that was never rendered, is red before it can ship. A config with no
# managed block at all is "cannot verify" (exit 2), never a pass.
#
# Exit codes: 0 pass; 1 drift; 2 cannot verify (node, the source or a config missing).
#
#   scripts/check-security-headers-parity.sh [--module FILE] [--site FILE] [--staging FILE]
#
# The overrides exist for the selftest, which feeds this gate mutated copies and demands red.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
export MSYS_NO_PATHCONV=1
npath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

RENDERER="$HERE/deploy/render-security-headers.mjs"
MODULE="$HERE/deploy/security-headers.mjs"
SITE="$HERE/deploy/nginx-covex-site.conf"
STAGING="$HERE/deploy/nginx-covex-staging.conf"
while [ $# -gt 0 ]; do
  case "$1" in
    --module) MODULE="$2"; shift 2 ;;
    --site) SITE="$2"; shift 2 ;;
    --staging) STAGING="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done
command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so nothing can be rendered"; exit 2; }
[ -f "$RENDERER" ] || { echo "CANNOT VERIFY: renderer missing: $RENDERER"; exit 2; }
[ -f "$MODULE" ] || { echo "CANNOT VERIFY: header source missing: $MODULE"; exit 2; }

node "$(npath "$RENDERER")" --module "$(npath "$MODULE")" --site "$(npath "$SITE")" --staging "$(npath "$STAGING")"
rc=$?
[ "$rc" -eq 0 ] && echo "OK: every managed header block in both configs is exactly what deploy/security-headers.mjs renders."
exit "$rc"
