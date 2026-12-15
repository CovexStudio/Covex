#!/usr/bin/env bash
# Proves check-api-headers.sh can fail. A gate nobody has seen go red is decoration.
#
# Every required header is removed one at a time and the gate must go RED for that one; the whole
# set is present in the control and it must go GREEN; and the two ways of grading nothing must come
# back CANNOT VERIFY (exit 2) rather than as a pass.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GATE="$HERE/scripts/check-api-headers.sh"
REAL="$HERE/deploy/nginx-covex-api.conf"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
ok=0; failed=0
say() { if [ "$1" = 0 ]; then echo "ok   [$2]"; ok=$((ok+1)); else echo "FAIL [$2]"; failed=$((failed+1)); fi }

# control
cp "$REAL" "$WORK/control.conf"
bash "$GATE" "$WORK/control.conf" >/dev/null 2>&1
say $([ $? -eq 0 ] && echo 0 || echo 1) "the real config is green"

for h in Strict-Transport-Security X-Content-Type-Options Referrer-Policy Permissions-Policy X-Frame-Options; do
  grep -v "add_header $h" "$REAL" > "$WORK/no-$h.conf"
  bash "$GATE" "$WORK/no-$h.conf" >/dev/null 2>&1
  rc=$?
  # Removing the Referrer-Policy anchor leaves nothing to count against, which is CANNOT VERIFY (2),
  # not a pass. Every other removal is a hard RED (1). Either way it must NOT be 0.
  if [ "$h" = "Referrer-Policy" ]; then want=2; else want=1; fi
  say $([ "$rc" -eq "$want" ] && echo 0 || echo 1) "removing $h is refused (exit $rc, wanted $want)"
done

# X-Frame-Options present but not DENY
sed 's/add_header X-Frame-Options "DENY"/add_header X-Frame-Options "SAMEORIGIN"/' "$REAL" > "$WORK/sameorigin.conf"
bash "$GATE" "$WORK/sameorigin.conf" >/dev/null 2>&1
say $([ $? -eq 1 ] && echo 0 || echo 1) "X-Frame-Options SAMEORIGIN on an API is red"

# a second block that sets only one header: the nginx add_header footgun
awk '1; END { print ""; print "server {"; print "    add_header X-Content-Type-Options \"nosniff\" always;"; print "}" }' "$REAL" > "$WORK/footgun.conf"
bash "$GATE" "$WORK/footgun.conf" >/dev/null 2>&1
say $([ $? -eq 1 ] && echo 0 || echo 1) "a block setting only one header is red (the add_header footgun)"

# cannot verify: missing file
bash "$GATE" "$WORK/does-not-exist.conf" >/dev/null 2>&1
say $([ $? -eq 2 ] && echo 0 || echo 1) "a missing config is CANNOT VERIFY, never a pass"

# cannot verify: a config with no header block at all
printf 'server {\n    listen 443;\n}\n' > "$WORK/empty.conf"
bash "$GATE" "$WORK/empty.conf" >/dev/null 2>&1
say $([ $? -eq 2 ] && echo 0 || echo 1) "a config with no header block is CANNOT VERIFY, never a pass"

echo "---"
if [ "$failed" -ne 0 ]; then echo "SELFTEST FAIL: $ok ok, $failed failed"; exit 1; fi
echo "SELFTEST PASS: $ok demands met, every required header proven to go red on removal."
