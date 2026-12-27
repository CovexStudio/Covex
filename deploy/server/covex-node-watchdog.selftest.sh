#!/bin/bash
# VERIFY THE VERIFIER.
#
# covex-node-watchdog.sh will print OK almost every run for the rest of its life. That is exactly
# the kind of check that quietly stops working, and nobody finds out until the day it was supposed
# to earn its keep. So before it is trusted, it is shown a fixture for every state it claims to
# distinguish and must produce the right verdict for each - including, and especially:
#
#   * THE LIVE FALSE ALARM. Case 10 below is the real /status body and the real kaspad journal
#     captured from the production box on 2026-08-08, byte for byte, while it was mid-IBD after an
# unclean stop: tip frozen for 9525 seconds, stalled=true, and completely healthy. If this
#     check ever calls that an outage the operator learns to dismiss the alarm, and the next real
#     one is dismissed with it. That case is the whole reason this file exists.
#
#   * NON-VACUITY. Several cases point the check at a state where it can observe nothing - a
#     health endpoint that answers 200 with something that is not the JSON it reads, a schema that
#     dropped the fields it reasons from, a journal it cannot read. Every one of them must report
#     CANNOT VERIFY and exit non-zero. A guard that passes when blind manufactures confidence.
#
# Hermetic: no network, no systemd, no node, nothing outside one temp directory. The watchdog's
# gather phase is skipped via COVEX_WD_FIXTURE_DIR and every input is handed to it as a file.
#
#   bash deploy/server/covex-node-watchdog.selftest.sh
set -uo pipefail

# Always invoked as `bash "$WD"`, never bare: a checkout path with a space in it (the operator's
# workstation has one) turns an unquoted command word into two words and every case fails at 127
# for a reason that has nothing to do with the check.
WD="$(cd "$(dirname "$0")" && pwd)/covex-node-watchdog.sh"
[ -f "$WD" ] || { echo "cannot find covex-node-watchdog.sh next to this selftest"; exit 2; }
command -v python3 >/dev/null 2>&1 || { echo "python3 is required to run this selftest (it is present on the box)"; exit 2; }
ROOT=$(mktemp -d) || exit 2
trap 'rm -rf "$ROOT"' EXIT
fails=0
pass() { echo "  PASS  $1"; }
fail() { echo "  FAIL  $1"; fails=$((fails+1)); }

# A stand-in for covex-notify.sh. Records every call so the debounce and the ceiling can be
# graded, and can be told to fail so the "could not reach a human" path is exercised too.
cat > "$ROOT/notify-stub.sh" <<'STUB'
#!/bin/bash
subject=""
while [ $# -gt 0 ]; do
  case "$1" in --subject) subject="$2"; shift 2 ;; *) shift ;; esac
done
printf '%s\n' "$subject" >> "$NOTIFY_LOG"
exit "${NOTIFY_RC:-0}"
STUB
chmod +x "$ROOT/notify-stub.sh"

# ---- fixture builders ----------------------------------------------------------------------------
mkfix() { # mkfix <name>; creates a HEALTHY fixture that individual cases then spoil
  local d="$ROOT/fix/$1"; mkdir -p "$d"
  printf 'covex-backend.service\tactive\trunning\ncovex-kaspad.service\tactive\trunning\npostgresql@18-main.service\tactive\trunning\n' > "$d/units.txt"
  printf '200\n' > "$d/status.code"
  cat > "$d/status.json" <<'JSON'
{"status":"ok","network":"mainnet","submit_ready":true,"node_connected":true,"active_covenants":26387,
 "node_sync":{"mainnet":{"connected":true,"submit_ready":true,"chain_ready":true,"submit_policy":"covex.chain-observation.v1","stalled":false,"stall_reason":"","behind_daa":0,
 "tip_unchanged_secs":3,"scanned_unchanged_secs":3,"tip_daa":506554280,"scanned_daa":506554280,"last_error":"","last_ok_age_secs":2}}}
JSON
  printf 'Processed 12 blocks and 0 headers in the last 10.00s\n' > "$d/journal_work.txt"
  cp "$d/journal_work.txt" "$d/journal_marker.txt"
  printf 'Processed 12 blocks and 0 headers in the last 10.00s\n' > "$d/journal_any.txt"
  echo "$d"
}

# run <fixture-dir> <state-dir> [extra env assignments...] -> prints "VERDICT|exitcode"
run() {
  local fix="$1" state="$2"; shift 2
  local out rc
  out=$(env COVEX_WD_FIXTURE_DIR="$fix" COVEX_WD_STATE="$state" \
            COVEX_WD_NOTIFY="$ROOT/notify-stub.sh" NOTIFY_LOG="${NOTIFY_LOG:-$ROOT/notify.log}" \
            "$@" bash "$WD" --explain 2>&1)
  rc=$?
  printf '%s\n' "$out" > "$ROOT/last-output.txt"
  printf '%s|%s' "$(printf '%s\n' "$out" | grep -oE '^(OK|CATCHING_UP|UNIT_DOWN|NO_ANSWER|UNHEALTHY|CANNOT_VERIFY):' | head -1 | tr -d ':')" "$rc"
}

expect() { # expect <label> <fixture> <state> <wanted-verdict> <wanted-exit> [env...]
  local label="$1" fix="$2" state="$3" wantv="$4" wantrc="$5"; shift 5
  local got; got=$(run "$fix" "$state" "$@")
  if [ "$got" = "${wantv}|${wantrc}" ]; then pass "$label"
  else fail "$label (wanted ${wantv}|${wantrc}, got ${got:-nothing})"; sed 's/^/        /' "$ROOT/last-output.txt" | head -12; fi
}

echo "== covex-node-watchdog selftest =="
NOTIFY_LOG="$ROOT/notify.log"; : > "$NOTIFY_LOG"

# ---- 1. healthy ------------------------------------------------------------------------------------
d=$(mkfix healthy); expect "1  a healthy money path is OK" "$d" "$ROOT/s1" OK 0

# ---- 2. a unit is not running -----------------------------------------------------------------------
d=$(mkfix unitdown)
printf 'covex-backend.service\tactive\trunning\ncovex-kaspad.service\tfailed\tfailed\n' > "$d/units.txt"
expect "2  a failed unit is UNIT_DOWN" "$d" "$ROOT/s2" UNIT_DOWN 1

# ---- 3. running but the endpoint does not answer at all -----------------------------------------------
d=$(mkfix noanswer); printf 'CURL_RC=7 Failed to connect to 127.0.0.1 port 3006\n' > "$d/status.code"
expect "3  units up but connection refused is NO_ANSWER" "$d" "$ROOT/s3" NO_ANSWER 1

# ---- 4. answers, but not with 200 -----------------------------------------------------------------------
d=$(mkfix http502); printf '502\n' > "$d/status.code"
expect "4  a 502 from the health endpoint is NO_ANSWER" "$d" "$ROOT/s4" NO_ANSWER 1

# ---- 5. NON-VACUITY: 200, but the body is not the JSON this check reads ------------------------------------
d=$(mkfix notjson); printf 'OK\n' > "$d/status.json"
expect "5  a 200 that is not the expected JSON is CANNOT_VERIFY, never OK" "$d" "$ROOT/s5" CANNOT_VERIFY 2

# ---- 6. NON-VACUITY: valid JSON, but the fields it reasons from are gone ------------------------------------
d=$(mkfix schemadrift); printf '{"status":"ok","node_connected":true}\n' > "$d/status.json"
expect "6  a schema that dropped node_sync.mainnet is CANNOT_VERIFY, never OK" "$d" "$ROOT/s6" CANNOT_VERIFY 2

# ---- 7/8/9. it answers and names what is wrong ---------------------------------------------------------------
d=$(mkfix badstatus); sed -i 's/"status":"ok"/"status":"degraded"/' "$d/status.json"
expect "7  status != ok is UNHEALTHY" "$d" "$ROOT/s7" UNHEALTHY 1
d=$(mkfix nonode); sed -i 's/"node_connected":true/"node_connected":false/' "$d/status.json"
expect "8  node_connected false is UNHEALTHY" "$d" "$ROOT/s8" UNHEALTHY 1
d=$(mkfix behind); sed -i 's/"behind_daa":0/"behind_daa":900000/' "$d/status.json"
expect "9  an indexer far behind the node is UNHEALTHY" "$d" "$ROOT/s9" UNHEALTHY 1

# =================================================================================================
# 10. THE LIVE FALSE ALARM. Captured verbatim from the production box, 2026-08-08T05:57Z.
# =================================================================================================
d=$(mkfix live_ibd)
cat > "$d/status.json" <<'JSON'
{"active_covenants":26387,"bind_addr":"127.0.0.1:3006","crawl_full_rescan":false,"git_commit":"f399c144","indexed_covenants":26516,"mainnet_covenants_enabled":true,"mainnet_ready":true,"mainnet_wrpc_configured":true,"message":"Indexer active","network":"mainnet","networks_configured":{"mainnet":true,"testnet_10":false,"testnet_12":true},"node_connected":true,"node_sync":{"mainnet":{"behind_daa":0,"connected":true,"last_error":"","last_ok_age_secs":43,"scanned_daa":506554280,"scanned_unchanged_secs":9525,"stall_reason":"node_tip_frozen","stalled":true,"tip_daa":506554280,"tip_unchanged_secs":9525}},"oracle_key_mode":"removed","paid_covenants":0,"rate_limited_total":0,"status":"ok","total_covenants":26516,"verified_covenants":0}
JSON
cat > "$d/journal_work.txt" <<'LOG'
2026-08-08 05:56:36.656+00:00 [INFO ] Processed 0 blocks and 411 headers in the last 10.00s (0 transactions; 0 UTXO-validated blocks; 7.00 parents; 7.12 mergeset; 0.00 TPB; mass: 0.0s/0.0c/0.0t; 0.0 lanes/mergeset)
2026-08-08 05:56:46.657+00:00 [INFO ] Processed 0 blocks and 491 headers in the last 10.00s (0 transactions; 0 UTXO-validated blocks; 6.35 parents; 6.39 mergeset; 0.00 TPB; mass: 0.0s/0.0c/0.0t; 0.0 lanes/mergeset)
2026-08-08 05:56:56.658+00:00 [INFO ] Processed 0 blocks and 487 headers in the last 10.00s (0 transactions; 0 UTXO-validated blocks; 6.19 parents; 6.28 mergeset; 0.00 TPB; mass: 0.0s/0.0c/0.0t; 0.0 lanes/mergeset)
2026-08-08 05:57:06.659+00:00 [INFO ] Processed 0 blocks and 496 headers in the last 10.00s (0 transactions; 0 UTXO-validated blocks; 6.73 parents; 6.86 mergeset; 0.00 TPB; mass: 0.0s/0.0c/0.0t; 0.0 lanes/mergeset)
LOG
cat > "$d/journal_marker.txt" <<'LOG'
2026-08-08 05:53:36.657+00:00 [INFO ] IBD: Processed 490360 block headers (60%) last block timestamp: 2026-08-07 18:13:11.000:+0000
2026-08-08 05:56:16.578+00:00 [INFO ] IBD: Processed 498541 block headers (61%) last block timestamp: 2026-08-07 18:26:41.000:+0000
2026-08-08 05:57:06.659+00:00 [INFO ] Processed 0 blocks and 496 headers in the last 10.00s (0 transactions; 0 UTXO-validated blocks)
LOG
cp "$d/journal_work.txt" "$d/journal_any.txt"
expect "10 THE LIVE CASE: tip frozen 9525s during IBD is CATCHING_UP, NOT an outage" "$d" "$ROOT/s10" CATCHING_UP 0
grep -q "initial block download" "$ROOT/last-output.txt" \
  && pass "10a it says WHY it is not an outage" \
  || fail "10a the CATCHING_UP verdict does not explain itself"

# ---- 11. NON-VACUITY: the tip is frozen and the journal cannot be read -----------------------------------
# This is what a non-root run looks like: journalctl prints NOTHING and exits 0. Silence must never
# be read as either health or as a stall.
d=$(mkfix ibd_blind); cp "$ROOT/fix/live_ibd/status.json" "$d/status.json"
: > "$d/journal_any.txt"; : > "$d/journal_work.txt"; : > "$d/journal_marker.txt"
expect "11 tip frozen + unreadable journal is CANNOT_VERIFY, not a guess" "$d" "$ROOT/s11" CANNOT_VERIFY 2

# ---- 12. a genuinely wedged node: tip frozen and kaspad has stopped logging -----------------------------
d=$(mkfix wedged_silent); cp "$ROOT/fix/live_ibd/status.json" "$d/status.json"
printf 'kaspad 2026-08-08 01:00:00 [INFO ] Processed 0 blocks and 200 headers in the last 10.00s\n' > "$d/journal_any.txt"
: > "$d/journal_work.txt"; : > "$d/journal_marker.txt"
expect "12 tip frozen + kaspad silent for the whole work window is UNHEALTHY" "$d" "$ROOT/s12" UNHEALTHY 1

# ---- 13. a genuinely wedged node: logging, but doing no chain work ---------------------------------------
d=$(mkfix wedged_idle); cp "$ROOT/fix/live_ibd/status.json" "$d/status.json"
cat > "$d/journal_work.txt" <<'LOG'
2026-08-08 05:56:46.657+00:00 [INFO ] Processed 0 blocks and 0 headers in the last 10.00s (0 transactions)
2026-08-08 05:56:56.658+00:00 [INFO ] Processed 0 blocks and 0 headers in the last 10.00s (0 transactions)
LOG
cp "$d/journal_work.txt" "$d/journal_marker.txt"; cp "$d/journal_work.txt" "$d/journal_any.txt"
expect "13 tip frozen + zero blocks and zero headers is UNHEALTHY (a real stall)" "$d" "$ROOT/s13" UNHEALTHY 1

# ---- 14. an IBD that is running but not PROGRESSING ---------------------------------------------------------
# The subtlest failure this check has to catch: kaspad logs, processes headers, prints IBD lines,
# and its progress counter never moves. Without the ceiling it would read as CATCHING_UP forever.
mkdir -p "$ROOT/s14"
python3 - "$ROOT/s14/state.json" <<'PY'
import json, sys, time
json.dump({"verdict":"CATCHING_UP","progress_value":"ibd:498541",
           "progress_changed_at":int(time.time())-7*3600,
           "consecutive_bad":0,"notified_count":0,"last_notify":0}, open(sys.argv[1],"w"))
PY
expect "14 an IBD stuck at the same header count for 7h is UNHEALTHY" "$ROOT/fix/live_ibd" "$ROOT/s14" UNHEALTHY 1

# ---- 15. the debounce ----------------------------------------------------------------------------------------
: > "$NOTIFY_LOG"
d="$ROOT/fix/wedged_idle"
run "$d" "$ROOT/s15" >/dev/null; run "$d" "$ROOT/s15" >/dev/null
n=$(wc -l < "$NOTIFY_LOG")
[ "$n" -eq 0 ] && pass "15 two consecutive bad probes do NOT page (debounce holds)" \
                || fail "15 the debounce leaked: $n notification(s) after 2 probes"
run "$d" "$ROOT/s15" >/dev/null
n=$(wc -l < "$NOTIFY_LOG")
[ "$n" -eq 1 ] && pass "15a the third consecutive bad probe DOES page, exactly once" \
                || fail "15a wanted exactly 1 notification after 3 probes, got $n"

# ---- 16. the re-notify ceiling ---------------------------------------------------------------------------------
run "$d" "$ROOT/s15" >/dev/null; run "$d" "$ROOT/s15" >/dev/null; run "$d" "$ROOT/s15" >/dev/null
n=$(wc -l < "$NOTIFY_LOG")
[ "$n" -eq 1 ] && pass "16 three more bad probes inside the cooldown stay quiet (no spam)" \
                || fail "16 the re-notify ceiling leaked: $n notifications"

# ---- 17. recovery is announced exactly once ---------------------------------------------------------------------
run "$ROOT/fix/healthy" "$ROOT/s15" >/dev/null
n=$(wc -l < "$NOTIFY_LOG")
grep -q RECOVERED "$NOTIFY_LOG" && [ "$n" -eq 2 ] \
  && pass "17 recovery is announced exactly once" \
  || fail "17 wanted one RECOVERED notification, log now has $n line(s)"
run "$ROOT/fix/healthy" "$ROOT/s15" >/dev/null
n=$(wc -l < "$NOTIFY_LOG")
[ "$n" -eq 2 ] && pass "17a a second healthy probe says nothing at all" \
               || fail "17a a healthy probe re-announced recovery ($n lines)"

# ---- 18. a NEW problem is not silenced by the OLD problem's 6h cooldown --------------------------------------------
# Case 16 proved the same condition stays quiet for six hours after it pages. A DIFFERENT condition
# must not inherit that silence: it serves its own debounce and then pages, minutes later, not
# hours. Without the verdict-change reset this second alert would be swallowed until the cooldown
# expired, which is how the interesting failure hides behind the boring one.
: > "$NOTIFY_LOG"
run "$d" "$ROOT/s18" >/dev/null; run "$d" "$ROOT/s18" >/dev/null; run "$d" "$ROOT/s18" >/dev/null
n=$(wc -l < "$NOTIFY_LOG")
[ "$n" -eq 1 ] || fail "18 setup: expected the first condition to page once, got $n"
run "$ROOT/fix/unitdown" "$ROOT/s18" >/dev/null
[ "$(wc -l < "$NOTIFY_LOG")" -eq 1 ] || fail "18 a new condition paged on its FIRST probe: it skipped its own debounce"
run "$ROOT/fix/unitdown" "$ROOT/s18" >/dev/null
run "$ROOT/fix/unitdown" "$ROOT/s18" >/dev/null
n=$(wc -l < "$NOTIFY_LOG")
if [ "$n" -eq 2 ] && [ "$(tail -1 "$NOTIFY_LOG")" != "$(head -1 "$NOTIFY_LOG")" ]; then
  pass "18 a DIFFERENT failure serves its own debounce and pages, instead of waiting out the old cooldown"
else
  fail "18 wanted 2 distinct notifications (old condition, then new), got $n: $(tr '\n' '/' < "$NOTIFY_LOG")"
fi

# ---- 19. a notifier that cannot deliver must NOT be recorded as delivered -------------------------------------------
: > "$NOTIFY_LOG"
NOTIFY_RC=3 run "$d" "$ROOT/s19" >/dev/null
NOTIFY_RC=3 run "$d" "$ROOT/s19" >/dev/null
got=$(NOTIFY_RC=3 run "$d" "$ROOT/s19")
[ "${got#*|}" = "4" ] && pass "19 a failed notification exits 4 (could not reach a human)" \
                      || fail "19 wanted exit 4 on notification failure, got ${got#*|}"
cnt=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("notified_count",0))' "$ROOT/s19/state.json")
[ "$cnt" = "0" ] && pass "19a the failed notification was NOT recorded as sent, so it retries" \
                 || fail "19a notified_count is $cnt after a failed send; the alert would be dropped"
n=$(wc -l < "$NOTIFY_LOG")
[ "$n" -eq 1 ] || fail "19b setup: expected exactly one attempted send so far, got $n"
got=$(run "$d" "$ROOT/s19")
n=$(wc -l < "$NOTIFY_LOG")
if [ "$n" -eq 2 ] && [ "${got#*|}" = "1" ]; then
  pass "19b the very next run retries the delivery, and it succeeds"
else
  fail "19b wanted a second delivery attempt and exit 1, got $n attempt(s) and exit ${got#*|}"
fi

# ---- 20. fixture mode can never be mistaken for a live verdict ----------------------------------------------------
grep -q "FIXTURE MODE" "$ROOT/last-output.txt" \
  && pass "20 every fixture-mode run says so in its own output" \
  || fail "20 fixture mode is not labelled, so a test verdict could be mistaken for a real one"

# 21. A responsive API alone cannot close a freeze. Do not copy errors, credentials or URLs.
d=$(mkfix noadvance)
sed -i '2s/"submit_ready":true/"submit_ready":false/' "$d/status.json"
expect "21 no submit until fresh advancing samples" "$d" "$ROOT/s21" UNHEALTHY 1
d=$(mkfix malformed)
sed -i 's/"connected":true/"connected":false/;s/"last_error":""/"last_error":"redaction-marker"/' "$d/status.json"
run "$d" "$ROOT/s21b" >/dev/null
if grep -q redaction-marker "$ROOT/last-output.txt" "$ROOT/s21b/state.json"; then
  fail "21a unfiltered RPC error in incident evidence"
else
  pass "21a private RPC errors withheld"
fi
echo 'redaction-marker not JSON' > "$d/status.json"
run "$d" "$ROOT/s21b" >/dev/null
if grep -q redaction-marker "$ROOT/last-output.txt" "$ROOT/s21b/state.json"; then
  fail "21b unfiltered error page in incident evidence"
else
  pass "21b invalid response body withheld"
fi

# 22. Simulate a failed primary and a separate, local, acknowledged backup.
cat > "$ROOT/backup-stub.sh" <<'STUB'
#!/bin/bash
while [ $# -gt 0 ]; do
  case "$1" in --subject) echo "$2" >> "$BACKUP_LOG"; shift 2 ;; *) shift ;; esac
done
STUB
chmod +x "$ROOT/backup-stub.sh"
export BACKUP_LOG="$ROOT/backup.log"
incident_state="$ROOT/s22"
d="$ROOT/fix/wedged_idle"
got=$(NOTIFY_RC=3 run "$d" "$incident_state" COVEX_WD_BACKUP_NOTIFY="$ROOT/backup-stub.sh" COVEX_WD_FAIL_THRESHOLD=1)
incident=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("incident",{}).get("id",""))' "$incident_state/state.json")
if [ "$got" = "UNHEALTHY|4" ] && [ -n "$incident" ] && grep -q "DELIVERY FAILED.*$incident" "$BACKUP_LOG"; then
  pass "22 named incident reaches backup after primary fails and primary stays red"
else
  fail "22 missing backup delivery, incident ID or primary failure signal"
fi
ack() { COVEX_WD_STATE="$incident_state" bash "$WD" --ack "$1" "$2" >/dev/null 2>&1; }
if ! ack wrong backup && ! ack "$incident" outsider && ack "$incident" backup && ! ack "$incident" primary; then
  pass "22a backup acknowledges the exact incident once"
else
  fail "22a acknowledgement failed or could be overwritten"
fi
run "$ROOT/fix/live_ibd" "$incident_state" COVEX_WD_BACKUP_NOTIFY="$ROOT/backup-stub.sh" >/dev/null
if grep -q "RECOVERED" "$BACKUP_LOG" 2>/dev/null; then fail "22b initial sync announced a false recovery"; fi
run "$ROOT/fix/healthy" "$incident_state" COVEX_WD_BACKUP_NOTIFY="$ROOT/backup-stub.sh" >/dev/null
if grep -q "RECOVERED.*$incident" "$BACKUP_LOG" && python3 - "$incident_state/state.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))["incident"]
assert d["role"] == "backup"
assert d["opened"] <= d["primary_failed"] <= d["backup_delivered"] <= d["acknowledged"] <= d["restored"]
print("  FIXTURE", json.dumps(d,sort_keys=True))
PY
then pass "22c backup receives recovery with acknowledgment and restoration times"
else fail "22c missing restoration timeline or backup notification"; fi

# 23. A different failure class restarts debounce, but must not lose the recipient
# or acknowledgment of a previously delivered incident.
incident_state="$ROOT/s23"
: > "$BACKUP_LOG"
for probe in 1 2 3; do
  NOTIFY_RC=3 run "$ROOT/fix/wedged_idle" "$incident_state" COVEX_WD_BACKUP_NOTIFY="$ROOT/backup-stub.sh" >/dev/null
done
read_incident() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["incident"]["id"])' "$1/state.json"; }
incident=$(read_incident "$incident_state")
ack "$incident" backup || fail "23 unable to acknowledge initial delivery"
run "$ROOT/fix/http502" "$incident_state" >/dev/null
expect "23 failed recovery notification remains pending" "$ROOT/fix/healthy" "$incident_state" OK 4
if grep -q '"restored"' "$incident_state/state.json"; then fail "23a marked recovery before backup delivery"; fi
run "$ROOT/fix/healthy" "$incident_state" COVEX_WD_BACKUP_NOTIFY="$ROOT/backup-stub.sh" >/dev/null
if grep -q "RECOVERED $incident" "$BACKUP_LOG" && grep -q '"restored"' "$incident_state/state.json"; then
  pass "23b the earlier backup receives recovery after the verdict changed"
else
  fail "23b changing the failure class lost an earlier recovery"
fi
run "$ROOT/fix/wedged_idle" "$incident_state" >/dev/null
if [ "$incident" != "$(read_incident "$incident_state")" ] && ! grep -q '"acknowledged"' "$incident_state/state.json"; then
  pass "23c the next incident has its own ID and starts unacknowledged"
else
  fail "23c the next incident inherited a stale ID or acknowledgment"
fi

# 24. A fault that clears before the paging threshold needs no recovery message.
: > "$NOTIFY_LOG"
run "$ROOT/fix/wedged_idle" "$ROOT/s24" >/dev/null
incident=$(read_incident "$ROOT/s24")
run "$ROOT/fix/healthy" "$ROOT/s24" >/dev/null
run "$ROOT/fix/wedged_idle" "$ROOT/s24" >/dev/null
if [ "$incident" != "$(read_incident "$ROOT/s24")" ] && [ ! -s "$NOTIFY_LOG" ]; then
  pass "24 transient recovery closes only the old incident without sending"
else
  fail "24 transient incident never closed or sent a false notification"
fi

# 25. A fresh-looking nested sample cannot override the latest write refusal.
d=$(mkfix contradictory)
sed -i '1s/"submit_ready":true/"submit_ready":false/' "$d/status.json"
expect "25 aggregate submission refusal wins" "$d" "$ROOT/s25" UNHEALTHY 1
d=$(mkfix behindscan)
sed -i 's/"behind_daa":0/"behind_daa":2001/;s/"scanned_daa":506554280/"scanned_daa":506552279/;s/"scanned_unchanged_secs":3/"scanned_unchanged_secs":301/' "$d/status.json"
expect "26 a stopped scanner cannot announce a recovery" "$d" "$ROOT/s26" UNHEALTHY 1
d=$(mkfix wrongchain)
sed -i 's/"chain_ready":true/"chain_ready":false/' "$d/status.json"
expect "27 a failed chain check overrides optimistic submission flags" "$d" "$ROOT/s27" UNHEALTHY 1
d=$(mkfix noaggregate)
sed -i '1s/"submit_ready":true,//' "$d/status.json"
expect "28 current non-stalled samples require the aggregate gate" "$d" "$ROOT/s28" CANNOT_VERIFY 2

echo
if [ "$fails" -eq 0 ]; then
  echo "covex-node-watchdog selftest: PASS - the check goes red on every failure it claims to"
  echo "detect, refuses to pass when it cannot see, and does NOT page on the live IBD case."
  exit 0
fi
echo "covex-node-watchdog selftest: FAILED $fails case(s). Do NOT trust the watchdog until this is green."
exit 1
