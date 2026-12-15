#!/usr/bin/env bash
# check-security-headers.sh - every block that sends security headers sends the whole set, and the
# embed carve-out omits exactly the one header it must.
#
# WHY THIS EXISTS. deploy/nginx-covex-site.conf repeats its header set in seven blocks, because a
# location that declares ANY add_header inherits NONE of the server-level ones (footgun 1 at the
# top of that file). That has already bitten once: a Report-Only policy added at server level and
# to /embed/ only, which landed, deployed, reloaded nginx cleanly and did nothing at all for the
# two locations that repeat their own headers. A per-block set is only safe if something counts
# the blocks.
#
# It also pins the ONE deliberate asymmetry. The covenant widget under /embed/ is meant to be
# framed by other sites: its policy says frame-ancestors *, and X-Frame-Options has no "allow any
# origin" value, so sending SAMEORIGIN there would forbid in older agents exactly what the policy
# permits. Every other block sends it. A gate that only counted headers would let someone
# "helpfully" add it to /embed/ and silently un-embed every widget.
#
# Exit codes: 0 pass; 1 a block is missing a header or the embed carve-out is wrong; 2 cannot
# verify (the config is missing, or it has no header blocks at all, so this graded nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
CONF="${1:-$HERE/deploy/nginx-covex-site.conf}"

[ -f "$CONF" ] || { echo "CANNOT VERIFY: nginx config missing: $CONF"; exit 2; }

# The anchor is Referrer-Policy: every block that hardens at all sends it, so it marks a block.
anchors=$(grep -c 'add_header Referrer-Policy' "$CONF" || true)
[ "$anchors" -gt 0 ] || { echo "CANNOT VERIFY: no add_header Referrer-Policy in $CONF, so this graded nothing"; exit 2; }

hsts=$(grep -c 'add_header Strict-Transport-Security' "$CONF" || true)
nosniff=$(grep -c 'add_header X-Content-Type-Options' "$CONF" || true)
perms=$(grep -c 'add_header Permissions-Policy' "$CONF" || true)
xfo=$(grep -c 'add_header X-Frame-Options' "$CONF" || true)
csp=$(grep -c 'add_header Content-Security-Policy "' "$CONF" || true)

fail=0
say_bad() { echo "SECURITY HEADER GATE RED: $1"; fail=1; }

# Every block sends these, one per block.
[ "$hsts"    -eq "$anchors" ] || say_bad "Strict-Transport-Security is on $hsts of $anchors blocks"
[ "$nosniff" -eq "$anchors" ] || say_bad "X-Content-Type-Options is on $nosniff of $anchors blocks"
[ "$perms"   -eq "$anchors" ] || say_bad "Permissions-Policy is on $perms of $anchors blocks"
[ "$csp"     -eq "$anchors" ] || say_bad "an enforcing Content-Security-Policy is on $csp of $anchors blocks"

# X-Frame-Options is on every block EXCEPT the embed carve-out.
want_xfo=$(( anchors - 1 ))
[ "$xfo" -eq "$want_xfo" ] || say_bad "X-Frame-Options is on $xfo blocks; expected $want_xfo (every block but the /embed/ carve-out)"

# And the one it must be absent from is specifically /embed/.
embed_xfo=$(awk '
  /location \^~ \/embed\// { inblk = 1; ind = match($0, /[^ ]/); next }
  inblk && /^[[:space:]]*}[[:space:]]*$/ { inblk = 0 }
  inblk && /add_header X-Frame-Options/ { n++ }
  END { print n + 0 }
' "$CONF")
embed_perms=$(awk '
  /location \^~ \/embed\// { inblk = 1; next }
  inblk && /^[[:space:]]*}[[:space:]]*$/ { inblk = 0 }
  inblk && /add_header Permissions-Policy/ { n++ }
  END { print n + 0 }
' "$CONF")
embed_fa=$(awk '
  /location \^~ \/embed\// { inblk = 1; next }
  inblk && /^[[:space:]]*}[[:space:]]*$/ { inblk = 0 }
  inblk && /frame-ancestors \*/ { n++ }
  END { print n + 0 }
' "$CONF")

[ "$embed_xfo" -eq 0 ] || say_bad "the /embed/ block sends X-Frame-Options ($embed_xfo lines); the widget is meant to be framed by other sites, and this forbids in old agents what its own frame-ancestors * permits"
[ "$embed_perms" -ge 1 ] || say_bad "the /embed/ block does not send Permissions-Policy; the carve-out is only about X-Frame-Options"
[ "$embed_fa" -ge 1 ] || say_bad "the /embed/ block no longer says frame-ancestors *; the widget would stop being embeddable"

[ "$fail" -eq 0 ] || {
  echo "  Fix: repeat the whole header set in every block that sets any header (footgun 1), and keep"
  echo "  X-Frame-Options out of /embed/ only."
  exit 1
}

echo "OK: $anchors header blocks, each with HSTS, nosniff, Referrer-Policy, Permissions-Policy and an"
echo "    enforcing CSP; X-Frame-Options on $xfo of them, absent from /embed/ alone, whose policy keeps"
echo "    frame-ancestors * so the covenant widget stays embeddable."
exit 0
