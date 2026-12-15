#!/usr/bin/env bash
# Prove the self-check's deploy-freshness and public-surface checks can go RED, before anyone
# trusts a green. These checks replaced the retired hosted-CI watchdog on 2026-08-10, and a
# watchdog that has never been watched failing is decoration (AGENTS.md rule 6). The rest of the
# self-check (backups, units, TLS, egress) keeps its fixture hooks for manual falsification as
# documented in ALERTING.md; this file grades the two blocks added with the retirement, plus the
# status-fixture plumbing they depend on, the console-port check added with the admin console
# (a listener on the console port bound anywhere but loopback must go red), and the alert
# credential block, whose acceptance and expiry verdicts are graded as two INDEPENDENT lines so
# that a token GitHub still accepts cannot report green while its remaining lifetime was never
# read (2026-09-07: before that, nothing here or on the box looked at the expiry at all).
#
# Needs no root, no systemd, no network beyond loopback (a tiny python HTTP server stands in for
# the public origin, with each mutation of the headers it must catch). The self-check's OTHER
# blocks will report all kinds of failures on a machine with no systemctl or ss; that is fine and
# ignored - only the lines belonging to the graded blocks are asserted, and their ABSENCE is
# itself a failure, so a block that silently stops running goes red here.
#
# Exit 0 all cases behaved, 1 any did not, 2 could not grade (no python, no git, no curl).
set -uo pipefail
cd "$(dirname "$0")"

PY=""
for c in python3 python; do command -v "$c" >/dev/null 2>&1 && { PY=$c; break; }; done
[ -n "$PY" ]                     || { echo "FATAL: no python interpreter, so the loopback origin cannot be served"; exit 2; }
command -v git  >/dev/null 2>&1  || { echo "FATAL: git is required to build the fixture history"; exit 2; }
command -v curl >/dev/null 2>&1  || { echo "FATAL: curl is required (the check under test uses it)"; exit 2; }

WORK=$(mktemp -d) || { echo "FATAL: mktemp -d failed"; exit 2; }
SRV_PID=""
trap '[ -n "$SRV_PID" ] && kill "$SRV_PID" 2>/dev/null; rm -rf "$WORK"' EXIT

PASSN=0; FAILN=0
demand() { # <case label> <grep -E pattern that MUST match a line> <full output>
  if grep -Eq "$2" <<<"$3"; then
    PASSN=$((PASSN+1)); printf 'ok    %s\n' "$1"
  else
    FAILN=$((FAILN+1)); printf 'FAIL  %s\n      wanted a line matching: %s\n' "$1" "$2"
    grep -E 'autodeploy|deploy freshness|public surface|alert credential' <<<"$3" | sed 's/^/      got: /'
  fi
}
refuse() { # <case label> <grep -E pattern that must match NO line> <full output>
  if grep -Eq "$2" <<<"$3"; then
    FAILN=$((FAILN+1)); printf 'FAIL  %s\n      matched the forbidden pattern: %s\n' "$1" "$2"
    grep -E "$2" <<<"$3" | sed 's/^/      got: /'
  else
    PASSN=$((PASSN+1)); printf 'ok    %s\n' "$1"
  fi
}

# ---- fixture history ----------------------------------------------------------------------------
# One repo, four commits: OLD (30h ago) -> STALE (26h ago) -> TIP (now) on main, plus SIDE (now)
# branching off OLD so "production serves something never merged" has a real sha to serve.
R="$WORK/repo"
git init -q "$R"
git -C "$R" config user.name  "CovexStudio"
git -C "$R" config user.email "307423056+CovexStudio@users.noreply.github.com"
now_epoch=$(date -u +%s)
mkcommit() { # <epoch> <msg>
  GIT_AUTHOR_DATE="@$1 +0000" GIT_COMMITTER_DATE="@$1 +0000" \
    git -C "$R" commit -q --allow-empty -m "$2"
}
mkcommit $((now_epoch - 108000)) "old";   OLD=$(git -C "$R" rev-parse HEAD)
mkcommit $((now_epoch - 93600))  "stale"; STALE=$(git -C "$R" rev-parse HEAD)
mkcommit "$now_epoch"            "tip";   TIP=$(git -C "$R" rev-parse HEAD)
git -C "$R" checkout -q -b side "$OLD"
mkcommit "$now_epoch" "never merged";     SIDE=$(git -C "$R" rev-parse HEAD)
git -C "$R" checkout -q main 2>/dev/null || git -C "$R" checkout -q master
git -C "$R" update-ref refs/remotes/origin/main "$TIP"

short8() { printf '%.8s' "$1"; }

status_fixture() { # <full commit> -> writes the /status body the backend would serve
  printf '{"status":"ok","git_commit":"%.8s","git_commit_full":"%s","node_connected":true,"node_sync":{"mainnet":{"stalled":false,"connected":true}}}' "$1" "$1" \
    > "$WORK/status.json"
}
buildinfo() {
  printf '{"commit":"%s","protocol_version":1}' "$1" > "$WORK/build-info.json"
  printf '{"commit":"%s","protocol_version":1,"shell_hash":"abcdef123456"}' "$1" > "$WORK/wallet-build-info.json"
}
lastrun() { # <verdict> <age-seconds> <msg>
  mkdir -p "$WORK/adstate"
  printf '%s %s %s\n' "$1" "$(date -u -d "@$((now_epoch - $2))" +%FT%TZ)" "$3" \
    > "$WORK/adstate/last-run.txt"
}

run_check() { # [extra VAR=VALUE overrides...] -> whole self-check output on stdout
  # "$@" comes AFTER the fixed fixture set: with duplicate names env lets the later one win, and
  # a per-case override that silently lost to the defaults would make its case grade nothing.
  env \
    COVEX_SELFCHECK_BACKUPS="$WORK/absent" \
    COVEX_SELFCHECK_STATE="$WORK/absent" \
    COVEX_SELFCHECK_CERT="$WORK/absent/cert.pem" \
    COVEX_SELFCHECK_STATUS_FIXTURE="$WORK/status.json" \
    COVEX_SELFCHECK_AUTODEPLOY_STATE="$WORK/adstate" \
    COVEX_SELFCHECK_AUTODEPLOY_LIB="$PWD/covex-autodeploy.sh" \
    COVEX_SELFCHECK_AUTODEPLOY_REPO="$R" \
    COVEX_SELFCHECK_AUTODEPLOY_KILL="$WORK/kill-switch" \
    COVEX_SELFCHECK_AUTODEPLOY_TIMER_ENABLED_FIXTURE=enabled \
    COVEX_SELFCHECK_AUTODEPLOY_TIMER_ACTIVE_FIXTURE=active \
    COVEX_SELFCHECK_BUILDINFO="$WORK/build-info.json" \
    COVEX_SELFCHECK_WALLET_BUILDINFO="$WORK/wallet-build-info.json" \
    COVEX_SELFCHECK_SUPERVISOR=off \
    "$@" \
    bash ./covex-selfcheck.sh 2>/dev/null
}

# ---- the deploy-freshness block -----------------------------------------------------------------
echo "== deploy freshness: the control must be green =="
status_fixture "$TIP"; buildinfo "$TIP"; lastrun PASS 60 "up to date at $(short8 "$TIP")"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "loop alive: fresh PASS verdict reads ok"            '^ok    autodeploy: PASS'          "$out"
demand "timer persistence: enabled is checked independently" '^ok    autodeploy timer: enabled' "$out"
demand "timer execution: active is checked independently"    '^ok    autodeploy timer: active'  "$out"
demand "current: all surfaces at the tip read ok"           '^ok    deploy freshness: backend, site and wallet serve' "$out"
refuse "control run raises no freshness failure"            '^FAIL  (autodeploy|deploy freshness)' "$out"

echo
echo "== deploy timer: enabled and active are separate fail-closed checks =="
out=$(run_check COVEX_SELFCHECK_PUBLIC=off COVEX_SELFCHECK_AUTODEPLOY_TIMER_ENABLED_FIXTURE=disabled)
demand "a disabled timer is red even while still active"     "^FAIL  autodeploy timer: is-enabled returned 'disabled'" "$out"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off COVEX_SELFCHECK_AUTODEPLOY_TIMER_ACTIVE_FIXTURE=inactive)
demand "an inactive timer is red even while enabled"         "^FAIL  autodeploy timer: is-active returned 'inactive'" "$out"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off COVEX_SELFCHECK_AUTODEPLOY_TIMER_ENABLED_FIXTURE=unknown)
demand "an unreadable enabled state cannot look green"       "^FAIL  autodeploy timer: is-enabled returned 'unknown'" "$out"

echo
echo "== deploy freshness: every drift must go red =="
# The timer died: a verdict that stopped being written. This is the promise covex-autodeploy.sh's
# header makes about last-run.txt, proven here instead of assumed.
lastrun PASS 10800 "up to date at $(short8 "$TIP")"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "silence: a 3h-old verdict is a dead loop"           '^FAIL  autodeploy: last verdict written.*the loop has stopped' "$out"

lastrun FAIL 60 "install of deadbeef failed, quarantined"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "a fresh FAIL verdict is reported, not skimmed"      '^FAIL  autodeploy: last run FAILED' "$out"

rm -f "$WORK/adstate/last-run.txt"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "no verdict file at all is a failure, not a pass"    '^FAIL  autodeploy: .*has never recorded a verdict' "$out"
lastrun PASS 60 "up to date at $(short8 "$TIP")"

pause_future=$(date -u -d "@$((now_epoch + 3600))" +%FT%TZ)
pause_past=$(date -u -d "@$((now_epoch - 60))" +%FT%TZ)
printf 'version=1\noperator=selfcheck-test\nreason=planned maintenance\nexpires_at=%s\n' "$pause_future" > "$WORK/kill-switch"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "a structured pause reads as parked and identifies itself" '^ok    autodeploy: parked by structured pause .*operator=selfcheck-test.*reason=planned maintenance' "$out"
sed "s/$pause_future/$pause_past/" "$WORK/kill-switch" > "$WORK/kill-switch.tmp"
mv "$WORK/kill-switch.tmp" "$WORK/kill-switch"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "an expired pause is red even though deployment resumes" '^FAIL  autodeploy: pause record expired and deployment resumed' "$out"
: > "$WORK/kill-switch"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "a legacy empty switch is invalid and red"           '^FAIL  autodeploy: invalid pause control' "$out"
rm -f "$WORK/kill-switch"

# Behind main, and the oldest undeployed commit is 26h old: past the grace period.
status_fixture "$OLD"; buildinfo "$OLD"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "26h behind main is red, and says to read last-run"  '^FAIL  deploy freshness: production has been behind' "$out"

# Behind main by one commit that landed just now: inside the grace period, reported not judged.
git -C "$R" update-ref refs/remotes/origin/main "$TIP"
status_fixture "$STALE"; buildinfo "$STALE"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "a fresh gap is PENDING, not an alarm"               '^ok    deploy freshness: PENDING' "$out"

# Production serving a commit that was never merged: red regardless of age.
status_fixture "$SIDE"; buildinfo "$SIDE"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "a never-merged commit serving is red"               '^FAIL  deploy freshness: .*NOT an ancestor' "$out"

# Production serving a commit the checkout has never heard of.
status_fixture "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"; buildinfo "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "an unknown commit serving is red"                   '^FAIL  deploy freshness: .*does not know' "$out"

# A legacy abbreviation is useful only to the old deployer during bootstrap. The current
# self-check must never accept it as exact release identity.
printf '{"status":"ok","git_commit":"%.8s","node_connected":true,"node_sync":{"mainnet":{"stalled":false,"connected":true}}}' "$TIP" > "$WORK/status.json"
buildinfo "$TIP"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "a legacy-only commit is CANNOT VERIFY"              '^CANNOT VERIFY  deploy freshness: the backend named no usable git_commit_full' "$out"

# Backend current, bundle unreadable: the 2026-08-10 first-live-run failure shape, where reading
# only the backend said "up to date" while the site stayed stale forever.
status_fixture "$TIP"; rm -f "$WORK/build-info.json"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "an unreadable site identity is red, never current"  '^FAIL  deploy freshness: site or wallet identity is unreadable' "$out"
buildinfo "$TIP"

rm -f "$WORK/wallet-build-info.json"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "an unreadable wallet identity is red, never current" '^FAIL  deploy freshness: site or wallet identity is unreadable' "$out"
buildinfo "$TIP"

printf '{"commit":"%s","protocol_version":2,"shell_hash":"abcdef123456"}' "$TIP" > "$WORK/wallet-build-info.json"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off)
demand "site-wallet protocol skew is red"                   '^FAIL  deploy freshness: site and wallet serve the target commit but speak different protocols' "$out"
buildinfo "$TIP"

# No checkout: cannot verify must be CANNOT VERIFY, not a pass and not a silent skip.
out=$(run_check COVEX_SELFCHECK_PUBLIC=off COVEX_SELFCHECK_AUTODEPLOY_REPO="$WORK/norepo")
demand "a missing checkout is CANNOT VERIFY"                '^CANNOT VERIFY  deploy freshness: no usable git checkout' "$out"

# ---- the public-surface block -------------------------------------------------------------------
# A loopback origin serving the real header set, with one mutation per case. SRV_MODE:
#   good       everything the edge must send
#   noxcto     x-content-type-options missing from / (embed keeps it)
#   flat-embed /embed/* sends frame-ancestors 'self' - the flattened carve-out
#   no-spa     /explorer returns 404 - the SPA fallback broken
cat > "$WORK/srv.py" <<'PYEOF'
import http.server, os, socketserver
mode = os.environ.get('SRV_MODE', 'good')
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self): self._respond(False)
    def do_HEAD(self): self._respond(True)
    def _respond(self, head_only):
        p = self.path
        code = 404 if (p.startswith('/explorer') and mode == 'no-spa') else 200
        body = b'{}' if p.startswith('/status') else b'<html></html>'
        embed = p.startswith('/embed/')
        self.send_response(code)
        fa = '*' if (embed and mode != 'flat-embed') else "'self'"
        self.send_header('content-security-policy', "default-src 'self'; frame-ancestors %s" % fa)
        if not (mode == 'noxcto' and not embed):
            self.send_header('x-content-type-options', 'nosniff')
        self.send_header('referrer-policy', 'strict-origin-when-cross-origin')
        self.send_header('strict-transport-security', 'max-age=63072000')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        if not head_only:
            self.wfile.write(body)
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.TCPServer(('127.0.0.1', 0), H)
print(srv.server_address[1], flush=True)
srv.serve_forever()
PYEOF

start_srv() { # <mode>
  rm -f "$WORK/srv.port"
  SRV_MODE="$1" "$PY" "$WORK/srv.py" > "$WORK/srv.port" &
  SRV_PID=$!
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    [ -s "$WORK/srv.port" ] && break
    sleep 0.3
  done
  SRV_PORT=$(head -1 "$WORK/srv.port" 2>/dev/null)
  [ -n "$SRV_PORT" ] || { echo "FATAL: the loopback origin did not start"; exit 2; }
}
stop_srv() { kill "$SRV_PID" 2>/dev/null; wait "$SRV_PID" 2>/dev/null; SRV_PID=""; }
run_pub() { # <mode>
  start_srv "$1"
  run_check COVEX_SELFCHECK_ORIGIN="http://127.0.0.1:$SRV_PORT" \
            COVEX_SELFCHECK_API_ORIGIN="http://127.0.0.1:$SRV_PORT"
  stop_srv
}

# Freshness fixtures back to green so this section grades only the public block.
status_fixture "$TIP"; buildinfo "$TIP"; lastrun PASS 60 "up to date at $(short8 "$TIP")"

echo
echo "== public surface: the control must be green =="
out=$(run_pub good)
demand "healthy origin: reachability and SPA fallback ok"   '^ok    public surface: .*SPA fallback intact' "$out"
demand "healthy origin: / headers all present"              '^ok    public surface headers /:' "$out"
demand "healthy origin: /embed/ carve-out intact"           '^ok    public surface headers /embed/: carve-out intact' "$out"
demand "healthy origin: /status 200 through the edge"       '^ok    public surface: .*/status -> 200' "$out"
refuse "control run raises no public-surface failure"       '^FAIL  public surface' "$out"

echo
echo "== public surface: every regression must go red =="
out=$(run_pub noxcto)
demand "a dropped security header on / is red"              '^FAIL  public surface headers /: .*x-content-type-options' "$out"
out=$(run_pub flat-embed)
demand "a flattened /embed/ carve-out is red"               '^FAIL  public surface headers /embed/: .*frame-ancestors-star' "$out"
out=$(run_pub no-spa)
demand "a broken SPA fallback is red"                       '^FAIL  public surface: .*explorer' "$out"
out=$(run_check COVEX_SELFCHECK_ORIGIN="http://127.0.0.1:1" COVEX_SELFCHECK_API_ORIGIN="http://127.0.0.1:1")
demand "an unreachable origin is red, not silent"           '^FAIL  public surface: ' "$out"

# ---- the console-port block ---------------------------------------------------------------------
# The socket table is a fixture in the shape `ss -H -lntup` prints, so this needs no root and no
# ss. Three states: the console bound wide (red, the whole point), the console on loopback (ok),
# and no console at all (ok, the unit is optional).
listen_fixture() { # <local addr:port> -> writes one LISTEN row plus an unrelated loopback row
  printf 'tcp   LISTEN 0      128    %s   0.0.0.0:*    users:(("covex-backend",pid=4242,fd=9))
' "$1" > "$WORK/listen.txt"
  printf 'tcp   LISTEN 0      128    127.0.0.1:3006   0.0.0.0:*    users:(("covex-backend",pid=4241,fd=9))
' >> "$WORK/listen.txt"
}
run_listen() { run_check COVEX_SELFCHECK_PUBLIC=off COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen.txt"; }

echo
echo "== console port: the control must be green =="
listen_fixture "127.0.0.1:3007"
out=$(run_listen)
demand "console on loopback reads ok"                       '^ok    console port: 1 socket\(s\) on 3007, all on loopback' "$out"
refuse "loopback console raises no console-port failure"    '^FAIL  console port' "$out"
listen_fixture "127.0.0.1:65000"
out=$(run_listen)
demand "no console at all reads ok, not as a failure"       '^ok    console port: nothing listens on 3007' "$out"

echo
echo "== console port: a wide bind must go red =="
listen_fixture "0.0.0.0:3007"
out=$(run_listen)
demand "console bound on 0.0.0.0 is red"                    '^FAIL  console port: 3007 is bound off-loopback -> tcp 0.0.0.0:3007 covex-backend' "$out"
listen_fixture "[::]:3007"
out=$(run_listen)
demand "console bound on [::] is red"                       '^FAIL  console port: 3007 is bound off-loopback' "$out"
listen_fixture "203.0.113.10:3007"
out=$(run_listen)
demand "console bound on the public address is red"         '^FAIL  console port: 3007 is bound off-loopback' "$out"
rm -f "$WORK/listen.txt"

# ---- the alert-credential block -------------------------------------------------------------
# The probe the box makes is ONE authenticated GET, and the response to it carries BOTH facts
# this block grades: the status code says whether the token is still honoured, and
# github-authentication-token-expiration says how long that will remain true. Those are separate
# verdicts in the script, so they are separate assertions here - the case that matters most is
# the one where acceptance passes and the expiry cannot be read, because the whole point of
# splitting them is that the green half must not carry the blind half.
#
# The fixture is that response. No token is decrypted, nothing is sent anywhere, and the file
# named by COVEX_ALERT_CRED below is an EMPTY stand-in that exists only so the file-existence
# leg (which the fixture deliberately does not bypass) is satisfied.
: > "$WORK/cred.seal"
cred_probe() { # <http status> [expiry header value] -> writes the response the probe would get
  {
    printf 'HTTP/2 %s\n' "$1"
    printf 'server: github.com\n'
    printf 'x-github-api-version-selected: 2022-11-28\n'
    [ "$#" -ge 2 ] && printf 'github-authentication-token-expiration: %s\n' "$2"
    printf 'covex-probe-status: %s\n' "$1"
  } > "$WORK/probe.txt"
}
in_days() { # <whole days from now> -> an expiry header value that floors to exactly that many
  # Half a day of slack, because the self-check reads its own clock a moment after this one and
  # a boundary that drifted by a second would make these cases flap instead of grade.
  date -u -d "@$((now_epoch + $1 * 86400 + 43200))" '+%Y-%m-%d %H:%M:%S UTC'
}
run_cred() {
  run_check COVEX_SELFCHECK_PUBLIC=off \
            COVEX_ALERT_CRED="$WORK/cred.seal" \
            COVEX_SELFCHECK_CRED_PROBE_FIXTURE="$WORK/probe.txt"
}

echo
echo "== alert credential: the control must be green =="
cred_probe 200 "$(in_days 44)"
out=$(run_cred)
demand "accepted: HTTP 200 reads ok"                        '^ok    alert credential: decrypts AND GitHub accepts it \(HTTP 200\)' "$out"
demand "far-future expiry: 44 days left reads ok"           '^ok    alert credential expiry: 44d left \(floor 21d' "$out"
refuse "a healthy credential goes neither red nor blind"    '^(FAIL|CANNOT VERIFY)  alert credential' "$out"

echo
echo "== alert credential: an approaching expiry must go red =="
cred_probe 200 "$(in_days 5)"
out=$(run_cred)
demand "5 days left is red and says rotation is due"        '^FAIL  alert credential expiry: 5d left \(floor 21d.*ROTATION IS DUE' "$out"
demand "and it names BOTH things the lapse takes out"       '^FAIL  alert credential expiry: .*stops shipping AND stops being able to raise any alarm' "$out"
demand "acceptance still passes underneath it"              '^ok    alert credential: decrypts AND GitHub accepts it' "$out"
cred_probe 200 "$(in_days 20)"
out=$(run_cred)
demand "the floor is where it says: 20 days is red"         '^FAIL  alert credential expiry: 20d left' "$out"
cred_probe 200 "$(in_days 21)"
out=$(run_cred)
demand "the floor is where it says: 21 days is green"       '^ok    alert credential expiry: 21d left' "$out"
cred_probe 200 "$(in_days -4)"
out=$(run_cred)
demand "an expiry already in the past is red"               '^FAIL  alert credential expiry: -3d left' "$out"

echo
echo "== alert credential: an unreadable expiry is CANNOT VERIFY, never a pass =="
# The header GitHub sends on a token with no expiry date is no header at all, which is
# indistinguishable from a header we failed to read. Neither is permission to assume the token
# lives forever, and neither may borrow the green from the acceptance verdict beside it.
cred_probe 200
out=$(run_cred)
demand "no expiry header is CANNOT VERIFY, not silence"     '^CANNOT VERIFY  alert credential expiry: no github-authentication-token-expiration header' "$out"
demand "and it refuses to read that as never expires"       '^CANNOT VERIFY  alert credential expiry: .*not evidence that it never expires' "$out"
demand "while acceptance is still graded and still ok"      '^ok    alert credential: decrypts AND GitHub accepts it \(HTTP 200\)' "$out"
refuse "a missing header raises no expiry PASS"             '^ok    alert credential expiry' "$out"
cred_probe 200 "whenever-i-feel-like-it"
out=$(run_cred)
demand "an unparseable expiry is CANNOT VERIFY"             '^CANNOT VERIFY  alert credential expiry: .*did not parse as a date' "$out"

echo
echo "== alert credential: a rejection is red, and its expiry does not go green =="
# The other direction of the same rule. A 401 carries no expiry header, so the expiry verdict
# has nothing to read - and must say so rather than inherit the FAIL or, worse, print an ok.
cred_probe 401
out=$(run_cred)
demand "a rejected token is red"                            '^FAIL  alert credential: decrypts but GitHub REJECTS it \(HTTP 401\)' "$out"
demand "and its expiry is separately CANNOT VERIFY"         '^CANNOT VERIFY  alert credential expiry: no github-authentication-token-expiration header' "$out"
refuse "a rejected token never prints an expiry ok"         '^ok    alert credential expiry' "$out"
rm -f "$WORK/probe.txt" "$WORK/cred.seal"
# ---- the CONFIGURED bind, read out of console.env (hostile critic 2026-09-07, A1) ---------------
# The socket table above says what IS listening. This says what the console is CONFIGURED to bind,
# which is the only way to catch the case that never shows up as an off-loopback socket: the
# backend's own port, which is loopback and is the one port nginx proxies to the internet.
env_fixture() { printf '%s
' "$1" > "$WORK/console.env"; }
run_env() { run_check COVEX_SELFCHECK_PUBLIC=off COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen.txt"                       COVEX_SELFCHECK_CONSOLE_ENV="$WORK/console.env"; }

echo
echo "== console bind: the control must be green =="
listen_fixture "127.0.0.1:3010"
env_fixture 'COVEX_CONSOLE_BIND=127.0.0.1:3010'
out=$(run_env)
demand "a loopback bind on its own port reads ok"           '^ok    console bind: .*configures 127\.0\.0\.1:3010' "$out"
demand "and the socket check follows the CONFIGURED port"   '^ok    console port: 1 socket\(s\) on 3010, all on loopback' "$out"
refuse "no console-bind failure on the control"             '^FAIL  console bind' "$out"

echo
echo "== console bind: the backend's own port must go red =="
listen_fixture "127.0.0.1:3006"
env_fixture 'COVEX_CONSOLE_BIND=127.0.0.1:3006'
out=$(run_env)
demand "a loopback bind on the backend's port is red"       "^FAIL  console bind: .*names the BACKEND's port 3006" "$out"
env_fixture 'COVEX_CONSOLE_BIND=[::1]:3006'
out=$(run_env)
demand "the same on [::1] is red"                           "^FAIL  console bind: .*names the BACKEND's port 3006" "$out"

echo
echo "== console bind: a wide CONFIGURED bind must go red =="
listen_fixture "127.0.0.1:3007"
env_fixture 'COVEX_CONSOLE_BIND=0.0.0.0:3007'
out=$(run_env)
demand "a wide configured bind is red even with a clean socket table" '^FAIL  console bind: .*is not loopback' "$out"
env_fixture 'COVEX_CONSOLE_BIND="203.0.113.9:3007"'
out=$(run_env)
demand "a quoted public configured bind is red"             '^FAIL  console bind: .*is not loopback' "$out"
env_fixture 'COVEX_CONSOLE_BIND=127.0.0.1'
out=$(run_env)
demand "a bind with no port is red"                         '^FAIL  console bind: .*not an address with a port' "$out"

echo
echo "== console bind: cannot check is not a pass =="
env_fixture 'COVEX_CONSOLE_BIND=127.0.0.1:3007'
chmod 000 "$WORK/console.env" 2>/dev/null || true
out=$(run_env)
if [ -r "$WORK/console.env" ]; then
  printf 'skip  unreadable console.env case (this filesystem ignores chmod 000)
'
else
  demand "an unreadable console.env is CANNOT CHECK, never ok" '^CANNOT VERIFY  console bind: .*not readable' "$out"
  refuse "and never reads as ok"                               '^ok    console bind: ' "$out"
fi
chmod 644 "$WORK/console.env" 2>/dev/null || true
rm -f "$WORK/console.env"
out=$(run_check COVEX_SELFCHECK_PUBLIC=off COVEX_SELFCHECK_LISTEN_FIXTURE="$WORK/listen.txt"                 COVEX_SELFCHECK_CONSOLE_ENV="$WORK/console.env")
demand "no console.env at all is ok, with the default named" '^ok    console bind: no .*console\.env' "$out"
rm -f "$WORK/listen.txt"

echo
echo "---"
echo "selfcheck selftest: $PASSN ok, $FAILN failed"
[ "$FAILN" -eq 0 ] || exit 1
# Non-vacuous: a selftest that asserted nothing must not pass (the same trap the backend fast
# slice fell into for months). Raised from 20 to 37 on 2026-09-07 with the alert-credential
# cases: the floor has to move when the cases do, or a whole block can stop running and still
# clear a bar set for a smaller file.
[ "$PASSN" -ge 37 ] || { echo "FAIL: only $PASSN assertions ran, some cases silently vanished"; exit 1; }
exit 0
