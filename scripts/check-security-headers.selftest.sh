#!/usr/bin/env bash
# Selftest for check-security-headers.sh. AGENTS.md rule 6: a gate is not trusted until it has been
# watched failing.
#
# The failure this must prove catchable is the one that already happened on this config: a header
# added to some blocks and not others, which deploys and reloads nginx cleanly and silently does
# nothing for the locations it missed. And its mirror, which is worse because it looks like
# diligence: adding X-Frame-Options to the /embed/ carve-out, which in older agents forbids exactly
# what that block's frame-ancestors * permits, un-embedding every covenant widget on other people's
# sites with no error anywhere.
#
#   red 1 (exit 1): Permissions-Policy dropped from one block
#   red 2 (exit 1): X-Frame-Options dropped from one non-embed block
#   red 3 (exit 1): X-Frame-Options ADDED to the /embed/ block
#   red 4 (exit 1): frame-ancestors * removed from /embed/
#   red 5 (exit 1): an enforcing CSP dropped from one block
#   red 6 (exit 2): the config is missing            -> CANNOT VERIFY
#   red 7 (exit 2): a config with no header blocks   -> it graded nothing
#   green:          the real config
#
# Exit 0 all cases behaved, 1 any case did not.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-security-headers.sh"
CONF="$HERE/deploy/nginx-covex-site.conf"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PASS=0; FAIL=0

[ -f "$GATE" ] || { echo "FATAL: gate missing: $GATE"; exit 2; }
[ -f "$CONF" ] || { echo "FATAL: config missing: $CONF"; exit 2; }

check() { # check <label> <want-exit> <must-mention> <conf>
  local label="$1" want="$2" needle="$3" conf="$4" out rc
  out=$(bash "$GATE" "$conf" 2>&1); rc=$?
  if [ "$rc" -eq "$want" ] && printf '%s' "$out" | grep -qi -- "$needle"; then
    PASS=$((PASS+1)); printf 'ok    %-56s -> exit %s\n' "$label" "$rc"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-56s -> wanted exit %s mentioning "%s", got %s: %s\n' \
      "$label" "$want" "$needle" "$rc" "$(printf '%s' "$out" | head -2 | tr '\n' ' ')"
  fi
}

# red 1: one block loses Permissions-Policy
awk 'BEGIN{done=0} /add_header Permissions-Policy/{if(!done){done=1;next}} {print}' "$CONF" > "$TMP/no-perms.conf"
check "Permissions-Policy dropped from one block" 1 "Permissions-Policy is on" "$TMP/no-perms.conf"

# red 2: one non-embed block loses X-Frame-Options
awk 'BEGIN{done=0} /add_header X-Frame-Options/{if(!done){done=1;next}} {print}' "$CONF" > "$TMP/no-xfo.conf"
check "X-Frame-Options dropped from one block" 1 "X-Frame-Options is on" "$TMP/no-xfo.conf"

# red 3: X-Frame-Options ADDED to /embed/ (the un-embedding mistake)
awk '
  /location \^~ \/embed\// { inblk = 1 }
  inblk && /add_header Permissions-Policy/ && !added {
    print "        add_header X-Frame-Options \"SAMEORIGIN\" always;"; added = 1
  }
  /^[[:space:]]*}[[:space:]]*$/ { inblk = 0 }
  { print }
' "$CONF" > "$TMP/embed-xfo.conf"
check "X-Frame-Options added to the /embed/ carve-out" 1 "the /embed/ block sends X-Frame-Options" "$TMP/embed-xfo.conf"

# red 4: /embed/ loses frame-ancestors *
sed 's/frame-ancestors \*/frame-ancestors '"'"'self'"'"'/g' "$CONF" > "$TMP/embed-self.conf"
check "/embed/ loses frame-ancestors *" 1 "frame-ancestors" "$TMP/embed-self.conf"

# red 5: one block loses its enforcing CSP
awk 'BEGIN{done=0} /add_header Content-Security-Policy "/{if(!done){done=1;next}} {print}' "$CONF" > "$TMP/no-csp.conf"
check "an enforcing CSP dropped from one block" 1 "Content-Security-Policy is on" "$TMP/no-csp.conf"

# red 6: the config is missing
check "the config does not exist" 2 "CANNOT VERIFY" "$TMP/not-there.conf"

# red 7: a config with no header blocks grades nothing
printf 'server {\n    listen 443 ssl;\n    server_name example.invalid;\n}\n' > "$TMP/bare.conf"
check "a config with no header blocks" 2 "CANNOT VERIFY" "$TMP/bare.conf"

# green
check "the real config" 0 "header blocks" "$CONF"

echo "---"
echo "passed=$PASS failed=$FAIL"
[ "$FAIL" -eq 0 ] || { echo "SELFTEST FAILED"; exit 1; }
echo "security-headers selftest PASS"
