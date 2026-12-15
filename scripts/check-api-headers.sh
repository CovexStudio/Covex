#!/usr/bin/env bash
# The API vhost carries the whole security header set in every block that sets any header.
#
# WHY THIS EXISTS, AND WHY IT IS NOT check-security-headers.sh. That gate grades the SITE config:
# it requires an enforcing Content-Security-Policy on every block and an /embed/ carve-out that
# keeps frame-ancestors *. Neither applies to a JSON API served from one block, so pointing it
# here reports RED on a healthy config, which is worse than not checking.
#
# What it was actually costing: the renderer owns the site and staging configs, this file is
# maintained by hand, and the site gate defaults to the site config. So NOTHING inspected the API
# vhost. On 2026-09-08 api.covex.studio was serving no Permissions-Policy at all, on the wire,
# while the header gate reported OK.
#
# THE FOOTGUN THIS GUARDS. nginx add_header does not inherit into a block that sets its own
# headers. A block that adds one header silently drops every header set above it. So the rule is
# not "the header appears somewhere", it is "every block that sets any header sets all of them".
#
# Three outcomes, never two. A config that cannot be read, or that carries no header block at all,
# is CANNOT VERIFY (exit 2) and not a pass: a gate that grades nothing must not report green.
#
# Exit: 0 pass, 1 red, 2 cannot verify.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONF="${1:-$HERE/deploy/nginx-covex-api.conf}"

[ -f "$CONF" ] || { echo "CANNOT VERIFY: nginx config missing: $CONF"; exit 2; }

REQUIRED="Strict-Transport-Security X-Content-Type-Options Referrer-Policy Permissions-Policy X-Frame-Options"

blocks=$(grep -c 'add_header Referrer-Policy' "$CONF" || true)
[ "$blocks" -gt 0 ] || { echo "CANNOT VERIFY: no add_header Referrer-Policy in $CONF, so this graded nothing"; exit 2; }

red=0
for h in $REQUIRED; do
  n=$(grep -c "add_header $h" "$CONF" || true)
  if [ "$n" -ne "$blocks" ]; then
    echo "API HEADER GATE RED: $h is on $n block(s); expected $blocks, one per header block"
    red=1
  fi
done

# X-Frame-Options on an API must be DENY: there is nothing here anyone should frame.
if grep -q 'add_header X-Frame-Options' "$CONF" && ! grep -q 'add_header X-Frame-Options "DENY"' "$CONF"; then
  echo "API HEADER GATE RED: X-Frame-Options is not DENY; an API has nothing worth framing"
  red=1
fi

if [ "$red" -ne 0 ]; then
  echo "  Fix: repeat the whole set in every block that sets any header. nginx add_header does not"
  echo "  inherit into a block that sets its own."
  exit 1
fi

echo "OK: $blocks API header block(s), each carrying $(echo $REQUIRED | wc -w) headers, X-Frame-Options DENY."
