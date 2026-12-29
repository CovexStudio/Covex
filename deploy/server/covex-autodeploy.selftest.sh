#!/usr/bin/env bash
# Prove the auto-deployer's two decision functions can REFUSE, by feeding them the shapes a real
# box produces when it is unwell. Needs no root, no network, no systemd, so it runs in the local gate.
#
# Rule 6 in the contributor notes: a gate is not trusted until you have watched it fail. The dangerous failure
# for this particular gate is the silent-yes: a /status that is truncated, malformed, or missing the
# sync block being read as "healthy" and a deploy proceeding onto a node that is still resyncing.
# Every case below that expects REFUSE is a real way that has happened or could.
#
# Exit 0 all cases behaved, 1 any case did not.
set -uo pipefail
cd "$(dirname "$0")"

export COVEX_AUTODEPLOY_LIB_ONLY=1
# shellcheck disable=SC1091
. ./covex-autodeploy.sh || { echo "FATAL: could not source covex-autodeploy.sh"; exit 1; }
# Unset it again immediately. It has to be EXPORTED for the source above, but the later cases run
# the script as a child process, and a child that inherits it returns instantly having done nothing
# while reporting exit 0. That made two refusal cases silently pass as "no output, exit 0" on the
# first run of this selftest, which is precisely the silent-yes this file exists to catch.
unset COVEX_AUTODEPLOY_LIB_ONLY

# $PY is resolved by the sourced script (python3, falling back to python). Exit 2, not 0: a grader
# that cannot grade must never look like a pass (the check rule).
[ -n "${PY:-}" ] || { echo "FATAL: no python interpreter, so this cannot grade anything"; exit 2; }
type node_verdict   >/dev/null 2>&1 || { echo "FATAL: node_verdict was not defined"; exit 1; }
type post_install_verdict >/dev/null 2>&1 || { echo "FATAL: post_install_verdict was not defined"; exit 1; }
type is_quarantined >/dev/null 2>&1 || { echo "FATAL: is_quarantined was not defined"; exit 1; }
type gate_pass_ok   >/dev/null 2>&1 || { echo "FATAL: gate_pass_ok was not defined"; exit 1; }
type deploy_scope   >/dev/null 2>&1 || { echo "FATAL: deploy_scope was not defined"; exit 1; }
type pause_verdict  >/dev/null 2>&1 || { echo "FATAL: pause_verdict was not defined"; exit 1; }

PASS=0; FAIL=0

echo "== production roots: script defaults and unit wiring must agree =="
EXPECTED_WALLET_ROOT=/opt/covex-wallet/web/dist
UNIT_WALLET_ROOT=$(sed -n 's/^Environment=COVEX_WALLET_ROOT=//p' ./covex-autodeploy.service)
if [ "${DEFAULT_WALLET_ROOT:-}" = "$EXPECTED_WALLET_ROOT" ] \
   && [ "$UNIT_WALLET_ROOT" = "$EXPECTED_WALLET_ROOT" ]; then
  PASS=$((PASS+1)); echo "ok    hosted wallet default matches the atomic production symlink"
else
  FAIL=$((FAIL+1)); printf 'FAIL  wallet roots drifted (script=%s unit=%s expected=%s)\n' \
    "${DEFAULT_WALLET_ROOT:-unset}" "${UNIT_WALLET_ROOT:-unset}" "$EXPECTED_WALLET_ROOT"
fi

check() { # check <want OK|REFUSE> <label> <json>
  local want="$1" label="$2" json="$3" got verdict
  got=$(printf '%s' "$json" | node_verdict)
  case "$got" in OK) verdict=OK ;; *) verdict=REFUSE ;; esac
  if [ "$verdict" = "$want" ]; then
    PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$label" "$got"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s, got %s\n' "$label" "$want" "$got"
  fi
}

HEALTHY='{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0,"stall_reason":""}}}'

echo "== pause_verdict: a pause must identify its owner, reason and deadline =="
P=$(mktemp) || exit 2
P_NOW=$(date -u +%s)
P_FUTURE=$(date -u -d "@$((P_NOW + 3600))" +%FT%TZ)
P_PAST=$(date -u -d "@$((P_NOW - 60))" +%FT%TZ)
P_TOO_FAR=$(date -u -d "@$((P_NOW + 604801))" +%FT%TZ)
p_check() { # p_check <want-prefix> <label> <file>
  local got
  got=$(pause_verdict "$3" "$P_NOW")
  if [[ "$got" == "$1"* ]]; then
    PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$2" "${got%% *}"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s, got %s\n' "$2" "$1" "$got"
  fi
}

p_check CLEAR "an absent record leaves deployment unpaused" "$P.missing"
printf 'version=1\noperator=ops@example.invalid\nreason=planned maintenance\nexpires_at=%s\n' "$P_FUTURE" > "$P"
p_check ACTIVE "a complete future-dated record pauses deployment" "$P"
sed "s/$P_FUTURE/$P_PAST/" "$P" > "$P.expired"
p_check EXPIRED "an explicit deadline resumes deployment" "$P.expired"
: > "$P"
p_check INVALID "a legacy zero-byte switch fails closed" "$P"
printf 'version=1\noperator=ops\nreason=maintenance\n' > "$P"
p_check INVALID "a missing expiry fails closed" "$P"
printf 'version=1\noperator=ops\noperator=other\nreason=maintenance\nexpires_at=%s\n' "$P_FUTURE" > "$P"
p_check INVALID "duplicate ownership metadata fails closed" "$P"
printf 'version=1\noperator=ops\nreason=maintenance\nexpires_at=not-a-date\n' > "$P"
p_check INVALID "an unreadable deadline fails closed" "$P"
printf 'version=1\noperator=ops\nreason=maintenance\nexpires_at=%s\n' "$P_TOO_FAR" > "$P"
p_check INVALID "a pause longer than the seven-day ceiling fails closed" "$P"
printf 'version=1\noperator=ops\nreason=%02050d\nexpires_at=%s\n' 0 "$P_FUTURE" > "$P"
p_check INVALID "an oversized pause record fails closed" "$P"

echo
echo "== pause control: the writer must create a record the deployer accepts =="
PC_BIN=$(mktemp -d) || exit 2
PC_FILE="$P.control"
printf '#!/usr/bin/env bash\necho 0\n' > "$PC_BIN/id"
chmod +x "$PC_BIN/id"
out=$(PATH="$PC_BIN:$PATH" COVEX_AUTODEPLOY_LIB="$PWD/covex-autodeploy.sh" \
      COVEX_AUTODEPLOY_KILL="$PC_FILE" bash ./covex-autodeploy-control.sh pause \
      --operator release-bot --reason "planned release" --until "$P_FUTURE" 2>&1); rc=$?
if [ "$rc" -eq 0 ] && [[ "$(pause_verdict "$PC_FILE" "$P_NOW")" == ACTIVE* ]]; then
  PASS=$((PASS+1)); echo "ok    pause control writes an accepted structured record"
else
  FAIL=$((FAIL+1)); echo "FAIL  pause control did not write a valid record (exit $rc): $out"
fi
out=$(PATH="$PC_BIN:$PATH" COVEX_AUTODEPLOY_LIB="$PWD/covex-autodeploy.sh" \
      COVEX_AUTODEPLOY_KILL="$PC_FILE" bash ./covex-autodeploy-control.sh resume 2>&1); rc=$?
if [ "$rc" -eq 0 ] && [ ! -e "$PC_FILE" ]; then
  PASS=$((PASS+1)); echo "ok    resume removes the structured record"
else
  FAIL=$((FAIL+1)); echo "FAIL  resume did not clear the record (exit $rc): $out"
fi
rm -rf "$PC_BIN" "$P" "$P.expired" "$PC_FILE"

echo "== node_verdict: the only input that may pass =="
check OK "fully healthy: connected and tip advancing" "$HEALTHY"

echo
echo "== node_verdict: must REFUSE =="
# The exact shape this box served on 2026-08-08 after a rescale SIGKILLed kaspad into a full
# utxoindex resync. Deploying into this window restarts the payment verifier while it is already
# degraded, and makes the installer's own health check unreliable because it reads this endpoint.
check REFUSE "tip frozen (the real 2026-08-08 resync shape)" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":true,"behind_daa":99,"stall_reason":"node_tip_frozen"}}}'
check REFUSE "node disconnected" \
  '{"status":"ok","node_connected":false,"node_sync":{"mainnet":{"connected":false,"stalled":false,"behind_daa":0}}}'
check REFUSE "status is not ok" \
  '{"status":"degraded","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}'
check REFUSE "status missing entirely" \
  '{"node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}'
check REFUSE "node_connected missing entirely" \
  '{"status":"ok","node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}'
check REFUSE "node_connected is the STRING \"true\", not a boolean" \
  '{"status":"ok","node_connected":"true","node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":0}}}'
check REFUSE "no node_sync block at all (older binary)" \
  '{"status":"ok","node_connected":true}'
check REFUSE "node_sync present but no mainnet key" \
  '{"status":"ok","node_connected":true,"node_sync":{"testnet_12":{"stalled":false}}}'
check REFUSE "mainnet present but no stalled flag" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"behind_daa":0}}}'
check REFUSE "stalled is the STRING \"false\"" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":"false","behind_daa":0}}}'
check REFUSE "stalled is null" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":null,"behind_daa":0}}}'
check REFUSE "mainnet connected is false" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":false,"stalled":false,"behind_daa":0}}}'
check REFUSE "mainnet connected is missing" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"stalled":false,"behind_daa":0}}}'
check REFUSE "mainnet is behind the tip" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":1}}}'
check REFUSE "boolean false is not a numeric lag" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":false}}}'
check REFUSE "string zero is not a numeric lag" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false,"behind_daa":"0"}}}'
check REFUSE "mainnet lag is missing" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"connected":true,"stalled":false}}}'
check REFUSE "truncated mid-object, as a dying service returns" \
  '{"status":"ok","node_connected":true,"node_sync":{"mainnet":{"stall'
check REFUSE "empty body" ''
check REFUSE "HTML error page from the edge, not JSON" '<html><body>502 Bad Gateway</body></html>'
check REFUSE "valid JSON but not an object" '[1,2,3]'

echo
echo "== post_install_verdict: commit and mainnet health are both mandatory =="
POST_SHA=1234567890abcdef1234567890abcdef12345678
POST_OTHER=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
post_check() { # post_check <want OK|REFUSE> <label> <json> <expected>
  local got verdict
  got=$(post_install_verdict "$3" "$4")
  case "$got" in OK) verdict=OK ;; *) verdict=REFUSE ;; esac
  if [ "$verdict" = "$1" ]; then
    PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$2" "$got"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s, got %s\n' "$2" "$1" "$got"
  fi
}
post_check OK "exact commit and healthy mainnet pass" \
  "{\"status\":\"ok\",\"git_commit\":\"${POST_SHA:0:8}\",\"git_commit_full\":\"$POST_SHA\",\"node_connected\":true,\"node_sync\":{\"mainnet\":{\"connected\":true,\"stalled\":false,\"behind_daa\":0}}}" "$POST_SHA"
post_check REFUSE "an abbreviated runtime commit is not identity" \
  "{\"status\":\"ok\",\"git_commit\":\"${POST_SHA:0:8}\",\"git_commit_full\":\"${POST_SHA:0:8}\",\"node_connected\":true,\"node_sync\":{\"mainnet\":{\"connected\":true,\"stalled\":false,\"behind_daa\":0}}}" "$POST_SHA"
post_check REFUSE "a different runtime commit is refused" \
  "{\"status\":\"ok\",\"git_commit\":\"${POST_OTHER:0:8}\",\"git_commit_full\":\"$POST_OTHER\",\"node_connected\":true,\"node_sync\":{\"mainnet\":{\"connected\":true,\"stalled\":false,\"behind_daa\":0}}}" "$POST_SHA"
post_check REFUSE "matching commit with degraded status is refused" \
  "{\"status\":\"degraded\",\"git_commit\":\"${POST_SHA:0:8}\",\"git_commit_full\":\"$POST_SHA\",\"node_connected\":true,\"node_sync\":{\"mainnet\":{\"connected\":true,\"stalled\":false,\"behind_daa\":0}}}" "$POST_SHA"
post_check REFUSE "matching commit with disconnected node is refused" \
  "{\"status\":\"ok\",\"git_commit\":\"${POST_SHA:0:8}\",\"git_commit_full\":\"$POST_SHA\",\"node_connected\":false,\"node_sync\":{\"mainnet\":{\"connected\":false,\"stalled\":false,\"behind_daa\":0}}}" "$POST_SHA"
post_check REFUSE "matching commit with stalled mainnet is refused" \
  "{\"status\":\"ok\",\"git_commit\":\"${POST_SHA:0:8}\",\"git_commit_full\":\"$POST_SHA\",\"node_connected\":true,\"node_sync\":{\"mainnet\":{\"connected\":true,\"stalled\":true,\"behind_daa\":4}}}" "$POST_SHA"
post_check REFUSE "matching commit with mainnet lag is refused" \
  "{\"status\":\"ok\",\"git_commit\":\"${POST_SHA:0:8}\",\"git_commit_full\":\"$POST_SHA\",\"node_connected\":true,\"node_sync\":{\"mainnet\":{\"connected\":true,\"stalled\":false,\"behind_daa\":1}}}" "$POST_SHA"

echo
echo "== is_quarantined =="
Q=$(mktemp) || exit 2
trap 'rm -f "$Q"' EXIT
A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
printf '%s 2026-08-08T00:00:00Z install failed (exit 1)\n' "$A" > "$Q"

q_check() { # q_check <want yes|no> <label> <sha> <file>
  if is_quarantined "$3" "$4"; then got=yes; else got=no; fi
  if [ "$got" = "$1" ]; then PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$2" "$got"
  else FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s, got %s\n' "$2" "$1" "$got"; fi
}

q_check yes "a sha that is listed is quarantined"            "$A" "$Q"
q_check no  "a sha that is not listed is not quarantined"    "$B" "$Q"
# The bug this pins: without the trailing space in the pattern, an 8-char short sha would match the
# full 40-char line and pin the deployer on a commit that never failed.
q_check no  "a short PREFIX of a listed sha does not match"  "aaaaaaaa" "$Q"
q_check no  "empty sha never matches"                        ""   "$Q"
q_check no  "missing quarantine file means not quarantined"  "$A" "/nonexistent/quarantine"

echo
echo "== gate_pass_ok: the proof-of-grading check must be exact =="
# The listing shape `git ls-remote origin 'refs/tags/gate-pass/*'` produces: "<oid>\t<ref>",
# annotated tags adding a peeled "...^{}" line. The dangerous failure is the same one
# is_quarantined pins: a prefix match reading "some other commit was graded" as "this one was".
SHA=1234567890abcdef1234567890abcdef12345678   # sha12 = 1234567890ab
TAG_OID=deadbeefdeadbeefdeadbeefdeadbeefdeadbeef
WRONG_OID=feedfacefeedfacefeedfacefeedfacefeedface
T=$(printf '\t')
g_check() { # g_check <want yes|no> <label> <listing> <sha>
  if gate_pass_ok "$3" "$4"; then got=yes; else got=no; fi
  if [ "$got" = "$1" ]; then PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$2" "$got"
  else FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s, got %s\n' "$2" "$1" "$got"; fi
}

g_check no  "a lightweight tag is never a gate proof" \
  "${SHA}${T}refs/tags/gate-pass/1234567890ab" "$SHA"
g_check yes "present among other tags, with peeled lines" \
  "${WRONG_OID}${T}refs/tags/gate-pass/aaaaaaaaaaaa
${WRONG_OID}${T}refs/tags/gate-pass/aaaaaaaaaaaa^{}
${TAG_OID}${T}refs/tags/gate-pass/1234567890ab
${SHA}${T}refs/tags/gate-pass/1234567890ab^{}" "$SHA"
g_check no  "a correctly named lightweight tag pointing elsewhere is refused" \
  "${WRONG_OID}${T}refs/tags/gate-pass/1234567890ab" "$SHA"
g_check no  "a correctly named annotated tag peeled elsewhere is refused" \
  "${TAG_OID}${T}refs/tags/gate-pass/1234567890ab
${WRONG_OID}${T}refs/tags/gate-pass/1234567890ab^{}" "$SHA"
g_check no  "an empty listing proves nothing was graded" "" "$SHA"
g_check no  "a tag for a DIFFERENT commit is not this proof" \
  "${SHA}${T}refs/tags/gate-pass/aaaaaaaaaaaa" "$SHA"
g_check no  "a LONGER tag sharing this sha12 prefix must not match" \
  "${SHA}${T}refs/tags/gate-pass/1234567890abcdef" "$SHA"
g_check no  "a SHORTER prefix tag must not match" \
  "${SHA}${T}refs/tags/gate-pass/12345678" "$SHA"
g_check no  "a peeled line alone is not the tag" \
  "${SHA}${T}refs/tags/gate-pass/1234567890ab^{}" "$SHA"
g_check no  "an empty sha never matches" \
  "${SHA}${T}refs/tags/gate-pass/1234567890ab" ""
g_check no  "a sha shorter than 12 chars is refused, not prefix-matched" \
  "${SHA}${T}refs/tags/gate-pass/1234567890ab" "1234567890"

# THE CASE EVERY ONE ABOVE WAS TOO SMALL TO CONTAIN. On 2026-09-11 the box refused a commit
# whose tag was demonstrably in the listing: 362 lines, 27330 bytes, the wanted tag sorting
# early. The old implementation piped the listing into `grep -q`, which exits on its first
# match; printf was still writing the remainder, took SIGPIPE, and under `set -uo pipefail`
# that made the pipeline return 141. "Tag present" read as "tag absent", and refuse() exits
# 0, so nothing anywhere went red.
#
# Every case above uses a handful of short lines, which is precisely why none of them could
# ever see it: the gate's input could not contain the failure (the check rule). This one
# builds a listing past the pipe buffer so the match is early and a large remainder is still
# unwritten. It fails 20/20 against the piped implementation and passes against the
# here-string, and it only gets more representative over time, because every landed commit
# adds another gate-pass tag to the real listing.
BIG_LISTING=$(
  printf '%s\trefs/tags/gate-pass/1234567890ab\n' "$TAG_OID"
  printf '%s\trefs/tags/gate-pass/1234567890ab^{}\n' "$SHA"
  i=0
  while [ "$i" -lt 2000 ]; do
    printf '%s\trefs/tags/gate-pass/f%011d\n' "$WRONG_OID" "$i"
    i=$((i + 1))
  done
)
g_check yes "present EARLY in a listing larger than the pipe buffer" "$BIG_LISTING" "$SHA"
#...and the same listing must still say no when the tag genuinely is not in it, so the case
# above cannot pass by the function simply having stopped reading its input.
g_check no  "absent from a listing larger than the pipe buffer" \
  "$(printf '%s\trefs/tags/gate-pass/f%011d\n' "$WRONG_OID" 1; printf '%s' "$BIG_LISTING" | tail -n +2)" \
  "9999999999990000000000000000000000000000"

echo
echo "== deploy_scope: a gap in backend, site, wallet, or protocol is work to do =="
# The 2026-08-10 first live run is the incident this pins: the backend deployed, the frontend
# rolled back, and a backend-only freshness check then said "up to date" forever.
s_check() { # s_check <want> <label> <backend> <site> <site-proto> <wallet> <wallet-proto> <target>
  got=$(deploy_scope "$3" "$4" "$5" "$6" "$7" "$8")
  if [ "$got" = "$1" ]; then PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$2" "$got"
  else FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s, got %s\n' "$2" "$1" "$got"; fi
}
s_check none     "all three identities and protocol current"     aaaa1111 aaaa1111 1 aaaa1111 1 aaaa1111
s_check frontend "backend current, site behind"                  aaaa1111 bbbb2222 1 aaaa1111 1 aaaa1111
s_check frontend "backend current, wallet behind"                aaaa1111 aaaa1111 1 bbbb2222 1 aaaa1111
s_check frontend "backend current, wallet unreadable"            aaaa1111 aaaa1111 1 ""       "" aaaa1111
s_check frontend "backend current, browser protocol skew"        aaaa1111 aaaa1111 1 aaaa1111 2 aaaa1111
s_check frontend "backend current, site protocol unreadable"     aaaa1111 aaaa1111 "" aaaa1111 1 aaaa1111
s_check full     "backend behind"                                bbbb2222 aaaa1111 1 aaaa1111 1 aaaa1111
s_check full     "all behind"                                    bbbb2222 bbbb2222 1 bbbb2222 1 aaaa1111
s_check full     "backend unreadable"                            ""       aaaa1111 1 aaaa1111 1 aaaa1111
s_check full     "empty target fails towards doing the work"     aaaa1111 aaaa1111 1 aaaa1111 1 ""

# Installed-peer compatibility: an older selfcheck still calls the original three-argument API.
# This exact shape failed production under `set -u` when the six-argument implementation landed.
s_check_legacy() { # s_check_legacy <want> <label> <backend> <site> <target>
  local got rc
  if got=$(deploy_scope "$3" "$4" "$5" 2>/dev/null); then rc=0; else rc=$?; fi
  if [ "$rc" -eq 0 ] && [ "$got" = "$1" ]; then
    PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$2" "$got"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s/rc0, got %s/rc%s\n' "$2" "$1" "$got" "$rc"
  fi
}
s_check_legacy none     "legacy selfcheck: backend and site current" aaaa1111 aaaa1111 aaaa1111
s_check_legacy frontend "legacy selfcheck: site behind"               aaaa1111 bbbb2222 aaaa1111
s_check_legacy full     "legacy selfcheck: backend behind"            bbbb2222 aaaa1111 aaaa1111

if bad_arity=$(deploy_scope a b c d 2>/dev/null); then bad_arity_rc=0; else bad_arity_rc=$?; fi
if [ "$bad_arity_rc" -eq 2 ] && [ "$bad_arity" = invalid ]; then
  PASS=$((PASS+1)); echo "ok    unsupported deploy_scope arity fails closed"
else
  FAIL=$((FAIL+1)); echo "FAIL  unsupported deploy_scope arity returned '$bad_arity' rc=$bad_arity_rc"
fi

echo
echo "== exit-guard browser identity: never roll back only the backend after browser commit =="
IDENTITY_ROOT=$(mktemp -d)
trap 'rm -rf "$Q" "$KS" "$KS.expired" "$IDENTITY_ROOT"' EXIT
mkdir -p "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"
printf '{"commit":"aaaa1111","protocol_version":3}\n' > "$IDENTITY_ROOT/site/build-info.json"
printf '{"commit":"aaaa1111","protocol_version":3}\n' > "$IDENTITY_ROOT/wallet/build-info.json"
echo "== a one-repository timer cannot certify a paired release =="
pair_check() {
  local expected="$1" label="$2" got=0
  shift 2
  legacy_browser_pair "$@" || got=$?
  if [ "$got" -eq "$expected" ]; then
    PASS=$((PASS+1)); echo "ok    $label"
  else
    FAIL=$((FAIL+1)); echo "FAIL  $label (status $got)"
  fi
}
pair_check 0 "historical one-source release" "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"
mkdir -p "$IDENTITY_ROOT/source/deploy"
touch "$IDENTITY_ROOT/source/deploy/release_set.py"
pair_check 1 "paired checkout requires the reviewed release set" "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet" "$IDENTITY_ROOT/source"
for side in wallet site; do
  for body in '{"commit":"aaaa1111","protocol_version":3,"wallet_commit":"bbbb2222"}' \
              '{"commit":"aaaa1111","protocol_version":3,"wallet_commit":null}' \
              '{"commit":"aaaa1111","protocol_version":3,"protocol_version":4}' \
              '{"commit":"aaaa1111","protocol_version":3,"dirty":true}' \
              '{"commit":"aaaa1111","protocol_version":3,"release":false}' \
              '{"commit":"aaaa1111","protocol_version":3'; do
    printf '%s\n' "$body" > "$IDENTITY_ROOT/$side/build-info.json"
    pair_check 1 "$side paired or inconsistent stamp refused" "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"
    if browser_release_matches "" "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"; then
  FAIL=$((FAIL+1)); echo "FAIL  empty expected commit verified"
else
  PASS=$((PASS+1)); echo "ok    missing commit never certifies a browser release"
fi
if browser_release_matches aaaa1111 "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"; then
      FAIL=$((FAIL+1)); echo "FAIL  $side paired or inconsistent stamp suppressed coordinated rollback"
    else
      PASS=$((PASS+1)); echo "ok    $side invalid stamp cannot certify the release"
    fi
  done
  printf '{"commit":"aaaa1111","protocol_version":3}\n' > "$IDENTITY_ROOT/$side/build-info.json"
done

if browser_release_matches aaaa1111 "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"; then
  PASS=$((PASS+1)); echo "ok    coherent committed browser release suppresses backend-only rollback"
else
  FAIL=$((FAIL+1)); echo "FAIL  coherent committed browser release was not recognized"
fi
printf '{"commit":"bbbb2222","protocol_version":3}\n' > "$IDENTITY_ROOT/wallet/build-info.json"
if browser_release_matches aaaa1111 "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"; then
  FAIL=$((FAIL+1)); echo "FAIL  skewed browser release looked committed"
else
  PASS=$((PASS+1)); echo "ok    skewed browser release still requires coordinated rollback"
fi
printf '{"commit":"aaaa1111","protocol_version":4}\n' > "$IDENTITY_ROOT/wallet/build-info.json"
if browser_release_matches aaaa1111 "$IDENTITY_ROOT/site" "$IDENTITY_ROOT/wallet"; then
  FAIL=$((FAIL+1)); echo "FAIL  protocol-skewed browser release looked committed"
else
  PASS=$((PASS+1)); echo "ok    protocol skew never suppresses coordinated rollback"
fi

echo
echo "== the script must be syntactically valid and refuse to run as a non-root user =="
if bash -n ./covex-autodeploy.sh; then PASS=$((PASS+1)); echo "ok    covex-autodeploy.sh parses"
else FAIL=$((FAIL+1)); echo "FAIL  covex-autodeploy.sh does not parse"; fi
if bash -n ./covex-autodeploy-control.sh; then PASS=$((PASS+1)); echo "ok    covex-autodeploy-control.sh parses"
else FAIL=$((FAIL+1)); echo "FAIL  covex-autodeploy-control.sh does not parse"; fi

# Invoked as `bash./covex-autodeploy.sh`, never `./covex-autodeploy.sh`. Everything in
# deploy/server/ is committed 0644 (the installer sets the real mode with `install -m 0700` on the
# box), so a direct execution exits 126 Permission denied in a fresh checkout. That is what happened
# on the first CI run of this selftest, while it passed locally only because the working copy had
# been chmod +x by hand: a works-on-my-machine that CI caught.
# The pause is checked before the root check precisely so this is testable unprivileged.
KS=$(mktemp); trap 'rm -f "$Q" "$KS" "$KS.expired"; rm -rf "$IDENTITY_ROOT"' EXIT
KS_NOW=$(date -u +%s)
KS_FUTURE=$(date -u -d "@$((KS_NOW + 3600))" +%FT%TZ)
printf 'version=1\noperator=selftest\nreason=prove refusal\nexpires_at=%s\n' "$KS_FUTURE" > "$KS"
out=$(COVEX_AUTODEPLOY_KILL="$KS" bash ./covex-autodeploy.sh 2>&1); rc=$?
if [ "$rc" -eq 0 ] && printf '%s' "$out" | grep -q 'structured pause active'; then
  PASS=$((PASS+1)); echo "ok    structured pause stops the run before anything else"
else
  FAIL=$((FAIL+1)); echo "FAIL  structured pause did not stop the run (exit $rc): $out"
fi

: > "$KS"
out=$(COVEX_AUTODEPLOY_KILL="$KS" bash ./covex-autodeploy.sh 2>&1); rc=$?
if [ "$rc" -eq 2 ] && printf '%s' "$out" | grep -q 'invalid pause control'; then
  PASS=$((PASS+1)); echo "ok    a legacy empty switch fails closed and exits non-zero"
else
  FAIL=$((FAIL+1)); echo "FAIL  a malformed pause did not fail closed (exit $rc): $out"
fi

if [ "$(id -u)" -ne 0 ]; then
  out=$(COVEX_AUTODEPLOY_KILL=/nonexistent/switch COVEX_AUTODEPLOY_STATE="$(mktemp -d)" bash ./covex-autodeploy.sh 2>&1); rc=$?
  if [ "$rc" -eq 2 ] && printf '%s' "$out" | grep -q 'must run as root'; then
    PASS=$((PASS+1)); echo "ok    refuses to run as a non-root user"
  else
    FAIL=$((FAIL+1)); echo "FAIL  did not refuse for a non-root user (exit $rc): $out"
  fi
fi

checkcred() { # checkcred <want OK|DIE|REFUSE> <label> <http-status>
  local want="$1" label="$2" code="$3" got verdict
  got=$(credential_verdict "$code")
  case "$got" in OK) verdict=OK ;; DIE*) verdict=DIE ;; *) verdict=REFUSE ;; esac
  if [ "$verdict" = "$want" ]; then
    PASS=$((PASS+1)); printf 'ok    %-52s -> %s\n' "$label" "${got%% *}"
  else
    FAIL=$((FAIL+1)); printf 'FAIL  %-52s -> wanted %s, got %s\n' "$label" "$want" "$got"
  fi
}

echo
echo "== credential_verdict: an auth failure must be FATAL, never a quiet skip =="
# The 2026-09-02 outage in one line: the token was regenerated elsewhere, GitHub answered 401 to
# every poll, curl exited 0 because it HAD a response, the empty sha took the ordinary refusal
# path, and refuse() exits 0. 550 refusals and a 16-commit production stall, nothing red anywhere,
# and the alert channel that should have said so runs on the same dead token. These four cases are
# the ones that must exit non-zero so systemd's OnFailure can raise them.
checkcred DIE    "401 Bad credentials (the September 2026 outage)"   401
checkcred DIE    "403 forbidden: no access, or rate-limited to death" 403
checkcred DIE    "404 on a PRIVATE repo means the token cannot see it" 404
checkcred OK     "200: the only status that may proceed"              200

echo
echo "== credential_verdict: a transient problem stays a quiet refusal =="
# These must NOT be fatal. Waking the owner because GitHub had a bad minute is how an alarm gets
# muted, and a muted alarm is how the outage above lasted three days.
checkcred REFUSE "no status at all (network, DNS or TLS)"             000
checkcred REFUSE "empty status string"                                ''
checkcred REFUSE "500 from GitHub"                                    500
checkcred REFUSE "502 from GitHub"                                    502
checkcred REFUSE "503 from GitHub"                                    503
checkcred REFUSE "429 rate limited"                                   429
checkcred REFUSE "301, an unexpected redirect"                        301
echo
echo "== the whole deployer, not just the verdict function, must DIE on a dead credential =="
# credential_verdict saying DIE is worth nothing if the plumbing around it swallows the verdict:
# the September 2026 stall happened in a script whose functions were all individually fine. So run
# the REAL script end to end with a fake curl on PATH that answers 401 to everything, and demand a
# non-zero exit, a FATAL line naming the status, and a FAIL verdict in last-run.txt (the file the
# selfcheck reads). Root and the lock are faked too: `id` says 0, and `flock` is a no-op because on
# a workstation without flock the real `flock -n 9 || exit 0` line would itself be a silent yes.
E2E_BIN=$(mktemp -d); E2E_STATE=$(mktemp -d); E2E_CRED=$(mktemp -d)
printf '#!/usr/bin/env bash\necho 0\n' > "$E2E_BIN/id"
printf '#!/usr/bin/env bash\nexit 0\n' > "$E2E_BIN/flock"
cat > "$E2E_BIN/curl" <<'FAKECURL'
#!/usr/bin/env bash
# Fake GitHub: 401 Bad credentials to every request. Honour -o so the caller's body file exists,
# and exit 0 exactly as real curl -sS does on a 401, which is the whole trap.
out=""
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; *) shift ;; esac
done
[ -n "$out" ] && printf '{"message":"Bad credentials"}' > "$out"
printf '401'
exit 0
FAKECURL
chmod +x "$E2E_BIN/id" "$E2E_BIN/flock" "$E2E_BIN/curl"
printf 'not-a-real-token\n' > "$E2E_CRED/covex_alert_token"
out=$(PATH="$E2E_BIN:$PATH" COVEX_AUTODEPLOY_KILL=/nonexistent/switch COVEX_AUTODEPLOY_STATE="$E2E_STATE" \
      CREDENTIALS_DIRECTORY="$E2E_CRED" bash ./covex-autodeploy.sh 2>&1); rc=$?
verdict=$(cat "$E2E_STATE/last-run.txt" 2>/dev/null || true)
if [ "$rc" -ne 0 ] && printf '%s' "$out" | grep -q 'FATAL: .*HTTP 401' && [ "${verdict%% *}" = "FAIL" ]; then
  PASS=$((PASS+1)); echo "ok    a 401 from GitHub makes the deployer exit $rc with a FATAL line and a FAIL verdict"
else
  FAIL=$((FAIL+1)); echo "FAIL  a 401 did not kill the deployer loudly (exit $rc, verdict '${verdict:-none}'): $out"
fi
rm -rf "$E2E_BIN" "$E2E_STATE" "$E2E_CRED"

echo
echo "== recent_attempts: the rate limit must count ATTEMPTS, not log lines =="
# A SUCCESSFUL deploy writes two lines, `attempt` then `deployed`. The check used to count every
# line in the window, so a limit of 4 permitted 2 real deploys and then refused the third healthy
# merge with "something is looping". These cases pin the difference.
RL_LOG="$(mktemp)"
RL_NOW=$(date -u +%s)
checkrate() { # checkrate <want> <label>
  local got
  got=$(recent_attempts "$RL_LOG" "$(( RL_NOW - 3600 ))")
  if [ "$got" = "$1" ]; then
    PASS=$((PASS+1)); printf "ok    %-62s -> %s
" "$2" "$got"
  else
    FAIL=$((FAIL+1)); printf "FAIL  %-62s -> wanted %s, got %s
" "$2" "$1" "$got"
  fi
}

# THE REGRESSION: two ordinary successful deploys are TWO attempts, never four.
{
  echo "$(( RL_NOW - 600 )) aaaaaaaaaaaa attempt"
  echo "$(( RL_NOW - 599 )) aaaaaaaaaaaa deployed"
  echo "$(( RL_NOW - 300 )) bbbbbbbbbbbb attempt"
  echo "$(( RL_NOW - 299 )) bbbbbbbbbbbb deployed"
} > "$RL_LOG"
checkrate 2 "two successful deploys are 2 attempts, NOT 4 log lines"

# A real crash loop must still be caught: four attempts, nothing ever deployed.
{
  for i in 1 2 3 4; do echo "$(( RL_NOW - 100 * i )) cccccccccccc attempt"; done
} > "$RL_LOG"
checkrate 4 "a crash loop still counts every one of its attempts"

# Anything older than the window is not this hour's problem.
{
  echo "$(( RL_NOW - 7200 )) dddddddddddd attempt"
  echo "$(( RL_NOW - 7199 )) dddddddddddd deployed"
  echo "$(( RL_NOW - 60 ))   eeeeeeeeeeee attempt"
} > "$RL_LOG"
checkrate 1 "attempts older than the hour are ignored"

# A log of nothing but successes from a previous hour leaves this hour clear.
: > "$RL_LOG"
checkrate 0 "an empty log is zero attempts"

rm -f "$RL_LOG"
RL_MISSING="$(mktemp -u)"
if [ "$(recent_attempts "$RL_MISSING" 0)" = "0" ]; then
  PASS=$((PASS+1)); printf "ok    %-62s -> 0
" "a missing log is zero, not an error"
else
  FAIL=$((FAIL+1)); printf "FAIL  %-62s
" "a missing log must read as zero"
fi
echo
echo "---"
echo "passed=$PASS failed=$FAIL"
[ "$FAIL" -eq 0 ] || { echo "SELFTEST FAILED"; exit 1; }
echo "covex-autodeploy selftest PASS"
