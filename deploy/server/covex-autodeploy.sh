#!/usr/bin/env bash
# Keep production tracking main automatically, WITHOUT a key to this box existing anywhere in CI.
#
# WHY THIS EXISTS
# On 2026-08-05 the live backend was fifty commits behind main and nothing was red. On 2026-08-08 it
# was twenty behind. The alarm that reports the drift works, but an alarm is not a fix: every merge
# still needed a human at a keyboard, so the gap reopened the moment nobody was looking.
#
# WHY IT PULLS INSTEAD OF ANYTHING PUSHING
# Deploying from elsewhere means a credential for this box existing elsewhere, and this box holds
# the mainnet node, Postgres and the service that confirms payments. So the box reaches OUT: it
# asks GitHub what main is, verifies the commit carries a gate-pass tag, fetches THE SOURCE at
# exactly that commit, builds it here, and installs what it built. Nothing outside gains any
# power over this box, and no compiled binary is ever uploaded to it (owner directive 2026-08-10).
#
# WHY IT BUILDS INSTEAD OF DOWNLOADING AN ARTIFACT
# Until 2026-08-10 this script downloaded the binary hosted CI built. Hosted CI is retired by
# owner decision (not paid for, not coming back), so the proof-of-grading moved: ops/land.ps1
# pushes an annotated tag `gate-pass/<sha12>` if and only if the FULL local gate
# (ops/ci-full.ps1: fmt, clippy, the whole backend suite against real Postgres, every frontend
# gate) exited 0 on exactly that tree. The tag is the proof; the box builds from the proven
# source with --locked, so the dependency graph is pinned by the committed Cargo.lock.
#
# THE TOKEN THIS USES ALREADY EXISTS ON THIS BOX
# covex-alert.sh has read it since 2026-08-05 to file issues. This script adds no new credential.
# It does raise the value of that credential, so scope it down: it needs only `contents: read`
# (to read main, the gate-pass tags, and clone the source), plus the `issues: write` the alerter
# already needed. `actions: read` is no longer needed here (staging still uses it). See
# AUTODEPLOY.md.
#
# WHAT MAKES THIS SAFE TO RUN UNATTENDED, in the order the failures actually happen:
#   1. Only a commit the full local gate already proved. The gate-pass tag is pushed by exactly
#      one path, after the whole gate went green on that tree; no tag, no build, no deploy.
#   2. Never onto a sick box. If the node is disconnected or its tip is frozen, payment
#      verification is already degraded and a restart would stack a second fault on the first.
#   3. Never during a backup, an encrypt pass, a restore drill or an offsite push.
#   4. sha256 verified twice, before and again inside install-binary.sh.
#   5. install-binary.sh keeps the previous binary and puts it back automatically if the new one
#      does not come up healthy AND serving the commit we asked for.
#   6. A commit that failed is QUARANTINED. Without this, a bad commit that rolls back is retried
#      every five minutes forever, which turns one bad deploy into an outage loop. This is the
#      single most important line in the file.
#   7. A rate limit, so no bug here can restart the money daemon in a tight loop.
#   8. A structured pause record with an operator, reason and UTC expiry, managed by
#      covex-autodeploy-control.sh. Malformed records fail closed; explicit expiry resumes.
#
# Exit codes: 0 nothing to do OR deployed successfully. 1 a deploy was attempted and failed
# (already quarantined and alerted). 2 refused to start (not root, no token, locked).
set -uo pipefail

# ---- configuration -----------------------------------------------------------------------------
# Everything is overridable from /etc/covex/autodeploy.env so a value can be changed on the box
# without editing a script that CI also grades.
SLUG=${COVEX_REPO_SLUG:-CovexStudio/covex}
BRANCH=${COVEX_DEPLOY_BRANCH:-main}
STATE=${COVEX_AUTODEPLOY_STATE:-/var/lib/covex-autodeploy}
KILL_SWITCH=${COVEX_AUTODEPLOY_KILL:-/etc/covex/auto-deploy.disabled}
HEALTH=${COVEX_HEALTH_URL:-http://127.0.0.1:3006/status}
CRED_FILE=${COVEX_ALERT_CRED:-/etc/covex/covex-alert-token.cred}
MAX_PER_HOUR=${COVEX_AUTODEPLOY_MAX_PER_HOUR:-4}
# Raised from 5 with the move to on-box builds: the persistent checkout plus the cargo target
# cache is the price of incremental builds, and running out of disk MID-BUILD next to Postgres
# is a worse failure than refusing early.
MIN_FREE_GB=${COVEX_AUTODEPLOY_MIN_FREE_GB:-12}
DRY_RUN=${COVEX_AUTODEPLOY_DRY_RUN:-0}
MAX_PAUSE_SECS=${COVEX_AUTODEPLOY_MAX_PAUSE_SECS:-604800}
# On-box build knobs. The toolchain lives OUTSIDE any HOME (this unit runs with ProtectHome),
# installed once via rustup with RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo. Everything the
# BUILD writes (checkout, target cache, registry cache, npm cache) lives under $STATE, which is
# this unit's StateDirectory and its only broadly writable path.
BUILD_DIR=${COVEX_BUILD_DIR:-}
BUILD_JOBS=${COVEX_BUILD_JOBS:-4}
RUSTUP_HOME_DIR=${COVEX_RUSTUP_HOME:-/opt/rustup}
# The REAL toolchain bin directory, not the rustup shim. The shim re-execs through proxy logic
# that failed its first unattended run on this box ("could not execute rustc -vV") when the
# runtime CARGO_HOME did not exist yet; the toolchain's own cargo with its bin dir on PATH has
# no magic left to go wrong, and the build mkdirs its CARGO_HOME first anyway.
RUST_TC_BIN=${COVEX_RUST_TC_BIN:-/opt/rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
[ -r /etc/covex/autodeploy.env ] && . /etc/covex/autodeploy.env
SITE_ROOT=${COVEX_SITE_ROOT:-/var/www/covex}
DEFAULT_WALLET_ROOT=/opt/covex-wallet/web/dist
WALLET_ROOT=${COVEX_WALLET_ROOT:-$DEFAULT_WALLET_ROOT}

# Resolved once. The box has python3; a developer workstation running the selftest may only have
# `python`. Hard-coding python3 made the selftest unrunnable off the box, which is how a gate stops
# being run at all.
PY=${COVEX_PYTHON:-}
if [ -z "$PY" ]; then
  for _c in python3 python; do command -v "$_c" >/dev/null 2>&1 && { PY=$_c; break; }; done
fi

QUARANTINE="$STATE/quarantine"
DEPLOY_LOG="$STATE/deploys.log"
VERDICT="$STATE/last-run.txt"
LOCK="$STATE/.lock"

stamp() { date -u +%FT%TZ; }
say()   { echo "[autodeploy $(stamp)] $*"; }

# Every exit writes a one-line verdict. covex-selfcheck.sh reads this file, so "the auto-deployer
# stopped running" is itself an alertable condition rather than a silence nobody notices.
record() { printf '%s %s %s\n' "$1" "$(stamp)" "$2" > "$VERDICT"; }

# A refusal is NOT a failure. Refusing to deploy onto a resyncing node is the system working, and
# an alert for it would train the operator to ignore alerts. It is recorded, not raised.
refuse() { say "REFUSED: $*"; record SKIP "$*"; exit 0; }
die()    { say "FATAL: $*"; record FAIL "$*"; exit 2; }

# ---- pure decision functions ---------------------------------------------------------------------
# These hold the logic most likely to rot, so they are written as pure functions with no side
# effects and no network: covex-autodeploy.selftest.sh drives them with crafted inputs and demands
# the right answer. Everything below them is plumbing around these decisions.

# pause_verdict <pause-file> <now-epoch>
#
# Prints one of:
#   CLEAR
#   ACTIVE operator=<name> expires_at=<UTC> reason=<text>
#   EXPIRED operator=<name> expires_at=<UTC> reason=<text>
#   INVALID <reason>
#
# A bare file used to stop deploys forever with no record of who parked them, why, or when the
# maintenance window ended. The replacement is deliberately strict and is never sourced as shell:
# version, operator, reason and expires_at must each appear exactly once. A legacy empty file or a
# hand-edited malformed file is INVALID, which keeps deployment fail-closed and raises OnFailure.
pause_verdict() {
  local file="$1" now_epoch="$2" parsed operator reason expires expires_epoch file_size
  [ -e "$file" ] || { echo CLEAR; return 0; }
  [ -f "$file" ] && [ ! -L "$file" ] && [ -r "$file" ] || {
    echo "INVALID pause control is not a readable regular file"
    return 0
  }
  file_size=$(wc -c < "$file" 2>/dev/null) || file_size=""
  case "$file_size" in
    ''|*[!0-9]*) echo "INVALID pause control size could not be read"; return 0 ;;
  esac
  if [ "$file_size" -gt 2048 ]; then
    echo "INVALID pause control exceeds 2048 bytes"
    return 0
  fi

  parsed=$(awk '
    BEGIN { version_n=0; operator_n=0; reason_n=0; expires_n=0; bad=0 }
    {
      split_at = index($0, "=")
      if (split_at < 2) { bad=1; next }
      key = substr($0, 1, split_at - 1)
      value = substr($0, split_at + 1)
      if (value == "" || value ~ /[[:cntrl:]]/) { bad=1; next }
      if (key == "version") { version_n++; version=value }
      else if (key == "operator") { operator_n++; operator=value }
      else if (key == "reason") { reason_n++; reason=value }
      else if (key == "expires_at") { expires_n++; expires=value }
      else { bad=1 }
    }
    END {
      if (bad || NR != 4 || version_n != 1 || operator_n != 1 || reason_n != 1 ||
          expires_n != 1 || version != "1" || length(operator) > 128 || length(reason) > 512) exit 1
      printf "%s\n%s\n%s\n", operator, reason, expires
    }
  ' "$file" 2>/dev/null) || {
    echo "INVALID pause control must contain exactly version=1, operator, reason and expires_at"
    return 0
  }

  operator=$(printf '%s\n' "$parsed" | sed -n '1p')
  reason=$(printf '%s\n' "$parsed" | sed -n '2p')
  expires=$(printf '%s\n' "$parsed" | sed -n '3p')
  if ! [[ "$expires" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
    echo "INVALID expires_at must be UTC in YYYY-MM-DDTHH:MM:SSZ form"
    return 0
  fi
  expires_epoch=$(date -u -d "$expires" +%s 2>/dev/null) || {
    echo "INVALID expires_at is not a real UTC timestamp"
    return 0
  }
  case "$now_epoch" in ''|*[!0-9]*) echo "INVALID current time is not an epoch"; return 0 ;; esac
  case "$MAX_PAUSE_SECS" in ''|*[!0-9]*) echo "INVALID maximum pause duration is not an integer"; return 0 ;; esac

  if [ "$expires_epoch" -le "$now_epoch" ]; then
    echo "EXPIRED operator=$operator expires_at=$expires reason=$reason"
  elif [ $((expires_epoch - now_epoch)) -gt "$MAX_PAUSE_SECS" ]; then
    echo "INVALID expires_at is more than ${MAX_PAUSE_SECS}s in the future"
  else
    echo "ACTIVE operator=$operator expires_at=$expires reason=$reason"
  fi
}

# credential_verdict <http-status>  ->  prints "OK", "DIE <reason>" or "REFUSE <reason>"
#
# WHY THIS EXISTS, and why an auth failure is NOT a refusal. `curl -sS` exits 0 on a 401, because
# it did receive a response, so a dead credential used to fall through to the generic "could not
# read the head" refusal - and refuse() exits 0, which systemd grades as a clean run and the
# selfcheck reports as "ok autodeploy: SKIP". Between 2026-09-02T16:33Z and 2026-09-04T12:41Z that
# hid 550 consecutive refusals and a 16-commit production stall, on a five-minute timer that was
# working perfectly the whole time. Nothing went red anywhere.
#
# The same single token feeds covex-alert.sh, so the one channel that would have reported it was
# dead too. That is the trap: an authentication failure disables the deploy AND its own alarm, so
# it must exit NON-ZERO and let systemd's OnFailure raise it. A spooled alert arrives late; a
# refusal that exits 0 never arrives at all.
#
# 404 counts as an access failure on purpose: a PRIVATE repository answers 404, not 403, to a
# credential that cannot see it, so a 404 here means the token lost its grip, never that the
# repository vanished.
credential_verdict() {
  case "$1" in
    200)     echo "OK" ;;
    401)     echo "DIE GitHub rejected the box credential (HTTP 401 Bad credentials): expired, revoked, or regenerated elsewhere. Autodeploy AND alerting both run on this one token, so re-seal it on the box (see OWNER-ACTIONS.md) - deploys are stopped until then" ;;
    403)     echo "DIE GitHub refused the box credential (HTTP 403): it lacks access to this repository, or is rate-limited past usefulness" ;;
    404)     echo "DIE GitHub answered 404 for this repository: a private repository answers 404 to a credential that cannot see it, so this is an access failure, not a missing repository" ;;
    000|'')  echo "REFUSE cannot reach GitHub (no HTTP status came back - network, DNS or TLS)" ;;
    5??)     echo "REFUSE GitHub is returning HTTP $1; that is theirs to fix, not a credential problem" ;;
    *)       echo "REFUSE GitHub answered HTTP $1 when asked for the head of the branch" ;;
  esac
}

# node_verdict <<< "<status json>"  ->  prints "OK" or "REFUSE <reason>"
# Anything it cannot positively read is a REFUSE. "Cannot verify" must never look like "fine":
# a malformed or truncated /status is exactly what a half-dead service returns.
node_verdict() {
  [ -n "$PY" ] || { echo "REFUSE no python interpreter available to read /status"; return 0; }
  "$PY" -c '
import json,sys
raw = sys.stdin.read()
try:
    d = json.loads(raw)
except Exception:
    print("REFUSE /status did not parse as JSON, so this box health is unverified"); raise SystemExit
if not isinstance(d, dict):
    print("REFUSE /status was not an object"); raise SystemExit
if d.get("status") != "ok":
    print("REFUSE /status is %r, not 'ok'" % (d.get("status"),)); raise SystemExit
if d.get("node_connected") is not True:
    print("REFUSE node_connected is %r (payment verification is already degraded)" % (d.get("node_connected"),)); raise SystemExit
ns = d.get("node_sync")
if not isinstance(ns, dict) or "mainnet" not in ns:
    print("REFUSE /status carried no node_sync.mainnet, so sync state is unverified"); raise SystemExit
m = ns["mainnet"]
if not isinstance(m, dict) or "stalled" not in m:
    print("REFUSE node_sync.mainnet has no stalled flag, so sync state is unverified"); raise SystemExit
if m.get("stalled") is not False:
    print("REFUSE the mainnet node tip is frozen (%s); it is still catching up" % (m.get("stall_reason") or "no reason given",)); raise SystemExit
if m.get("connected") is not True:
    print("REFUSE node_sync.mainnet.connected is %r" % (m.get("connected"),)); raise SystemExit
lag = m.get("behind_daa")
if type(lag) is not int or lag != 0:
    print("REFUSE node_sync.mainnet.behind_daa is %r, not the integer zero" % (lag,)); raise SystemExit
print("OK")
' 2>/dev/null || echo "REFUSE could not evaluate /status (the python interpreter failed)"
}

# post_install_verdict <status-json> <full-commit> -> OK or REFUSE <reason>
# The restart is not proven by an HTTP 200 alone. It must serve the exact full commit and the same
# mainnet-health invariants that were required immediately before the restart.
post_install_verdict() {
  local body="$1" expected="$2" running health
  running=$(printf '%s' "$body" | grep -o '"git_commit_full":"[^"]*"' | cut -d'"' -f4)
  [ -n "$running" ] || { echo "REFUSE /status names no git_commit_full after install"; return 0; }
  [ "$running" = "$expected" ] \
    || { echo "REFUSE /status serves '$running', not the full commit '$expected'"; return 0; }
  health=$(printf '%s' "$body" | node_verdict)
  [ "$health" = "OK" ] || { echo "$health"; return 0; }
  echo "OK"
}

# is_quarantined <full-sha> <quarantine-file>  ->  0 if quarantined, 1 if not
# The trailing space in the pattern is load-bearing. Without it a 40-char sha would also match any
# LONGER line beginning with those characters, and more importantly a short sha passed here by
# mistake would match an unrelated full sha that happens to share a prefix, silently pinning the
# deployer on a commit that never failed.
is_quarantined() {
  local sha="$1" file="$2"
  [ -n "$sha" ] || return 1
  [ -f "$file" ] || return 1
  grep -q "^${sha} " "$file" 2>/dev/null
}

# deploy_scope accepts both its original three-argument contract and the current six-argument
# contract:
#   deploy_scope <backend_commit> <site_commit> <wanted_commit>
#   deploy_scope <backend_commit> <site_commit> <site_protocol> <wallet_commit>
#                <wallet_protocol> <wanted_commit>
# -> "none" | "frontend" | "full"
#
# The three-argument form is intentionally retained as an installed-peer compatibility boundary.
# Alerting and autodeploy are refreshed by separate installers, so an older installed selfcheck can
# source a newer autodeployer during that short upgrade window. Removing the old arity turned that
# safe window into `set -u: $4 unbound variable` and blinded the whole box check. The legacy form can
# only assess backend + site, exactly as it did before; the current form additionally proves the
# hosted wallet and browser protocol are coherent.
# What, if anything, this tick must deploy. The 2026-08-10 first live run is why the frontend
# half exists: the freshness check read only the backend's /status commit, so with the backend
# current and the bundle rolled back it said "up to date" and the site stayed stale FOREVER.
# A gap in either half is work to do; only both halves current is "none". Anything unreadable
# counts as a gap, never as current.
deploy_scope() {
  local be fe fp we wp want
  case "$#" in
    3)
      be="$1"; fe="$2"; want="$3"
      if [ -z "$want" ] || [ "$be" != "$want" ]; then
        echo full
      elif [ "$fe" = "$want" ]; then
        echo none
      else
        echo frontend
      fi
      return 0
      ;;
    6)
      be="$1"; fe="$2"; fp="$3"; we="$4"; wp="$5"; want="$6"
      ;;
    *)
      echo invalid
      return 2
      ;;
  esac
  if [ -z "$want" ] || [ "$be" != "$want" ]; then
    echo full
    return
  fi
  if [ "$fe" = "$want" ] && [ "$we" = "$want" ] && [ -n "$fp" ] && [ "$fp" = "$wp" ]; then
    echo none
  else
    echo frontend
  fi
}

# This timer can grade only a single Git identity. A wallet source pin or
# release-set verifier requires the paired workflow in docs/deployment.md.
# Refuse before a build and recheck before mutation. The exit guard must
# never interpret a partial or mixed stamp as a committed release.
legacy_browser_pair() {
  python3 - "$1" "$2" "${3:-}" "${4:-}" <<'PY'
import json
from pathlib import Path
import sys


def unique(entries):
    data = dict(entries)
    if len(data) != len(entries):
        raise ValueError("duplicate key")
    return data


def stamp(directory):
    data = json.loads((Path(directory) / "build-info.json").read_bytes(),
                      object_pairs_hook=unique)
    if not isinstance(data, dict) or "wallet_commit" in data:
        raise ValueError("requires independent wallet verification")
    if data.get("dirty", False) is not False or data.get("release", True) is not True:
        raise ValueError("development build")
    protocol = data.get("protocol_version")
    commit = data.get("commit")
    if (type(protocol) is not int or protocol <= 0 or not isinstance(commit, str)
            or len(commit) not in (8, 40, 64) or any(c not in "0123456789abcdef" for c in commit)):
        raise ValueError("missing identity")
    return commit, protocol


try:
    site, wallet, checkout, expected = sys.argv[1:]
    if checkout:
        release_set = Path(checkout) / "deploy" / "release_set.py"
        if release_set.exists() or release_set.is_symlink():
            sys.exit(1)
    left, right = stamp(site), stamp(wallet)
    if expected and (left != right or left[0] != expected):
        sys.exit(1)
except (ValueError, OSError, RecursionError):
    sys.exit(1)
PY
}

# browser_release_matches <wanted-commit> <site-root> <wallet-root>
# True only when both browser surfaces already expose one exact, protocol-coherent release. The
# exit guard uses this after a signal: if install-frontend completed its atomic root swap just before
# the trap ran, rolling back only the backend would create the skew this deployer exists to prevent.
browser_release_matches() {
  [ -n "$1" ] || return 1
  legacy_browser_pair "$2" "$3" "" "$1"
}


# gate_pass_ok <ls-remote output> <full sha>  ->  0 only if the EXACT annotated
# gate-pass/<sha12> tag is listed and peels to the wanted commit.
# The listing comes from `git ls-remote origin 'refs/tags/gate-pass/*'`, whose lines are
# "<oid><TAB>refs/tags/gate-pass/<name>". An annotated tag adds a peeled "...^{}" line; both the
# tag-object line and that peeled target are mandatory. Exact-match discipline mirrors
# is_quarantined: gate-pass/aaaabbbbcccc must
# NOT be satisfied by gate-pass/aaaabbbbccccdd, a 12-char name must not match a different tag it
# happens to prefix, and an empty sha or empty listing is a NO. "Cannot prove graded" must never
# read as "graded".
# recent_attempts <deploy-log> <cutoff-epoch>  ->  prints how many DEPLOY ATTEMPTS are newer
# than the cutoff.
#
# This exists because the rate limit counted the wrong thing for as long as it has existed, and
# said so in its own comment while doing the opposite. The log records TWO lines per SUCCESSFUL
# deploy, `<ts> <sha> attempt` and then `<ts> <sha> deployed`, and the check counted every line in
# the window. So a limit of 4 actually permitted 2 real deploys an hour, and the third healthy
# merge in an hour was refused with "something is looping" while nothing was looping at all.
# Observed doing exactly that on 2026-09-04: two ordinary deploys, four lines, deploys blocked.
#
# That is the worse half. A throttle being twice as strict as configured is an inconvenience; an
# alarm that cries loop during normal operation is how people learn to ignore alarms.
#
# Counting `attempt` lines only restores what the comment always claimed: a crash loop writes one
# attempt per pass and is throttled exactly as hard as a merge storm, and a run of healthy deploys
# gets the full allowance it was configured to get.
recent_attempts() {
  local log="$1" cutoff="$2"
  [ -f "$log" ] || { echo 0; return 0; }
  awk -v c="$cutoff" '$1+0 > c && $3 == "attempt"' "$log" 2>/dev/null | wc -l | tr -d '[:space:]'
}

#
# THE LISTING IS FED AS A HERE-STRING, NOT THROUGH A PIPE, AND THAT IS THE WHOLE POINT.
# This was `printf '%s\n' "$lsr" | grep -q...` until 2026-09-11, and that form silently
# stops working as the tag list grows:
#
#   grep -q exits the instant it matches. If the match is near the START of the listing,
#   printf is still writing the REST when grep closes the read end, so printf dies of
#   SIGPIPE and exits 141. This script runs under `set -uo pipefail` (line 48), so the
#   pipeline's status becomes 141, gate_pass_ok returns non-zero, and the deployer reports
#   "no gate-pass tag for <sha> yet" for a tag that is demonstrably present.
#
# Observed on the box on 2026-09-11: the listing was 362 lines / 27330 bytes, the wanted
# tag sorted early in it, and the identical grep returned rc=141 with the matching line
# right there in the input. Reproduced deterministically off-box: at 26KB it failed 0/20
# runs, at 148KB it failed 20/20. It is a RACE below the pipe buffer and a certainty above
# it, so it presents as "deploys randomly stop working" and then as "deploys never work".
#
# It gets worse on its own: every landed commit adds a gate-pass tag, so the listing only
# ever grows, and a commit whose sha12 sorts EARLY is the most likely to be refused. The
# refusal costs nothing visible either, because refuse() exits 0 and systemd grades the
# run as success, which is the same silence the credential_verdict comment above was
# written about.
#
# A here-string hands grep a complete input with no second process to kill, so there is no
# pipeline status to poison and no dependence on the listing's size or on where the match
# falls within it.
gate_pass_ok() {
  local lsr="$1" sha="$2"
  [ -n "$sha" ] || return 1
  # `target` is a full object id from ls-remote. Refuse abbreviations and any
  # unexpected characters so a prefix can never satisfy a release proof.
  case "$sha" in
    *[!0-9a-f]*|'') return 1 ;;
  esac
  case "${#sha}" in
    40|64) ;;
    *) return 1 ;;
  esac

  local sha12=${sha:0:12}
  local wanted="refs/tags/gate-pass/${sha12}"
  local oid ref tag_oid="" peeled_oid=""
  while IFS=$'\t' read -r oid ref; do
    case "$ref" in
      "$wanted")     tag_oid="$oid" ;;
      "$wanted^{}") peeled_oid="$oid" ;;
    esac
  done <<< "$lsr"

  # ops/land.ps1 creates an annotated proof record. A lightweight tag can be made without that
  # release contract, so both the tag object and its peeled commit are mandatory.
  [ -n "$tag_oid" ] && [ -n "$peeled_oid" ] || return 1
  [ "$tag_oid" != "$sha" ] || return 1
  [ "$peeled_oid" = "$sha" ]
}

# Sourced by the selftest to get the functions above without running a deploy.
if [ "${COVEX_AUTODEPLOY_LIB_ONLY:-0}" = "1" ]; then
  return 0 2>/dev/null || exit 0
fi

# ---- 0. preconditions --------------------------------------------------------------------------
# The pause control is checked BEFORE the root check on purpose: "disabled" must mean disabled no
# matter who asks, and it makes the switch verifiable without root. An expired structured pause
# resumes automatically because its operator set that deadline explicitly. A malformed or legacy
# zero-byte file fails closed and exits non-zero so it cannot become another silent deploy stall.
if [ -e "$KILL_SWITCH" ]; then
  PAUSE_VERDICT=$(pause_verdict "$KILL_SWITCH" "$(date -u +%s)")
  case "$PAUSE_VERDICT" in
    ACTIVE*)  say "REFUSED: structured pause active: ${PAUSE_VERDICT#ACTIVE }"; exit 0 ;;
    EXPIRED*) say "NOTICE: structured pause expired, deployment may proceed: ${PAUSE_VERDICT#EXPIRED }" ;;
    INVALID*) say "FATAL: invalid pause control at $KILL_SWITCH: ${PAUSE_VERDICT#INVALID }"; exit 2 ;;
    *) say "FATAL: pause control returned an unknown verdict: $PAUSE_VERDICT"; exit 2 ;;
  esac
fi

[ "$(id -u)" -eq 0 ] || die "must run as root (installs a binary and restarts a service)"
mkdir -p "$STATE" || die "cannot create $STATE"
chmod 700 "$STATE" 2>/dev/null

# One at a time. A timer firing while a previous deploy is still in its 60s health wait would run
# two installs against one binary path.
exec 9>"$LOCK" || die "cannot open lock $LOCK"
flock -n 9 || { say "another run is in progress, leaving it alone"; exit 0; }

# ---- 1. the token ------------------------------------------------------------------------------
# Same dual path as covex-alert.sh: a credential systemd already unsealed, else decrypt the sealed
# file ourselves. Never read from the environment, never printed.
TOKEN=""
if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -r "$CREDENTIALS_DIRECTORY/covex_alert_token" ]; then
  TOKEN=$(tr -d '\r\n' < "$CREDENTIALS_DIRECTORY/covex_alert_token")
elif [ -r "$CRED_FILE" ]; then
  TOKEN=$(systemd-creds decrypt --name=covex_alert_token "$CRED_FILE" - 2>/dev/null | tr -d '\r\n')
fi
[ -n "$TOKEN" ] || die "no GitHub token available (looked in \$CREDENTIALS_DIRECTORY and $CRED_FILE)"

gh_api() { curl -sS -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
                   -H "User-Agent: covex-box-autodeploy" "$@"; }

# ---- 2. what should be running, and what is ------------------------------------------------------
# Read the status separately from the body. The old form piped gh_api straight into the sha
# parser, and because curl -sS exits 0 on a 401 the only symptom of a dead credential was an
# empty sha, which then took the generic refusal path and exited 0. See credential_verdict.
HEAD_BODY=$(mktemp)
HEAD_CODE=$(curl -sS -o "$HEAD_BODY" -w '%{http_code}' --max-time 20 \
  -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  -H "User-Agent: covex-box-autodeploy" \
  "https://api.github.com/repos/${SLUG}/commits/${BRANCH}" 2>/dev/null) || HEAD_CODE=000
CRED_VERDICT=$(credential_verdict "$HEAD_CODE")
case "$CRED_VERDICT" in
  OK) : ;;
  DIE*)    rm -f "$HEAD_BODY"; die "${CRED_VERDICT#DIE }" ;;
  REFUSE*) rm -f "$HEAD_BODY"; refuse "${CRED_VERDICT#REFUSE }" ;;
  *) rm -f "$HEAD_BODY"; die "credential_verdict returned an unreadable verdict: $CRED_VERDICT" ;;
esac
HEAD_JSON=$(cat "$HEAD_BODY" 2>/dev/null)
rm -f "$HEAD_BODY"
WANT=$(printf '%s' "$HEAD_JSON" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("sha",""))' 2>/dev/null)
# Kept as defence in depth: a 200 whose body is truncated or reshaped is still a refusal, not a
# deploy. Only the credential paths above are fatal.
case "$WANT" in *[!0-9a-f]*|'') refuse "GitHub answered 200 but the head of ${BRANCH} was not a full object id" ;; esac
case "${#WANT}" in 40|64) : ;; *) refuse "GitHub answered 200 but the head of ${BRANCH} was not a full object id" ;; esac
WANT_SHORT=$(printf '%s' "$WANT" | cut -c1-8)

BODY=$(curl -fsS --max-time 10 "$HEALTH" 2>/dev/null) \
  || refuse "the backend is not answering $HEALTH, so this is an outage to investigate, not a deploy to make"
RUNNING_FULL=$(printf '%s' "$BODY" | grep -o '"git_commit_full":"[^"]*"' | cut -d'"' -f4)
RUNNING_LEGACY=$(printf '%s' "$BODY" | grep -o '"git_commit":"[^"]*"' | cut -d'"' -f4)
RUNNING="${RUNNING_FULL:-$RUNNING_LEGACY}"
[ -n "$RUNNING" ] || refuse "the backend answered but named no git commit identity"

# The bundle's commit, read from the exact file nginx serves. Unreadable = a gap, not current.
FE_RUNNING=$(grep -o '"commit":"[^"]*"' "$SITE_ROOT/build-info.json" 2>/dev/null \
  | cut -d'"' -f4)
FE_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' "$SITE_ROOT/build-info.json" 2>/dev/null \
  | cut -d: -f2)
WALLET_RUNNING=$(grep -o '"commit":"[^"]*"' "$WALLET_ROOT/build-info.json" 2>/dev/null \
  | cut -d'"' -f4)
WALLET_PROTOCOL=$(grep -o '"protocol_version":[0-9]*' "$WALLET_ROOT/build-info.json" 2>/dev/null \
  | cut -d: -f2)

legacy_browser_pair "$SITE_ROOT" "$WALLET_ROOT" \
  || die "single-repository deployment cannot verify this browser release. Use the reviewed paired workflow in docs/deployment.md."

SCOPE=$(deploy_scope "$RUNNING" "$FE_RUNNING" "$FE_PROTOCOL" "$WALLET_RUNNING" "$WALLET_PROTOCOL" "$WANT")
case "$SCOPE" in
  none)
    say "up to date: backend, site, and wallet serve $WANT_SHORT at protocol $FE_PROTOCOL, the head of ${BRANCH}"
    record PASS "up to date at $WANT_SHORT"
    exit 0
    ;;
  frontend)
    say "backend is current at $RUNNING; browser release is behind or skewed: site=${FE_RUNNING:-unreadable}/p${FE_PROTOCOL:-?} wallet=${WALLET_RUNNING:-unreadable}/p${WALLET_PROTOCOL:-?}, target=$WANT_SHORT"
    ;;
  *)
    say "production backend=$RUNNING site=${FE_RUNNING:-unreadable}/p${FE_PROTOCOL:-?} wallet=${WALLET_RUNNING:-unreadable}/p${WALLET_PROTOCOL:-?}; ${BRANCH} is at $WANT_SHORT"
    ;;
esac

# ---- 3. has this exact commit already failed here? -----------------------------------------------
# Checked BEFORE the health guards so a quarantined commit does not have to wait for a healthy box
# to be refused, and so the quarantine reason is what gets reported.
if is_quarantined "$WANT" "$QUARANTINE"; then
  refuse "commit $WANT_SHORT is quarantined: $(grep "^${WANT} " "$QUARANTINE" | head -1 | cut -d' ' -f2-)"
fi

# ---- 4. guards: never deploy onto a box that is already unwell -----------------------------------
# The node link is the fault that looks like nothing from outside. If it is down or frozen, payment
# verification is already degraded; restarting the backend now would make one incident into two and
# would also make the rollback health check unreliable, because it asks the same endpoint.
NODE=$(printf '%s' "$BODY" | node_verdict)
case "$NODE" in
  OK) : ;;
  *)  refuse "${NODE#REFUSE }" ;;
esac

for u in covex-backup covex-backup-encrypt covex-restore-drill covex-offsite; do
  st=$(systemctl show "$u.service" -p ActiveState --value 2>/dev/null)
  case "$st" in
    active|activating|reloading) refuse "$u.service is running; a restart mid-backup can leave a torn archive" ;;
  esac
done

for u in postgresql@18-main nginx covex-kaspad; do
  systemctl is-active --quiet "$u.service" || refuse "$u.service is not active; fix the box before deploying to it"
done

FREE_GB=$(df -BG --output=avail / 2>/dev/null | tail -1 | tr -dc '0-9')
[ -n "$FREE_GB" ] || refuse "could not measure free disk on /"
[ "$FREE_GB" -ge "$MIN_FREE_GB" ] || refuse "only ${FREE_GB}G free on / (need ${MIN_FREE_GB}G to stage a binary safely)"

# ---- 5. rate limit -------------------------------------------------------------------------------
# Counts ATTEMPTS, not successes, so a crash loop is throttled just as hard as a merge storm.
if [ -f "$DEPLOY_LOG" ]; then
  CUTOFF=$(( $(date -u +%s) - 3600 ))
  RECENT=$(recent_attempts "$DEPLOY_LOG" "$CUTOFF")
  [ "$RECENT" -lt "$MAX_PER_HOUR" ] \
    || refuse "$RECENT deploy attempts in the last hour (limit $MAX_PER_HOUR); something is looping"
fi

# ---- 6. proof the commit was graded --------------------------------------------------------------
# The annotated tag gate-pass/<sha12> is pushed by ops/land.ps1 only after the FULL local gate
# exited 0 on exactly this tree. git-over-https with the same token; one listing carries every
# gate-pass tag and the pure function does the exact matching.
GIT_URL="https://github.com/${SLUG}.git"
# git-over-https on github.com authenticates with BASIC (base64 of "x-access-token:<token>"),
# NOT the Bearer scheme api.github.com accepts. Proven on this box 2026-08-10: with Bearer the
# git endpoint answers 401 and prompts for a username; with Basic it works. Same process-table
# exposure shape as the curl -H calls above; the token still never touches a file or the
# environment of a child.
GIT_B64=$(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)
git_authed() { git -c "http.extraHeader=Authorization: Basic $GIT_B64" "$@"; }

LSR=$(git_authed ls-remote "$GIT_URL" "refs/tags/gate-pass/*" 2>/dev/null) \
  || refuse "could not list gate-pass tags (network, or can the token read contents?)"
# Not an error and not an alert: the commit merged a minute ago and its gate/land is still
# running. The next tick will find the tag. Only the deploy-freshness alarm escalates a lasting gap.
gate_pass_ok "$LSR" "$WANT" \
  || refuse "no gate-pass tag for $WANT_SHORT yet (the local gate has not gone green on it)"
say "gate-pass tag present for $WANT_SHORT: the full local gate proved this exact tree"

# ---- 6b. the source at exactly that commit -------------------------------------------------------
# A persistent checkout, so the cargo target cache survives between ticks and a deploy build is
# incremental rather than 20 minutes of cold compile next to the money path.
[ -n "$BUILD_DIR" ] || BUILD_DIR="$STATE/build"
SRC="$BUILD_DIR/repo"
mkdir -p "$BUILD_DIR" || die "cannot create $BUILD_DIR"
if [ ! -d "$SRC/.git" ]; then
  say "first run: cloning the repository (no checkout yet)"
  git_authed clone --no-checkout "$GIT_URL" "$SRC" 2>/dev/null || refuse "clone failed"
fi
( cd "$SRC" \
  && git_authed fetch --tags origin "$BRANCH" 2>/dev/null \
  && git checkout --force --detach "$WANT" 2>/dev/null \
  && git clean -fd -e backend/target -e frontend/node_modules >/dev/null 2>&1 \
) || refuse "could not check out $WANT_SHORT in $SRC"
AT=$(git -C "$SRC" rev-parse HEAD 2>/dev/null)
[ "$AT" = "$WANT" ] || refuse "checkout landed on '$AT', not $WANT; refusing to build the wrong tree"

legacy_browser_pair "$SITE_ROOT" "$WALLET_ROOT" "$SRC" \
  || die "single-repository deployment cannot verify this browser release. Use the reviewed paired workflow in docs/deployment.md."

# ---- 6c. build the backend from the proven source ------------------------------------------------
# nice/ionice: kaspad, Postgres and the payment verifier own this box; the build takes the leftovers.
# --locked: the dependency graph is exactly the committed Cargo.lock or the build refuses.
# A build failure quarantines the commit: source that was green on the gate machine but does not
# build here is a real difference someone must look at, not something to retry every five minutes.
BUILD_LOG="$STATE/last-build.log"
mkdir -p "$STATE/cargo" || die "cannot create $STATE/cargo"
BIN=""
EXPECTED_SHA=""
if [ "$SCOPE" = "frontend" ]; then
  say "backend already serves $WANT_SHORT; skipping the backend build and install this tick"
else
say "building backend at $WANT_SHORT (log: $BUILD_LOG)"
if ! ( cd "$SRC/backend" && \
       env HOME="$STATE" RUSTUP_HOME="$RUSTUP_HOME_DIR" CARGO_HOME="$STATE/cargo" GIT_COMMIT="$WANT" \
           PATH="$RUST_TC_BIN:$PATH" \
           nice -n 19 ionice -c 3 "$RUST_TC_BIN/cargo" build --release --locked -j "$BUILD_JOBS" \
           >"$BUILD_LOG" 2>&1 ); then
  printf '%s %s backend build failed, see last-build.log\n' "$WANT" "$(stamp)" >> "$QUARANTINE"
  say "QUARANTINED $WANT_SHORT: backend build failed; tail of $BUILD_LOG follows"
  tail -30 "$BUILD_LOG"
  record FAIL "backend build of $WANT_SHORT failed, quarantined"
  exit 1
fi
BIN="$SRC/backend/target/release/covex-backend"
[ -f "$BIN" ] || die "build reported success but $BIN does not exist"
EXPECTED_SHA=$(sha256sum "$BIN" | cut -d' ' -f1)
say "backend built: sha256 $EXPECTED_SHA ($(wc -c < "$BIN") bytes)"
fi

# ---- 6d. build the frontend bundle from the same source ------------------------------------------
# Same commit, same discipline. COVEX_COMMIT_SHA stamps dist/build-info.json, which
# install-frontend.sh cross-checks against the commit it is told to deploy, and the freshness
# watchdog reads off the live origin. Built BEFORE either install runs, so a build failure
# changes nothing in production.
# THE WEB WALLET SHIPS IN THIS BUNDLE TOO (build:webwallet, copied to dist/_wallet).
# It has to, and the reason is worth stating plainly: wallet.covex.studio is where the site
# sends every user who connects the hosted Covex Wallet, and the two halves speak one
# postMessage protocol. If the wallet lagged the site by even one deploy, the site would open a
# wallet that does not answer the protocol it is being spoken to, and the failure would look
# like "connect is broken" rather than "one of two artifacts is stale". Building it here, from
# the same commit, makes that skew impossible rather than merely unlikely. It costs one extra
# rolldown pass over a few hundred KB.
say "building frontend bundle at $WANT_SHORT (log appended to $BUILD_LOG)"
if ! ( cd "$SRC/frontend" && \
       env HOME="$STATE" npm_config_cache="$STATE/npm-cache" COVEX_COMMIT_SHA="$WANT" \
           nice -n 19 ionice -c 3 sh -c 'npm ci --no-audit --no-fund && npm run build && npm run build:webwallet && rm -rf dist/_wallet && cp -r ../wallet/web/dist dist/_wallet' \
           >>"$BUILD_LOG" 2>&1 ); then
  printf '%s %s frontend build failed, see last-build.log\n' "$WANT" "$(stamp)" >> "$QUARANTINE"
  say "QUARANTINED $WANT_SHORT: frontend build failed; tail of $BUILD_LOG follows"
  tail -30 "$BUILD_LOG"
  record FAIL "frontend build of $WANT_SHORT failed, quarantined"
  exit 1
fi
WORK=$(mktemp -d) || die "mktemp -d failed"
trap 'rm -rf "$WORK"' EXIT
BUNDLE="$WORK/covex-frontend-${WANT_SHORT}.tar.gz"
( cd "$SRC/frontend/dist" && tar -czf "$BUNDLE" . ) || die "could not pack the frontend bundle"
BUNDLE_SHA=$(sha256sum "$BUNDLE" | cut -d' ' -f1)
say "frontend bundle built: sha256 $BUNDLE_SHA ($(wc -c < "$BUNDLE") bytes)"

# ---- 7. the installers that belong with that commit ----------------------------------------------
# Taken from the CHECKOUT AT $WANT (verified by rev-parse above), never a stale copy on this box.
# /srv/covex/app was found on 2026-08-08 sitting at e9856794 with no deploy/ directory at all,
# which is exactly the stale-copy failure this avoids: the deploy procedure that runs is always
# the reviewed one that shipped with the code being deployed.
INSTALLER="$SRC/deploy/install-binary.sh"
[ -f "$INSTALLER" ] || refuse "the checkout at $WANT_SHORT carries no deploy/install-binary.sh"
FE_INSTALLER="$SRC/deploy/install-frontend.sh"
[ -f "$FE_INSTALLER" ] || refuse "the checkout at $WANT_SHORT carries no deploy/install-frontend.sh"
WALLET_PUBLISHER="$SRC/deploy/publish-wallet.sh"
[ -f "$WALLET_PUBLISHER" ] || refuse "the checkout at $WANT_SHORT carries no deploy/publish-wallet.sh"
# THE NGINX SITE CONFIG SHIPS WITH THE COMMIT TOO, and until 2026-08-14 it did not.
# install-frontend.sh reads it from $COVEX_SITE_CONF, defaulting to /tmp/covex-nginx-site.conf -
# the path deploy/ship-frontend.sh scp's it to on the MANUAL path. This script never set the
# variable and never wrote that file, so every autodeploy took the installer's other branch,
# "no site config supplied; keeping the one already installed", and silently left whatever
# nginx config the last manual ship had put on the box. Verified on the box the same day:
# /tmp/covex-nginx-site.conf did not exist, so the edge config had not been updated by a
# deploy since the 2026-08-09 cutover, and a reviewed, merged, gate-passed change to
# deploy/nginx-covex-site.conf would have reached production never.
#
# That is exactly the stale-copy failure the comment at the top of this section says this
# section exists to avoid, one file over from where it was being avoided. Pointing it at the
# verified checkout closes it: the config that serves is the one that shipped with the code.
# The `|| refuse` matches the two installers above - a checkout missing it is a broken
# checkout, not a reason to deploy with a config nobody reviewed.
FE_SITE_CONF="$SRC/deploy/nginx-covex-site.conf"
[ -f "$FE_SITE_CONF" ] || refuse "the checkout at $WANT_SHORT carries no deploy/nginx-covex-site.conf"
say "installers and the nginx site config taken from the checkout at $WANT_SHORT"

# Prove every artifact and every target before restarting the backend. A browser release that
# cannot activate must never leave a new money service paired with old browser code.
DISCOVERED_WALLET_ROOT=$(COVEX_WALLET_ROOT= bash "$WALLET_PUBLISHER" --print-target "$SRC/wallet/web/dist" 2>/dev/null || true)
[ "$DISCOVERED_WALLET_ROOT" = "$WALLET_ROOT" ] \
  || refuse "nginx wallet root '${DISCOVERED_WALLET_ROOT:-unreadable}' does not match configured COVEX_WALLET_ROOT '$WALLET_ROOT'"

if [ "$SCOPE" != "frontend" ]; then
  say "preflight: proving backend binary before any production mutation"
  COVEX_DEPLOY_CHECK_ONLY=1 bash "$INSTALLER" "$BIN" "$EXPECTED_SHA" "$WANT"
  be_preflight_rc=$?
  [ "$be_preflight_rc" -eq 0 ] || {
    record FAIL "preflight: backend $WANT_SHORT is not installable (exit $be_preflight_rc)"
    exit 1
  }
fi

say "preflight: proving site, wallet, protocol, nginx config, and atomic roots before mutation"
COVEX_DEPLOY_CHECK_ONLY=1 COVEX_SITE_CONF="$FE_SITE_CONF" COVEX_BACKEND_HEALTH="$HEALTH" \
  bash "$FE_INSTALLER" "$BUNDLE" "$BUNDLE_SHA" "$WANT" 2>&1 | tee "$STATE/last-frontend-preflight.log"
fe_preflight_rc=${PIPESTATUS[0]}
[ "$fe_preflight_rc" -eq 0 ] || {
  record FAIL "preflight: browser release $WANT_SHORT is not installable (exit $fe_preflight_rc)"
  exit 1
}

if [ "$DRY_RUN" = "1" ]; then
  say "DRY RUN PASS: backend (when required), site, wallet, protocol, and nginx preflights passed; changing nothing."
  record PASS "dry run: complete release $WANT_SHORT is installable"
  exit 0
fi

# A build can take long enough for the world around it to change. Re-run every guard that protects
# a production mutation at the last possible point, after all builds and before either installer.
# The main ref is also re-read so a superseded build never restarts the money service.
if [ -e "$KILL_SWITCH" ]; then
  MUTATION_PAUSE=$(pause_verdict "$KILL_SWITCH" "$(date -u +%s)")
  case "$MUTATION_PAUSE" in
    ACTIVE*)  refuse "deployment was paused while this build ran: ${MUTATION_PAUSE#ACTIVE }" ;;
    EXPIRED*) say "NOTICE: structured pause expired before mutation: ${MUTATION_PAUSE#EXPIRED }" ;;
    INVALID*) die "invalid pause control appeared while this build ran: ${MUTATION_PAUSE#INVALID }" ;;
    *) die "pause control returned an unknown pre-mutation verdict: $MUTATION_PAUSE" ;;
  esac
fi

LATEST=$(git_authed ls-remote "$GIT_URL" "refs/heads/$BRANCH" 2>/dev/null | cut -f1)
[ "$LATEST" = "$WANT" ] \
  || refuse "${BRANCH} moved from $WANT_SHORT to ${LATEST:-unreadable} while this build ran; discard this build and grade the new head"

MUTATION_BODY=$(curl -fsS --max-time 10 "$HEALTH" 2>/dev/null) \
  || refuse "the backend stopped answering while this build ran; refusing to mutate production"
MUTATION_NODE=$(printf '%s' "$MUTATION_BODY" | node_verdict)
[ "$MUTATION_NODE" = "OK" ] \
  || refuse "mainnet health changed while this build ran: ${MUTATION_NODE#REFUSE }"

for u in covex-backup covex-backup-encrypt covex-restore-drill covex-offsite; do
  st=$(systemctl show "$u.service" -p ActiveState --value 2>/dev/null)
  case "$st" in
    active|activating|reloading) refuse "$u.service started while this build ran; refusing a mid-backup mutation" ;;
  esac
done
for u in postgresql@18-main nginx covex-kaspad; do
  systemctl is-active --quiet "$u.service" \
    || refuse "$u.service became inactive while this build ran; fix the box before deploying"
done

legacy_browser_pair "$SITE_ROOT" "$WALLET_ROOT" "$SRC" \
  || die "single-repository deployment cannot verify this browser release. Use the reviewed paired workflow in docs/deployment.md."

BACKEND_CHANGED=0
coordinated_backend_rollback() {
  [ "$BACKEND_CHANGED" -eq 1 ] || return 0
  say "coordinated rollback: restoring the exact backend that preceded $WANT_SHORT"
  bash "$INSTALLER" --rollback-prev "$WANT" 2>&1 | tee "$STATE/last-coordinated-backend-rollback.log"
  local rollback_rc=${PIPESTATUS[0]}
  if [ "$rollback_rc" -eq 0 ]; then
    BACKEND_CHANGED=0
    say "coordinated rollback: previous backend identity and mainnet health verified"
    return 0
  fi
  say "coordinated rollback FAILED (exit $rollback_rc) - MANUAL INTERVENTION"
  return 1
}

release_exit_guard() {
  local original_rc=$?
  trap - EXIT INT TERM
  if [ "$BACKEND_CHANGED" -eq 1 ]; then
    if browser_release_matches "$WANT" "$SITE_ROOT" "$WALLET_ROOT"; then
      BACKEND_CHANGED=0
      say "exit guard: site and wallet already serve $WANT_SHORT together; preserving the matching backend"
    else
      coordinated_backend_rollback || original_rc=1
    fi
  fi
  [ "$original_rc" -ne 0 ] || original_rc=1
  exit "$original_rc"
}

# ---- 8. install the backend (skipped when it already serves the wanted commit) -------------------
printf '%s %s attempt\n' "$(date -u +%s)" "$WANT_SHORT" >> "$DEPLOY_LOG"
if [ "$SCOPE" != "frontend" ]; then
say "installing $WANT_SHORT (the service restarts; the installer rolls back if it is not healthy)"

LOG="$STATE/last-install.log"
bash "$INSTALLER" "$BIN" "$EXPECTED_SHA" "$WANT" 2>&1 | tee "$LOG"
rc=${PIPESTATUS[0]}

if [ "$rc" -ne 0 ]; then
  # QUARANTINE. The installer may have proved a healthy rollback, or it may have reached a state
  # that explicitly requires manual intervention. Never turn the latter into a reassuring claim.
  INSTALL_STATUS="${COVEX_DEPLOY_BIN_DIR:-/srv/covex/bin}/last-deploy.txt"
  INSTALL_VERDICT=$(tail -1 "$INSTALL_STATUS" 2>/dev/null | tr -d '\r\n' | cut -c1-500)
  case "$INSTALL_VERDICT" in
    *"ROLLED BACK"*"service healthy"*)
      LIVE_OUTCOME="healthy rollback proven: $INSTALL_VERDICT"
      ;;
    *)
      LIVE_OUTCOME="live state unverified; installer verdict: ${INSTALL_VERDICT:-missing}"
      ;;
  esac
  printf '%s %s install failed (exit %s): %s\n' \
    "$WANT" "$(stamp)" "$rc" "$LIVE_OUTCOME" >> "$QUARANTINE"
  say "QUARANTINED $WANT_SHORT; it will not be retried until an operator clears it"
  record FAIL "install of $WANT_SHORT failed (exit $rc), quarantined; $LIVE_OUTCOME"
  # No alerter is called from here on purpose. Exiting non-zero makes systemd fire this unit's
  # OnFailure=covex-alert@%n.service, which is the same path every other unit on this box uses and
  # the only one that has been proven to deliver. covex-alert.sh attaches the last 60 journal lines,
  # and the installer output above was tee'd to stdout, so the whole rollback is in the issue body
  # without inventing a second reporting channel that nobody would test.
  exit 1
fi
BACKEND_CHANGED=1
trap release_exit_guard EXIT INT TERM

# ---- 9. confirm from outside the process ---------------------------------------------------------
sleep 2
POST_BODY=$(curl -fsS --max-time 10 "$HEALTH" 2>/dev/null) || POST_BODY=""
POST_VERDICT=$(post_install_verdict "$POST_BODY" "$WANT")
if [ "$POST_VERDICT" != "OK" ]; then
  if coordinated_backend_rollback; then
    ROLLBACK_OUTCOME="previous backend restored and verified"
  else
    ROLLBACK_OUTCOME="backend rollback failed - MANUAL INTERVENTION"
  fi
  printf '%s %s installer reported success but post-install health failed: %s\n' \
    "$WANT" "$(stamp)" "$POST_VERDICT" >> "$QUARANTINE"
  record FAIL "installer said OK but post-install health failed: $POST_VERDICT; $ROLLBACK_OUTCOME; quarantined"
  say "QUARANTINED $WANT_SHORT: post-install mainnet health is not safe: $POST_VERDICT; $ROLLBACK_OUTCOME"
  exit 1
fi
fi # SCOPE != frontend

# ---- 10. the frontend bundle, from the same commit ------------------------------------------------
# Backend first (the API the bundle talks to), then the bundle. install-frontend.sh stages the
# release, swaps a symlink atomically, proves the origin serves it with every header intact, and
# puts the previous release back if it does not - so a failure here leaves the site on the
# previous bundle while the backend runs the new commit, which is the same brief skew every
# backend-only deploy produced before the bundle moved on-box. That state is alertable (exit 1
# fires OnFailure), not silent.
say "installing the frontend bundle for $WANT_SHORT"
COVEX_SITE_CONF="$FE_SITE_CONF" \
  COVEX_BACKEND_HEALTH="$HEALTH" bash "$FE_INSTALLER" "$BUNDLE" "$BUNDLE_SHA" "$WANT" 2>&1 | tee "$STATE/last-frontend-install.log"
fe_rc=${PIPESTATUS[0]}
if [ "$fe_rc" -ne 0 ]; then
  if browser_release_matches "$WANT" "$SITE_ROOT" "$WALLET_ROOT"; then
    BACKEND_CHANGED=0
    ROLLBACK_OUTCOME="site and wallet already serve the wanted release; matching backend preserved, manual review required"
  elif coordinated_backend_rollback; then
    ROLLBACK_OUTCOME="site and wallet rolled back by their installer; previous backend restored and verified"
  else
    ROLLBACK_OUTCOME="site/wallet installer failed and backend rollback failed - MANUAL INTERVENTION"
  fi
  printf '%s %s browser release install failed: %s\n' "$WANT" "$(stamp)" "$ROLLBACK_OUTCOME" >> "$QUARANTINE"
  record FAIL "$WANT_SHORT browser release failed; $ROLLBACK_OUTCOME; quarantined"
  say "QUARANTINED $WANT_SHORT: $ROLLBACK_OUTCOME"
  exit 1
fi

BACKEND_CHANGED=0
trap - EXIT INT TERM
printf '%s %s deployed\n' "$(date -u +%s)" "$WANT_SHORT" >> "$DEPLOY_LOG"
record PASS "deployed $WANT_SHORT (backend + site + wallet, one protocol)"
say "DEPLOYED: production is now serving $WANT_SHORT on backend, site, and wallet"

# The tracked "[ops] a backend deploy is pending" issue is RETIRED, and nothing is closed from
# here. Its raiser (the hosted-CI workflow deploy-backend.yml) was deleted with hosted CI on
# 2026-08-10, so nothing opens that title any more and there is nothing to clear. The duty it
# carried - making merged-but-not-serving visible - now lives in two places on this box: the
# verdict this script writes to last-run.txt on every tick, and the deploy-freshness check in
# covex-selfcheck.sh, which reads that file plus /status plus build-info.json every 30 minutes
# and escalates a lasting gap through OnFailure=covex-alert@, the one delivery path this box has
# proven. Adding a GitHub write here would mean testing a second reporting channel for no new
# information. If an issue under the old title is still open on the tracker, close it by hand;
# scripts/ops-issue.sh clear does it in one command.
exit 0
