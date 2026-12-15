#!/bin/bash
# Falsify every egress check in covex-selfcheck.sh, on the box it actually runs on.
#
# WHY THIS FILE EXISTS
# An untested guard is worse than no guard: it manufactures confidence. The egress block was added
# because a previous server of this operator's was flagged by its host for outbound abuse, and the
# only thing that makes that recurrence survivable is knowing - not assuming - that the check would
# have fired. So every check here is driven three ways:
#
#   RED      break the thing it watches, and see it say FAIL
#   GREEN    put it back, and see it say ok  (a check that is always red proves nothing either)
#   BLIND    point it at a state where it can observe NOTHING, and see it say CANNOT VERIFY and
#            exit 2 - never a silent pass
#
# The BLIND direction is the one that is normally missing. A check that reads an empty table and
# concludes "no problem found" is the exact failure this box has already been bitten by once
# (ALERTING.md: a DELETED status file used to read as healthy).
#
# The whole run is fixture-driven except for two cases that are deliberately real - an actual UDP
# socket on 0.0.0.0:53, and 60 actual outbound TCP connections - because those two are the ones a
# fixture could most easily flatter.
#
# SAFETY: the port-53 socket never answers anything (it is a bare bound socket, not a resolver) and
# ufw's incoming policy is deny, so it is unreachable from off-box for the ~2 seconds it exists.
# The 60 connections are to a throwaway listener this script starts and stops; nothing touches
# covex-backend, covex-kaspad, postgresql, nginx or ufw.
#
# Usage:  sudo ./test-egress-guard.sh            # against the installed selfcheck
#         sudo SC=/path/to/covex-selfcheck.sh ./test-egress-guard.sh
set -uo pipefail

SC=${SC:-/usr/local/sbin/covex-selfcheck.sh}
[ -x "$SC" ] || { echo "no selfcheck at $SC"; exit 2; }
[ "$(id -u)" = 0 ] || { echo "must run as root: ss -p, journalctl and binding port 53 all need it"; exit 2; }

WORK=$(mktemp -d /tmp/egress-guard.XXXXXX) || exit 2
STATE="$WORK/state"; mkdir -p "$STATE"
PASSED=0; FAILED=0; KILLPIDS=""

# Egress falsification runs the whole selfcheck many times. Keep those repetitions hermetic and
# avoid spending one authenticated network call per fixture on a credential this harness is not
# testing. The dedicated selfcheck selftest owns every credential acceptance/expiry failure shape.
: > "$WORK/fake-alert-credential"
printf 'github-authentication-token-expiration: %s\ncovex-probe-status: 200\n' \
  "$(date -u -d '+60 days' '+%Y-%m-%d %H:%M:%S UTC')" > "$WORK/credential-response.txt"
COMMON_ENV=(
  COVEX_ALERT_CRED="$WORK/fake-alert-credential"
  COVEX_SELFCHECK_CRED_PROBE_FIXTURE="$WORK/credential-response.txt"
)

cleanup() {
  for p in $KILLPIDS; do kill "$p" 2>/dev/null; done
  sleep 0.3
  for p in $KILLPIDS; do kill -9 "$p" 2>/dev/null; done
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

# Labels, matched against the start of the check's message. Kept in one place so a renamed check
# breaks this harness loudly instead of silently matching nothing (see must_match below).
L_RESOLVER='open resolver:'
L_BUDGET='egress budget:'
L_RATE='egress rate:'
L_CONNS='outbound connections:'

# Run the selfcheck with the given VAR=VAL prefix arguments, capture output + exit code.
OUT=""; RC=0
run() {
  # Every fixture path defaults to the scratch state dir so a case can never write to /var/lib.
  OUT=$(env "${COMMON_ENV[@]}" COVEX_SELFCHECK_EGRESS_STATE="$STATE" "$@" "$SC" 2>&1); RC=$?
}

# The verdict word for a labelled check, or "MISSING" if the label matched no line at all.
verdict() {
  local v
  v=$(printf '%s\n' "$OUT" | grep -F -- "$1" | head -1 | awk '{print $1}')
  case "$v" in ok|warn|FAIL|CANNOT) printf '%s' "$v" ;; *) printf 'MISSING' ;; esac
}

# assert <expected verdict> <label> <what this proves>
# CANNOT additionally asserts exit 2, because "the guard is blind" must outrank everything.
# FAIL asserts a non-zero exit. ok/warn assert only the line: this box can be legitimately red for
# reasons that have nothing to do with egress (a stalled node, say), and pretending otherwise
# would make the harness lie the moment something unrelated broke.
assert() {
  local want="$1" label="$2" why="$3" got extra=""
  got=$(verdict "$label")
  if [ "$want" = "CANNOT" ] && [ "$got" = "CANNOT" ] && [ "$RC" -ne 2 ]; then
    extra=" (expected exit 2 for a blind check, got $RC)"; got="CANNOT-but-rc$RC"
  fi
  if [ "$want" = "FAIL" ] && [ "$got" = "FAIL" ] && [ "$RC" -eq 0 ]; then
    extra=" (expected non-zero exit, got 0)"; got="FAIL-but-rc0"
  fi
  if [ "$got" = "$want" ]; then
    PASSED=$((PASSED+1)); printf 'PASS  %-28s %s\n' "$want" "$why"
  else
    FAILED=$((FAILED+1)); printf 'FAIL  want=%-8s got=%-14s %s%s\n' "$want" "$got" "$why" "$extra"
    printf '%s\n' "$OUT" | grep -F -- "$label" | sed 's/^/        /'
  fi
}

# Echo the actual line, so the transcript of a run is also the evidence.
show() { printf '%s\n' "$OUT" | grep -F -- "$1" | sed 's/^/      | /'; }

banner() { printf '\n=== %s\n' "$*"; }

# --- fixtures -------------------------------------------------------------------------------------
now=$(date -u +%s)
IFACE=$(ip -o route show default 2>/dev/null | awk '{print $5; exit}')
PUBIP=$(ip -o -4 addr show dev "$IFACE" 2>/dev/null | awk '{split($4,a,"/"); print a[1]; exit}')

# A listener table with an open resolver in it.
cat > "$WORK/listen-open53.txt" <<EOF
udp UNCONN 0 0 0.0.0.0:53 0.0.0.0:* users:(("named",pid=999,fd=4))
tcp LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=749,fd=17))
tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1393,fd=3))
EOF
# The same table with nothing off-loopback: proves the fixture path itself is not just always red.
cat > "$WORK/listen-clean.txt" <<EOF
udp UNCONN 0 0 127.0.0.54:53 0.0.0.0:* users:(("systemd-resolve",pid=749,fd=18))
tcp LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:* users:(("systemd-resolve",pid=749,fd=17))
tcp LISTEN 0 4096 [::1]:53 [::]:* users:(("systemd-resolve",pid=749,fd=19))
tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1393,fd=3))
tcp LISTEN 0 511 0.0.0.0:443 0.0.0.0:* users:(("nginx",pid=5021,fd=7))
EOF
: > "$WORK/empty.txt"

# 100 outbound sockets for one process, plus inbound and loopback rows that MUST NOT be counted.
{
  for i in $(seq 1 100); do
    printf '0 0 10.0.0.1:%d 203.0.113.%d:16111 users:(("kaspad",pid=1324,fd=%d))\n' \
      $((40000+i)) $(( (i % 200) + 1 )) $((800+i))
  done
  # inbound (our local port is one we listen on) and loopback (internal) - both excluded
  for i in $(seq 1 50); do
    printf '0 0 10.0.0.1:443 198.51.100.%d:%d users:(("nginx",pid=5021,fd=%d))\n' "$i" $((30000+i)) $((3+i))
    printf '0 0 127.0.0.1:%d 127.0.0.1:5432 users:(("covex-backend",pid=1612,fd=%d))\n' $((50000+i)) $((10+i))
  done
} > "$WORK/estab-flood.txt"
# A believable quiet table: only loopback and inbound, so the count is 0 but the table is NOT empty.
{
  printf '0 0 127.0.0.1:53406 127.0.0.1:5432 users:(("covex-backend",pid=1612,fd=19))\n'
  printf '0 0 10.0.0.1:22 198.51.100.9:38984 users:(("sshd-session",pid=6933,fd=9))\n'
} > "$WORK/estab-quiet.txt"


# Fabricated interface counters, so a rate can be driven that this quiet box could not produce.
mk_netdev() { # <file> <tx bytes>
  { printf 'Inter-|   Receive                                                |  Transmit\n'
    printf ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n'
    printf '    lo: 15868774 50252 0 0 0 0 0 0 15868774 50252 0 0 0 0 0 0\n'
    printf '  %s: 91579316 368069 0 0 0 0 0 0 %s 358873 0 0 0 0 0 0\n' "$IFACE" "$2"
  } > "$1"
}
mk_netdev "$WORK/netdev-burst.txt" 20000000000   # 10 GB more than the seeded counter below
mk_netdev "$WORK/netdev-quiet.txt" 10030000000   # 30 MB more than the seeded counter below

# --- 0. CONTROL: the box as it is ------------------------------------------------------------------
# If this is not green there is no point running the rest: a check that is already red cannot be
# shown to "go red", and a check that is already blind cannot be shown to see.
banner "CONTROL - the real box, no fixtures"
run
for l in "$L_RESOLVER" "$L_BUDGET" "$L_RATE" "$L_CONNS"; do
  show "$l"
done
CONTROL_BAD=0
for l in "$L_RESOLVER" "$L_BUDGET" "$L_RATE" "$L_CONNS"; do
  v=$(verdict "$l")
  if [ "$l" = "$L_BUDGET" ]; then
    case "$v" in ok|warn) ;; *) echo "CONTROL NOT HEALTHY: '$l' is $v"; CONTROL_BAD=1 ;; esac
  else
    [ "$v" = "ok" ] || { echo "CONTROL NOT GREEN: '$l' is $v"; CONTROL_BAD=1; }
  fi
done
if [ "$CONTROL_BAD" -ne 0 ]; then
  echo
  echo "REFUSING TO CONTINUE: the control run is not green, so nothing below would prove anything."
  echo "Fix the egress state first, then re-run."
  exit 2
fi
echo "control is green - falsification below is meaningful"

# --- 1. open resolver ------------------------------------------------------------------------------
banner "1. open resolver on port 53"

run COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen-open53.txt"
show "$L_RESOLVER"; assert FAIL "$L_RESOLVER" "a 0.0.0.0:53 socket in the table is caught"

run COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen-clean.txt"
show "$L_RESOLVER"; assert ok "$L_RESOLVER" "loopback-only port 53 (incl. [::1]) is not a false alarm"

run COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/empty.txt"
show "$L_RESOLVER"; assert CANNOT "$L_RESOLVER" "an EMPTY listener table is CANNOT VERIFY, not 'nothing found'"

run COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/does-not-exist"
show "$L_RESOLVER"; assert CANNOT "$L_RESOLVER" "an unreadable source is CANNOT VERIFY"

# The real thing: an actual UDP socket bound off-loopback, on this box, right now.
python3 -c 'import socket,time,sys
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
s.bind(("0.0.0.0",53))
sys.stderr.write("bound\n"); sys.stderr.flush()
time.sleep(25)' 2>/dev/null &
REAL53=$!; KILLPIDS="$KILLPIDS $REAL53"
sleep 1
if ss -H -lnu 2>/dev/null | grep -q '0\.0\.0\.0:53'; then
  run
  show "$L_RESOLVER"; assert FAIL "$L_RESOLVER" "REAL 0.0.0.0:53 socket on this box is caught"
  kill "$REAL53" 2>/dev/null; wait "$REAL53" 2>/dev/null
  sleep 1
  run
  show "$L_RESOLVER"; assert ok "$L_RESOLVER" "removing the REAL socket clears the failure"
else
  echo "SKIP  could not bind 0.0.0.0:53 - the real-socket case did not run"
  FAILED=$((FAILED+1))
fi

# --- 2. outbound traffic budget and rate ------------------------------------------------------------
banner "2. outbound traffic budget and rate"

cur=$(awk -v i="$IFACE" '{gsub(/:/," "); if ($1==i) {print $10; exit}}' /proc/net/dev)
month=$(date -u +%Y-%m)

budget_case() { # <state-name> <bytes> <want> <why> [extra env ...]
  local name="$1" bytes="$2" want="$3" why="$4"; shift 4
  mkdir -p "$WORK/$name"
  printf 'month=%s\nmonth_tx_bytes=%s\nlast_tx_counter=%s\nlast_sample_ts=%s\n' \
    "$month" "$bytes" "$cur" "$now" > "$WORK/$name/egress-counters.env"
  OUT=$(env "${COMMON_ENV[@]}" COVEX_SELFCHECK_EGRESS_STATE="$WORK/$name" "$@" "$SC" 2>&1); RC=$?
  show "$L_BUDGET"; assert "$want" "$L_BUDGET" "$why"
}

budget_case s-budget-ok       250000000000 ok   "250 GB stays below the 300 GB warning"
budget_case s-budget-warnedge 300000000000 ok   "the 300 GB warning boundary is inclusive"
budget_case s-budget-warn     315000000000 warn "315 GB is visible as a warning without failing health"
budget_case s-budget-hardedge 600000000000 warn "the 600 GB hard boundary is inclusive"
budget_case s-budget-hard     601000000000 FAIL "601 GB crosses the hard ceiling"

# Overrides prove both comparisons use configuration rather than baked-in constants.
budget_case s-budget-override 400000000000 ok "400 GB is green with warning 450 and hard 500" \
  EGRESS_MONTH_WARN_GB=450 EGRESS_MONTH_MAX_GB=500

budget_case s-budget-malformed 10 CANNOT "a malformed warning threshold is never guessed" \
  EGRESS_MONTH_WARN_GB=lots EGRESS_MONTH_MAX_GB=600
budget_case s-budget-inverted 10 CANNOT "warning >= hard is refused as invalid configuration" \
  EGRESS_MONTH_WARN_GB=600 EGRESS_MONTH_MAX_GB=300

# 10 GB moved in the last 600s = ~133 Mbit/s, against a 50 Mbit/s limit. This box is far too quiet
# to produce that for real, so the counter is the fixture and the state file is the prior sample.
mkdir -p "$WORK/s-rate"
printf 'month=%s\nmonth_tx_bytes=0\nlast_tx_counter=10000000000\nlast_sample_ts=%s\n' \
  "$month" "$((now - 600))" > "$WORK/s-rate/egress-counters.env"
OUT=$(env "${COMMON_ENV[@]}" COVEX_SELFCHECK_EGRESS_STATE="$WORK/s-rate" COVEX_SELFCHECK_NETDEV="$WORK/netdev-burst.txt" "$SC" 2>&1); RC=$?
show "$L_RATE"; assert FAIL "$L_RATE" "a ~133 Mbit/s burst against a 50 Mbit/s limit is caught"

# A believable quiet interval through the SAME path: 30 MB in 600s = 0.4 Mbit/s.
mkdir -p "$WORK/s-rate-ok"
printf 'month=%s\nmonth_tx_bytes=0\nlast_tx_counter=10000000000\nlast_sample_ts=%s\n' \
  "$month" "$((now - 600))" > "$WORK/s-rate-ok/egress-counters.env"
OUT=$(env "${COMMON_ENV[@]}" COVEX_SELFCHECK_EGRESS_STATE="$WORK/s-rate-ok" COVEX_SELFCHECK_NETDEV="$WORK/netdev-quiet.txt" "$SC" 2>&1); RC=$?
show "$L_RATE"; assert ok "$L_RATE" "a quiet 0.4 Mbit/s interval through the same path is not a false alarm"

# Month rollover: last month ended 400 GB over the limit, and that must NOT carry into this month -
# otherwise the budget is red forever after one bad month and gets muted.
mkdir -p "$WORK/s-rollover"
printf 'month=1999-01\nmonth_tx_bytes=400000000000\nlast_tx_counter=10000000000\nlast_sample_ts=%s\n' \
  "$((now - 600))" > "$WORK/s-rollover/egress-counters.env"
OUT=$(env "${COMMON_ENV[@]}" COVEX_SELFCHECK_EGRESS_STATE="$WORK/s-rollover" COVEX_SELFCHECK_NETDEV="$WORK/netdev-quiet.txt" "$SC" 2>&1); RC=$?
show "$L_BUDGET"; assert ok "$L_BUDGET" "a new month starts the budget again instead of inheriting last month's 400 GB"
if printf '%s\n' "$OUT" | grep -F -- "$L_BUDGET" | grep -q "new month"; then
  PASSED=$((PASSED+1)); printf 'PASS  %-28s %s\n' "rollover" "the rollover is named in the message, not silent"
else
  FAILED=$((FAILED+1)); printf 'FAIL  %-28s %s\n' "rollover" "the rollover happened without saying so"
fi

# Counter reset/reboot: when the current NIC counter is below the prior sample, the whole current
# counter is added. That conservative accounting direction must remain named and must not disappear
# while the warning/hard split changes.
mkdir -p "$WORK/s-reboot"
printf 'month=%s\nmonth_tx_bytes=250000000000\nlast_tx_counter=30000000000\nlast_sample_ts=%s\n' \
  "$month" "$((now - 600))" > "$WORK/s-reboot/egress-counters.env"
OUT=$(env "${COMMON_ENV[@]}" COVEX_SELFCHECK_EGRESS_STATE="$WORK/s-reboot" \
  COVEX_SELFCHECK_NETDEV="$WORK/netdev-burst.txt" "$SC" 2>&1); RC=$?
show "$L_BUDGET"; assert ok "$L_BUDGET" "a reset counter conservatively adds the whole current counter"
if printf '%s\n' "$OUT" | grep -F -- "$L_BUDGET" | grep -q "counter reset"; then
  PASSED=$((PASSED+1)); printf 'PASS  %-28s %s\n' "reboot" "counter reset accounting is explicit"
else
  FAILED=$((FAILED+1)); printf 'FAIL  %-28s %s\n' "reboot" "counter reset accounting was silent"
fi

run COVEX_SELFCHECK_NETDEV="$WORK/does-not-exist"
show "$L_BUDGET"; assert CANNOT "$L_BUDGET" "an unreadable counter source is CANNOT VERIFY"
show "$L_RATE";   assert CANNOT "$L_RATE"   "...and the rate that depends on it says so too"

run COVEX_SELFCHECK_IFACE=nosuchif0
show "$L_BUDGET"; assert CANNOT "$L_BUDGET" "an interface that is not in the counter table is CANNOT VERIFY"

# A state directory that cannot be created (its parent is a file), so the month cannot accumulate.
: > "$WORK/notadir"
OUT=$(env "${COMMON_ENV[@]}" COVEX_SELFCHECK_EGRESS_STATE="$WORK/notadir/sub" "$SC" 2>&1); RC=$?
show "$L_BUDGET"; assert CANNOT "$L_BUDGET" "no writable state dir means the month total is unknowable, not zero"

# --- 3. established outbound connections per process ------------------------------------------------
banner "3. established outbound connections per process"

run COVEX_SELFCHECK_ESTAB_FIXTURE="$WORK/estab-flood.txt" COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen-clean.txt"
show "$L_CONNS"; assert FAIL "$L_CONNS" "100 outbound sockets for one process against a limit of 40 is caught"

run COVEX_SELFCHECK_ESTAB_FIXTURE="$WORK/estab-flood.txt" COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen-clean.txt" EGRESS_MAX_CONNS_PER_PROC=200
show "$L_CONNS"; assert ok "$L_CONNS" "the same 100 under a limit of 200 is green - it is the comparison firing"

run COVEX_SELFCHECK_ESTAB_FIXTURE="$WORK/estab-quiet.txt" COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen-clean.txt"
show "$L_CONNS"; assert ok "$L_CONNS" "loopback and INBOUND sockets are not miscounted as outbound"

run COVEX_SELFCHECK_ESTAB_FIXTURE="$WORK/empty.txt"
show "$L_CONNS"; assert CANNOT "$L_CONNS" "an EMPTY established table is CANNOT VERIFY, not 'zero connections'"

run COVEX_SELFCHECK_ESTAB_FIXTURE="$WORK/does-not-exist"
show "$L_CONNS"; assert CANNOT "$L_CONNS" "an unreadable source is CANNOT VERIFY"

# The real thing: 60 actual outbound TCP connections, to a throwaway listener on this box.
if [ -n "$PUBIP" ]; then
  python3 -c "
import socket, sys, time, threading
srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(('0.0.0.0', 39999)); srv.listen(200)
held = []
def acc():
    while True:
        try: held.append(srv.accept()[0])
        except OSError: return
threading.Thread(target=acc, daemon=True).start()
out = []
for _ in range(60):
    c = socket.socket(); c.connect(('$PUBIP', 39999)); out.append(c)
sys.stderr.write('up\n'); sys.stderr.flush()
time.sleep(40)
" 2>/dev/null &
  REALCONN=$!; KILLPIDS="$KILLPIDS $REALCONN"
  sleep 3
  n=$(ss -H -tn state established "dport = :39999" 2>/dev/null | wc -l)
  if [ "$n" -ge 55 ]; then
    run
    show "$L_CONNS"; assert FAIL "$L_CONNS" "REAL 60 outbound sockets on this box exceed the default limit of 40"
    kill "$REALCONN" 2>/dev/null; wait "$REALCONN" 2>/dev/null
    sleep 2
    run
    show "$L_CONNS"; assert ok "$L_CONNS" "closing them clears the failure"
  else
    echo "SKIP  only $n real connections came up - the real-connection case did not run"
    FAILED=$((FAILED+1))
  fi
else
  echo "SKIP  no public address found - the real-connection case did not run"
  FAILED=$((FAILED+1))
fi

# --- 4. (deleted 2026-08-10) resolver-failover supervisor cases --------------------------------
# The supervisor and its selfcheck block died with backend/src/resolver_failover.rs; there is no
# heartbeat, mode, or flap line left to drive red. Fixtures j-*.txt above are gone with them.

# --- verdict ------------------------------------------------------------------------------------------
banner "verdict"
echo "passed=$PASSED failed=$FAILED"
[ "$FAILED" -eq 0 ] || { echo "EGRESS GUARD FALSIFICATION FAILED"; exit 1; }
# There are 31 live assertions after the resolver-failover supervisor and its twelve cases were
# removed. Keep this floor in step with the executable cases so deleted checks cannot pass silently.
[ "$PASSED" -ge 31 ] || { echo "only $PASSED assertions ran - this harness is not testing what it claims"; exit 2; }
echo "every egress check went red on demand, green on restore, and CANNOT VERIFY when blinded"
exit 0
