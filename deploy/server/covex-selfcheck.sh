#!/bin/bash
# Read every status signal this box already produces, and FAIL LOUDLY if any of them is stale,
# missing, or says FAIL.
#
# Why this exists: the backup, encrypt and restore-drill scripts all end by writing a verdict to
# /var/backups/covex/last-*.txt. Those files are correct and nobody reads them. Worse, the failure
# mode that matters most is not "a file says FAIL" - it is "a file stopped being written at all",
# which looks identical to a healthy system unless something checks the clock. That is what the
# freshness thresholds below are for.
#
# Two things here are graded on a CALENDAR rather than on a verdict, because for those the
# healthy state and the about-to-be-dead state look identical right up to the moment they are
# not: the TLS certificate, and the GitHub credential that alerting and the auto-deployer share.
# Both are checked against a 21 day floor. The credential is the sharper of the two, because
# nothing downstream degrades gracefully: the day it lapses this box stops shipping and loses
# every way it had of saying so, and both happen with no warning at all unless something reads
# the deadline in advance. That token going quiet is not hypothetical - it happened for two
# days from 2026-09-02, described at the check itself - and a token that simply runs out has
# exactly the same shape as one that was revoked, except that this one is on a known date.
#
# This script is deliberately dumb about delivery: it just exits non-zero. The unit that runs it
# carries OnFailure=covex-alert@%n.service, so failing IS reporting. Everything printed here ends
# up in the journal, and the alert body is built from that journal - so the reason travels with
# the alarm.
#
# Exit codes: 0 everything checked and healthy, 1 at least one check FAILED,
#             2 could not check (a check that inspected nothing must never report success).
set -uo pipefail

# Overridable ONLY so the checks themselves can be falsified against a fixture directory before
# anyone trusts them (see ALERTING.md, "Proving the gate can fail"). The service unit sets none of
# these, so production always uses the real paths below.
BACKUPS=${COVEX_SELFCHECK_BACKUPS:-/var/backups/covex}
STATE=${COVEX_SELFCHECK_STATE:-/var/lib/covex-alert}
CERT=${COVEX_SELFCHECK_CERT:-/etc/letsencrypt/live/api.covex.studio/fullchain.pem}
HEALTH=${COVEX_SELFCHECK_HEALTH:-http://127.0.0.1:3006/status}

FAILED=0; CHECKED=0; WARNED=0; UNVERIFIED=0
now=$(date -u +%s)

ok()   { CHECKED=$((CHECKED+1)); echo "ok    $*"; }
bad()  { CHECKED=$((CHECKED+1)); FAILED=$((FAILED+1)); echo "FAIL  $*"; }
warn() { CHECKED=$((CHECKED+1)); WARNED=$((WARNED+1)); echo "warn  $*"; }
# A check that could not look at anything is NOT a pass. It is the more alarming outcome of the
# two, because a failure tells you the box is wrong while this tells you the guard is blind - and
# a blind guard manufactures confidence. It gets its own verdict and its own exit code (2).
cant() { CHECKED=$((CHECKED+1)); UNVERIFIED=$((UNVERIFIED+1)); echo "CANNOT VERIFY  $*"; }

# --- status files ------------------------------------------------------------------------------
# A status file has to satisfy BOTH conditions: it says PASS *and* it is recent. Checking only the
# contents passes forever after the timer dies; checking only the mtime passes a fresh FAIL.
#
# The optional 4th argument is the unit that WRITES the file, and it exists because of a real false
# alarm on 2026-08-05. The backup scripts deliberately write a pessimistic
# "FAIL ... run started but did not complete" line BEFORE they start work, so that a power loss or
# a SIGKILL cannot leave a stale PASS behind. That is correct. But it means that for the seconds
# the backup is running, its status file honestly says FAIL - and a self-check that happens to run
# in that window reports a failure that is not one. The hourly backup and this check both land near
# the top of the hour, so it would have fired most hours, and an alarm that cries wolf every hour
# is how alerting gets switched off.
#
# So: while the owning unit is actually running, the verdict is pending and not judged. A run that
# stays "in progress" longer than MAX_INPROGRESS_MIN is treated as a failure instead - which is a
# check the old code did not have at all: a hung backup used to look exactly like a healthy one.
MAX_INPROGRESS_MIN=${MAX_INPROGRESS_MIN:-30}
check_status_file() {  # <path> <max_age_hours> <label> [writing-unit]
  local f="$1" maxh="$2" label="$3" unit="${4:-}" age_h first state since mins
  if [ -n "$unit" ]; then
    state=$(systemctl is-active "$unit" 2>/dev/null)
    if [ "$state" = "activating" ] || [ "$state" = "active" ]; then
      since=$(systemctl show -p InactiveExitTimestamp --value "$unit" 2>/dev/null)
      mins=0
      [ -n "$since" ] && mins=$(( ( now - $(date -d "$since" +%s 2>/dev/null || echo "$now") ) / 60 ))
      if [ "$mins" -le "$MAX_INPROGRESS_MIN" ]; then
        ok "$label: $unit is running right now (${mins}m) - verdict pending, not judged this cycle"
        return
      fi
      bad "$label: $unit has been running for ${mins}m (limit ${MAX_INPROGRESS_MIN}m) - the run is stuck"
      return
    fi
  fi
  if [ ! -f "$f" ]; then bad "$label: $f does not exist"; return; fi
  age_h=$(( (now - $(stat -c %Y "$f")) / 3600 ))
  first=$(head -1 "$f" 2>/dev/null)
  if [ "$age_h" -gt "$maxh" ]; then
    bad "$label: last written ${age_h}h ago (limit ${maxh}h) - the timer has stopped. Content: ${first:0:120}"
  elif [ "${first%% *}" != "PASS" ]; then
    bad "$label: not PASS -> ${first:0:160}"
  else
    ok "$label: PASS, ${age_h}h old (limit ${maxh}h)"
  fi
}

# covex-backup.timer is daily ~03:2x; 30h gives one missed run of slack before shouting.
check_status_file "$BACKUPS/last-backup.txt"        30  "nightly dump"     covex-backup.service
# covex-backup-encrypt.timer is daily 06:00.
check_status_file "$BACKUPS/last-encrypt.txt"       30  "encrypt-at-rest"  covex-backup-encrypt.service
# covex-restore-drill.timer is Sunday 04:10; 9d allows one skipped Sunday, not two.
check_status_file "$BACKUPS/last-restore-drill.txt" 216 "restore drill"    covex-restore-drill.service

# Off-box copy. This used to be a warning rather than a failure, because the offsite leg did not
# exist yet and an alarm that can never be cleared gets muted by the person it is for - and then
# the real ones are muted with it. That reason has expired: covex-offsite.timer is enabled and
# active, it runs at 06:30 and 18:30, and it has been writing last-offsite.txt since 2026-08-05.
#
# Leaving it a warning now would mean a MISSING file reads as healthy forever. Falsified on the
# box on 2026-08-05: against a fixture, an aged last-offsite.txt correctly failed, but a DELETED
# one produced "warn ... covex selfcheck PASS, exit 0". Staleness was caught, deletion was not,
# and deletion is the shape a script that quietly stopped writing takes.
#
# The owning unit is passed for the same reason as the three checks above: covex-offsite.sh writes
# a pessimistic "FAIL ... run started but did not complete" line BEFORE it starts work, so a check
# landing mid-run reads a FAIL that is not one. The two schedules do not normally collide, but both
# timers carry Persistent=true, so a reboot fires both catch-up runs at the same moment - which is
# exactly when they would.
check_status_file "$BACKUPS/last-offsite.txt" 30 "offsite copy" covex-offsite.service

# --- units and timers --------------------------------------------------------------------------
for u in covex-backend.service covex-kaspad.service postgresql@18-main.service nginx.service; do
  s=$(systemctl is-active "$u" 2>/dev/null)
  [ "$s" = "active" ] && ok "unit $u is $s" || bad "unit $u is $s (expected active)"
done
# covex-offsite.timer belongs here too: a stopped timer is the reason a status file goes stale, and
# the offsite one was the only backup timer nothing watched. Without it, a disabled offsite timer
# stayed invisible for the 30h it takes last-offsite.txt to age out.
for t in covex-backup.timer covex-backup-encrypt.timer covex-restore-drill.timer covex-offsite.timer; do
  s=$(systemctl is-active "$t" 2>/dev/null)
  [ "$s" = "active" ] && ok "timer $t is $s" || bad "timer $t is $s (expected active)"
done

# Anything at all in the failed list, including units this script does not know about.
f=$(systemctl list-units --state=failed --no-legend --plain 2>/dev/null | awk '{print $1}' | tr '\n' ' ')
[ -z "$(echo "$f" | tr -d ' ')" ] && ok "no failed units" || bad "failed units present: $f"

# --- TLS ---------------------------------------------------------------------------------------
# certbot.timer renews at 30 days left. Alerting at 21 means we hear about it only once renewal
# has actually been failing for over a week - late enough not to be noise, early enough to fix.
if [ -r "$CERT" ]; then
  end=$(openssl x509 -in "$CERT" -noout -enddate 2>/dev/null | cut -d= -f2)
  if [ -n "$end" ]; then
    days=$(( ( $(date -d "$end" +%s) - now ) / 86400 ))
    [ "$days" -gt 21 ] && ok "TLS api.covex.studio: ${days}d left" || bad "TLS api.covex.studio expires in ${days}d - renewal is not working"
  else bad "TLS: could not parse the certificate at $CERT"; fi
else bad "TLS: cannot read $CERT"; fi

# --- the money path ----------------------------------------------------------------------------
# This is the check that would have caught 2026-08-04, when the backend served the site normally
# for hours with no node connection, so nothing could be verified on chain. "Returns 200" is not
# health; the invariants inside the body are.
#
# The fixture hook reads the body from a file instead of the live endpoint. Same contract as
# BACKUPS/CERT/HEALTH above: it exists so this check AND the deploy-freshness check below (which
# reads the same body) can be falsified before anyone trusts them; the unit sets none of these.
if [ -n "${COVEX_SELFCHECK_STATUS_FIXTURE:-}" ]; then
  body=$(cat "$COVEX_SELFCHECK_STATUS_FIXTURE" 2>/dev/null)
  HEALTH="fixture $COVEX_SELFCHECK_STATUS_FIXTURE"
else
  body=$(curl -s --max-time 10 "$HEALTH" 2>/dev/null)
fi
if [ -z "$body" ]; then
  bad "health: $HEALTH returned nothing"
else
  # The response is passed as argv, NOT on stdin. `python3 - <<PY` reads the PROGRAM from stdin,
  # so a heredoc there silently consumes the very JSON it is meant to inspect and every run
  # reports a parse error. (It failed closed rather than falsely passing, but a check that can
  # only ever say FAIL is no more use than one that can only ever say PASS.)
  verdict=$(python3 -c '
import json,sys
try: d=json.loads(sys.argv[1])
except Exception as e:
    print("PARSE %s"%e); raise SystemExit
p=[]
if d.get("status")!="ok":               p.append("status=%r"%d.get("status"))
if d.get("node_connected") is not True: p.append("node_connected=%r"%d.get("node_connected"))
ns=(d.get("node_sync") or {}).get("mainnet") or {}
if ns.get("connected") is False:        p.append("mainnet node disconnected: %s"%ns.get("last_error"))
print("BAD "+"; ".join(p) if p else "GOOD")
' "$body" 2>/dev/null)
  case "$verdict" in
    GOOD)  ok "health: status ok, node connected" ;;
    BAD*)  bad "health: ${verdict#BAD }" ;;
    *)     bad "health: could not parse $HEALTH response ($verdict)" ;;
  esac
fi

# --- is a frozen tip a stall, or a sync? --------------------------------------------------------
# `stalled` USED TO BE JUDGED IN THE BLOCK ABOVE, and it was wrong.
#
# A Kaspa node doing an initial block download has a tip that does not advance, for hours. /status
# reports that honestly as stalled=true, stall_reason=node_tip_frozen - and it is not an outage. On
# 2026-08-08, with the node legitimately at 65% of an IBD after an unclean stop, the line that used
# to be here said `BAD mainnet stalled: node_tip_frozen` on every run, once every thirty minutes,
# and raised a tracked issue for a box that was fine. That is how an operator is taught to dismiss
# this alarm, and the next one - the real one - gets dismissed with it.
#
# Telling the two apart needs evidence /status does not carry: what kaspad is actually DOING, which
# is in its journal. That reasoning lives in exactly one place, covex-node-watchdog.sh, rather than
# being written a second time here and drifting. This delegates and grades the answer.
WATCHDOG=${COVEX_WATCHDOG:-/usr/local/sbin/covex-node-watchdog.sh}
if [ -x "$WATCHDOG" ]; then
  wout=$("$WATCHDOG" --no-notify 2>&1); wrc=$?
  case "$wrc" in
    0) ok "money path: $(printf '%s' "$wout" | head -1)" ;;
    2) bad "money path: CANNOT VERIFY - $(printf '%s' "$wout" | head -1)" ;;
    *) bad "money path: $(printf '%s' "$wout" | head -3 | tr '\n' ' ')" ;;
  esac
else
  # Not installed is not "fine". Something has to say so, or the sync-vs-stall question is being
  # answered by nobody at all.
  bad "money path: $WATCHDOG is not installed, so nothing on this box can tell a sync from a stall"
fi

# --- deploy freshness: is production serving what main holds? ------------------------------------
# Until 2026-08-10 this comparison ran OFF the box, on hosted CI's 6-hourly ops-watch timer,
# via scripts/check-deploy-freshness.sh. Hosted CI is retired by owner decision, so the watchdog
# moved here, next to the thing it watches. Two questions, graded separately because they fail
# separately:
#
#   1. Is the auto-deploy loop ALIVE? covex-autodeploy.sh ends every tick by writing a one-line
#      verdict to last-run.txt, and its own header promises that file is read "so the
#      auto-deployer stopped running is itself an alertable condition". This is the reader that
#      makes the promise true. A verdict that stopped being written is a dead timer or a wedged
#      run - the exact silence that let production sit fifty commits behind main on 2026-08-05
#      with nothing red anywhere.
#   2. Is production BEHIND? The backend's /status commit and the frontend bundle's build-info
#      commit are compared against origin/main as the deployer's own checkout last fetched it,
#      using deploy_scope - the same pure function the deployer decides with, sourced from the
#      same file, so this check and the deployer cannot drift apart (the watchdog block above
#      delegates for the same reason). A gap inside the grace period is reported, not judged:
#      the gate-pass tag or the next tick may simply not have happened yet. A gap older than
#      the grace period means the automation is refusing or broken, and THAT is the alarm.
#
# Thresholds:
#   COVEX_AUTODEPLOY_MAX_SILENCE_MIN  90  The timer ticks every 5 minutes, but a tick that
#                                         builds holds its lock through the compile, during
#                                         which later ticks exit without writing a verdict. 90
#                                         minutes is several missed ticks past the worst cold
#                                         build seen on this box, so only a dead timer or a
#                                         wedged run reaches it.
#   COVEX_MAX_DEPLOY_LAG_HOURS        24  Same knob name and default the retired off-box
#                                         watchdog used, for the same reason: short enough to
#                                         bound drift at about a day, long enough that a
#                                         legitimate refusal window (a node resync is the
#                                         common one) does not fire it while other checks are
#                                         already reporting the underlying cause.
AD_STATE=${COVEX_SELFCHECK_AUTODEPLOY_STATE:-/var/lib/covex-autodeploy}
AD_LIB=${COVEX_SELFCHECK_AUTODEPLOY_LIB:-/usr/local/sbin/covex-autodeploy.sh}
AD_REPO=${COVEX_SELFCHECK_AUTODEPLOY_REPO:-$AD_STATE/build/repo}
AD_KILL=${COVEX_SELFCHECK_AUTODEPLOY_KILL:-/etc/covex/auto-deploy.disabled}
AD_BUILDINFO=${COVEX_SELFCHECK_BUILDINFO:-/var/www/covex/build-info.json}
AD_WALLETINFO=${COVEX_SELFCHECK_WALLET_BUILDINFO:-/opt/covex-wallet/web/dist/build-info.json}
AD_REF=${COVEX_SELFCHECK_MAIN_REF:-origin/main}
AD_MAX_SILENCE_MIN=${COVEX_AUTODEPLOY_MAX_SILENCE_MIN:-90}
AD_MAX_LAG_H=${COVEX_MAX_DEPLOY_LAG_HOURS:-24}

# The timer must be both installed to return after reboot and running now. A fresh last-run file
# cannot prove either: a disabled timer can inherit one from its final tick and look healthy for
# the whole silence grace period. Fixture values let the hermetic selftest mutate both states.
if [ -n "${COVEX_SELFCHECK_AUTODEPLOY_TIMER_ENABLED_FIXTURE:-}" ]; then
  ad_timer_enabled=$COVEX_SELFCHECK_AUTODEPLOY_TIMER_ENABLED_FIXTURE
else
  ad_timer_enabled=$(systemctl is-enabled covex-autodeploy.timer 2>/dev/null || true)
fi
if [ -n "${COVEX_SELFCHECK_AUTODEPLOY_TIMER_ACTIVE_FIXTURE:-}" ]; then
  ad_timer_active=$COVEX_SELFCHECK_AUTODEPLOY_TIMER_ACTIVE_FIXTURE
else
  ad_timer_active=$(systemctl is-active covex-autodeploy.timer 2>/dev/null || true)
fi
[ "$ad_timer_enabled" = "enabled" ] \
  && ok "autodeploy timer: enabled" \
  || bad "autodeploy timer: is-enabled returned '${ad_timer_enabled:-nothing}' (expected enabled)"
[ "$ad_timer_active" = "active" ] \
  && ok "autodeploy timer: active" \
  || bad "autodeploy timer: is-active returned '${ad_timer_active:-nothing}' (expected active)"

# 1. The loop is alive. While a valid structured pause is active, ticks exit before writing a
# verdict, so silence is expected and not judged. The pause itself names its operator, reason and
# deadline. An expired record is red until removed even though the deployer resumes, and malformed
# legacy files are red while the deployer fails closed on them.
ad_last=""
if [ -e "$AD_KILL" ]; then
  ad_pause=$(COVEX_AUTODEPLOY_LIB_ONLY=1 . "$AD_LIB" >/dev/null 2>&1 && pause_verdict "$AD_KILL" "$now")
  case "$ad_pause" in
    ACTIVE*)
      ok "autodeploy: parked by structured pause (${ad_pause#ACTIVE }) - ticks write no verdict while parked"
      ;;
    EXPIRED*)
      bad "autodeploy: pause record expired and deployment resumed (${ad_pause#EXPIRED }) - remove the stale record"
      ;;
    INVALID*)
      bad "autodeploy: invalid pause control at $AD_KILL (${ad_pause#INVALID }) - deployment is failed closed"
      ;;
    *)
      cant "autodeploy: could not evaluate pause control through $AD_LIB (got '${ad_pause:-nothing}')"
      ;;
  esac
elif [ ! -f "$AD_STATE/last-run.txt" ]; then
  bad "autodeploy: $AD_STATE/last-run.txt does not exist - the auto-deployer has never recorded a verdict on this box"
else
  ad_last=$(head -1 "$AD_STATE/last-run.txt" 2>/dev/null)
  ad_verdict=${ad_last%% *}
  ad_ts=$(printf '%s' "$ad_last" | awk '{print $2}')
  # The shape gate matters: GNU date treats an EMPTY string as midnight today and exits 0, so a
  # mangled verdict line would otherwise read as "fresh" instead of "unreadable".
  case "$ad_ts" in
    *T*Z) ad_epoch=$(date -d "$ad_ts" +%s 2>/dev/null) ;;
    *)    ad_epoch="" ;;
  esac
  if [ -z "$ad_epoch" ]; then
    cant "autodeploy: could not parse the verdict line '${ad_last:0:100}' - the format changed and this check is now blind"
  else
    ad_min=$(( (now - ad_epoch) / 60 ))
    if [ "$ad_min" -gt "$AD_MAX_SILENCE_MIN" ]; then
      bad "autodeploy: last verdict written ${ad_min}m ago (limit ${AD_MAX_SILENCE_MIN}m; the timer ticks every 5m) - the loop has stopped. Last: ${ad_last:0:120}"
    elif [ "$ad_verdict" = "FAIL" ]; then
      bad "autodeploy: last run FAILED -> ${ad_last:0:160}"
    else
      ok "autodeploy: ${ad_verdict:-?} ${ad_min}m ago (${ad_last:0:100})"
    fi
  fi
fi

# 2. Production against origin/main. The ref is read from the deployer's persistent checkout, not
# from the network: no new credential, no new egress, and the checkout is fetched on every tick
# that has work to do, so it is current exactly when a gap exists. The one blind spot - a manual
# ship landing while the checkout idles - is handled below as the AHEAD case rather than left to
# read falsely as a gap.
if [ ! -d "$AD_REPO" ] || ! git -C "$AD_REPO" rev-parse --git-dir >/dev/null 2>&1; then
  cant "deploy freshness: no usable git checkout at $AD_REPO - what main holds cannot be read from this box"
else
  ad_want=$(git -C "$AD_REPO" rev-parse --verify --quiet "${AD_REF}^{commit}" 2>/dev/null)
  ad_be=$(printf '%s' "$body" | grep -o '"git_commit_full":"[^"]*"' | cut -d'"' -f4)
  if [ -z "$ad_want" ]; then
    cant "deploy freshness: $AD_REF does not resolve in $AD_REPO, so there is nothing to compare against"
  elif [ -z "$ad_be" ] || [ "$ad_be" = "unknown" ]; then
    cant "deploy freshness: the backend named no usable git_commit_full ('${ad_be:-none}'), so what is serving cannot be compared (the health check above owns the outage case)"
  else
    ad_want_short=$(printf '%.8s' "$ad_want")
    ad_fe=$(grep -o '"commit":"[^"]*"' "$AD_BUILDINFO" 2>/dev/null | cut -d'"' -f4)
    ad_fp=$(grep -o '"protocol_version":[0-9]*' "$AD_BUILDINFO" 2>/dev/null | cut -d: -f2)
    ad_we=$(grep -o '"commit":"[^"]*"' "$AD_WALLETINFO" 2>/dev/null | cut -d'"' -f4)
    ad_wp=$(grep -o '"protocol_version":[0-9]*' "$AD_WALLETINFO" 2>/dev/null | cut -d: -f2)
    ad_scope=$(COVEX_AUTODEPLOY_LIB_ONLY=1 . "$AD_LIB" >/dev/null 2>&1 \
      && deploy_scope "$ad_be" "$ad_fe" "$ad_fp" "$ad_we" "$ad_wp" "$ad_want")
    case "$ad_scope" in
      none)
        ok "deploy freshness: backend, site and wallet serve $ad_want_short at protocol $ad_fp, the head of $AD_REF as last fetched"
        ;;
      frontend|full)
        if [ "$ad_scope" = "frontend" ] \
           && { [ -z "$ad_fe" ] || [ -z "$ad_fp" ] || [ -z "$ad_we" ] || [ -z "$ad_wp" ]; }; then
          bad "deploy freshness: site or wallet identity is unreadable (site=${ad_fe:-?}/p${ad_fp:-?}, wallet=${ad_we:-?}/p${ad_wp:-?}); both origins must publish commit and protocol"
        elif [ "$ad_scope" = "frontend" ] && [ "$ad_fe" = "$ad_want" ] \
             && [ "$ad_we" = "$ad_want" ] && [ "$ad_fp" != "$ad_wp" ]; then
          bad "deploy freshness: site and wallet serve the target commit but speak different protocols (site=$ad_fp wallet=$ad_wp)"
        else
          if [ "$ad_scope" = "full" ]; then
            ad_gap="$ad_be"
          elif [ "$ad_fe" != "$ad_want" ]; then
            ad_gap="$ad_fe"
          else
            ad_gap="$ad_we"
          fi
          ad_run=$(git -C "$AD_REPO" rev-parse --verify --quiet "${ad_gap}^{commit}" 2>/dev/null)
          if [ -z "$ad_run" ]; then
            bad "deploy freshness: production ($ad_scope) serves '$ad_gap', a commit this box's checkout does not know - it did not come from the deployed history. Find out what is serving."
          elif git -C "$AD_REPO" merge-base --is-ancestor "$ad_run" "$ad_want" 2>/dev/null; then
            ad_behind=$(git -C "$AD_REPO" rev-list --count "${ad_run}..${ad_want}" 2>/dev/null)
            ad_oldest=$(git -C "$AD_REPO" rev-list "${ad_run}..${ad_want}" 2>/dev/null | tail -1)
            ad_lag_h=$(( (now - $(git -C "$AD_REPO" show -s --format=%ct "$ad_oldest" 2>/dev/null || echo "$now")) / 3600 ))
            if [ "$ad_lag_h" -lt "$AD_MAX_LAG_H" ]; then
              ok "deploy freshness: PENDING ($ad_scope): ${ad_behind:-?} commit(s) behind $AD_REF at $ad_want_short, oldest landed ${ad_lag_h}h ago (grace ${AD_MAX_LAG_H}h). Deployer says: ${ad_last:-no verdict}"
            else
              bad "deploy freshness: production has been behind $AD_REF for ${ad_lag_h}h (limit ${AD_MAX_LAG_H}h): ${ad_behind:-?} commit(s), scope $ad_scope. The automation is refusing or broken - read $AD_STATE/last-run.txt and $AD_STATE/quarantine. Deployer says: ${ad_last:-no verdict}"
            fi
          elif git -C "$AD_REPO" merge-base --is-ancestor "$ad_want" "$ad_run" 2>/dev/null; then
            ok "deploy freshness: production serves $ad_gap, AHEAD of the checkout's $AD_REF ($ad_want_short) - a manual ship can outrun an idle checkout; nothing is behind"
          else
            bad "deploy freshness: production serves $ad_gap, which is NOT an ancestor of $AD_REF - whatever is live was never merged. Find out what it is before anything else."
          fi
        fi
        ;;
      *)
        cant "deploy freshness: could not source deploy_scope from $AD_LIB (got '${ad_scope:-nothing}') - the comparison logic is unreachable"
        ;;
    esac
  fi
fi

# --- the public surface, as the world reaches it -------------------------------------------------
# Re-homed 2026-08-10 from the retired hosted-CI legs: the deploy workflow's live-origin header
# assertion and the 6-hourly browser-smoke timer. The full Playwright smoke stays a workstation
# tool (frontend/e2e/README.md, npm run test:e2e:smoke); what a real browser catches that curl
# cannot is not worth a browser runtime on the money box. What curl CAN assert from here is what
# has actually broken before: reachability, the SPA fallback, the security headers, and the
# /embed/ frame-ancestors carve-out - through the public edge, so an edge or nginx misconfig
# shows up here and nowhere else. The localhost health check above proves the SERVICE; this
# proves the ROUTE to it.
#
# One gap is left deliberately open and named rather than papered over: a box that is off cannot
# report its own silence, and with the hosted watcher retired nothing does. ALERTING.md records
# that as an owner decision to make, not something this block can fix.
#
# Header tests use here-strings, never `... | grep -q`: -q exits on first match, SIGPIPE kills
# the upstream printf, and under this script's pipefail a PRESENT header would then read as
# missing. The retired workflow hit exactly this and documented it; the lesson moves with the
# check.
PUB_ORIGIN=${COVEX_SELFCHECK_ORIGIN:-https://covex.studio}
PUB_API=${COVEX_SELFCHECK_API_ORIGIN:-https://api.covex.studio}
pub_has() { grep -q "$1" <<<"$2"; }
if [ "${COVEX_SELFCHECK_PUBLIC:-on}" = "off" ]; then
  # Off is for boxes that must not egress (a restore-drill clone) - an operator decision that
  # should be visible in the unit, which is exactly why it is not the default.
  warn "public surface: checks disabled by COVEX_SELFCHECK_PUBLIC=off"
else
  pub_root=$(curl -s -o /dev/null -w '%{http_code}' --retry 2 --max-time 20 "$PUB_ORIGIN/" 2>/dev/null)
  pub_deep=$(curl -s -o /dev/null -w '%{http_code}' --retry 2 --max-time 20 "$PUB_ORIGIN/explorer" 2>/dev/null)
  if [ "$pub_root" = "200" ] && [ "$pub_deep" = "200" ]; then
    ok "public surface: $PUB_ORIGIN/ and /explorer both 200 (SPA fallback intact)"
  else
    bad "public surface: $PUB_ORIGIN/ -> HTTP ${pub_root:-000}, /explorer -> HTTP ${pub_deep:-000} (000 is unreachable; a non-200 on /explorer alone is the SPA fallback broken)"
  fi

  pub_hdrs=$(curl -sI --retry 2 --max-time 20 "$PUB_ORIGIN/" 2>/dev/null | tr 'A-Z' 'a-z')
  if [ -z "$pub_hdrs" ]; then
    cant "public surface headers /: no response headers from $PUB_ORIGIN, so nothing was graded"
  else
    pub_missing=""
    for h in content-security-policy x-content-type-options referrer-policy strict-transport-security; do
      pub_has "^$h:" "$pub_hdrs" || pub_missing="$pub_missing$h "
    done
    pub_has "frame-ancestors 'self'" "$pub_hdrs" || pub_missing="${pub_missing}frame-ancestors-self "
    if [ -z "$pub_missing" ]; then
      ok "public surface headers /: all four security headers plus frame-ancestors 'self' on the wire"
    else
      bad "public surface headers /: missing from $PUB_ORIGIN/: ${pub_missing% }"
    fi
  fi

  # The carve-out is a security-relevant DIFFERENCE between two paths, which makes it exactly the
  # kind of rule a refactor flattens while / still looks correct. Embedded widgets break silently.
  pub_emb=$(curl -sI --retry 2 --max-time 20 "$PUB_ORIGIN/embed/covenant/probe" 2>/dev/null | tr 'A-Z' 'a-z')
  if [ -z "$pub_emb" ]; then
    cant "public surface headers /embed/: no response headers from $PUB_ORIGIN/embed/, so nothing was graded"
  else
    pub_missing=""
    for h in content-security-policy x-content-type-options referrer-policy strict-transport-security; do
      pub_has "^$h:" "$pub_emb" || pub_missing="$pub_missing$h "
    done
    pub_has 'frame-ancestors \*' "$pub_emb" || pub_missing="${pub_missing}frame-ancestors-star "
    if [ -z "$pub_missing" ]; then
      ok "public surface headers /embed/: carve-out intact (frame-ancestors *) with all four headers"
    else
      bad "public surface headers /embed/: missing from $PUB_ORIGIN/embed/: ${pub_missing% } (frame-ancestors-star missing means embedded widgets are broken)"
    fi
  fi

  pub_api=$(curl -s -o /dev/null -w '%{http_code}' --retry 2 --max-time 20 "$PUB_API/status" 2>/dev/null)
  if [ "$pub_api" = "200" ]; then
    ok "public surface: $PUB_API/status -> 200 through the edge"
  else
    bad "public surface: $PUB_API/status -> HTTP ${pub_api:-000} through the edge (if the localhost health above is green, the edge or nginx is what broke)"
  fi
fi

# --- can this box tell anyone anything? ---------------------------------------------------------
# Every check here reports by failing, and a failure is only a report if something can deliver it.
# If no notification backend exists, every alarm on this box is firing into a void - and that
# condition is invisible precisely because the mechanism for making things visible is the thing
# that is broken. Graded explicitly so it cannot hide.
NOTIFY_SH=${COVEX_NOTIFY:-/usr/local/sbin/covex-notify.sh}
if [ -x "$NOTIFY_SH" ]; then
  nout=$("$NOTIFY_SH" --probe 2>&1); nrc=$?
  if [ "$nrc" -eq 0 ]; then ok "alerting: $(printf '%s' "$nout" | grep -c CONFIGURED) backend(s) configured"
  else bad "alerting: CANNOT NOTIFY - $(printf '%s' "$nout" | tr '\n' ' ')"; fi
fi

# --- disk --------------------------------------------------------------------------------------
for m in / /srv/kaspa-data; do
  [ -d "$m" ] || continue
  use=$(df --output=pcent "$m" 2>/dev/null | tail -1 | tr -dc '0-9')
  [ -n "$use" ] || { bad "disk $m: could not read usage"; continue; }
  [ "$use" -lt 90 ] && ok "disk $m at ${use}%" || bad "disk $m at ${use}% (limit 90%)"
done

# --- the alerter itself --------------------------------------------------------------------------
# Who watches this? Nothing, unless the spool is checked. An alert that failed to send leaves a
# file behind; if that pile grows, delivery is broken and the box has been silently un-alerted.
spooled=$(ls -1 "$STATE/spool"/*.json 2>/dev/null | wc -l)
if [ "$spooled" -gt 0 ]; then
  bad "alert delivery: $spooled undelivered alert(s) in $STATE/spool - GitHub delivery is failing"
else
  ok "alert delivery: nothing spooled"
fi
if [ -f "$STATE/last-delivery.txt" ]; then
  d=$(head -1 "$STATE/last-delivery.txt")
  [ "${d%% *}" = "PASS" ] && ok "alert delivery: last attempt ${d:0:80}" || bad "alert delivery: last attempt ${d:0:160}"
fi
# The credential is host-bound: a restore onto new hardware, or a wiped
# /var/lib/systemd/credential.secret, leaves the file present but undecryptable. Prove it can
# actually be opened rather than that it merely exists.
CRED=${COVEX_ALERT_CRED:-/etc/covex/covex-alert-token.cred}
# 21 days, the same floor and the same reasoning as the TLS check above: far enough out that a
# human has more than a working week to rotate, close enough that it is not background noise.
CRED_MIN_DAYS=${COVEX_SELFCHECK_CRED_MIN_DAYS:-21}
# Fixture hook. Same contract as BACKUPS/CERT/HEALTH and the status fixture above: it stands in
# for the ONE authenticated response the probe makes, headers and all, so the acceptance and the
# expiry verdicts below can both be driven to every outcome by covex-selfcheck.selftest.sh with
# no token, no network and no systemd. It does NOT bypass the file-existence leg above it, and
# the service unit sets none of these.
CRED_PROBE_FIX=${COVEX_SELFCHECK_CRED_PROBE_FIXTURE:-}
if [ ! -f "$CRED" ]; then
  bad "alert credential: $CRED is missing - failures on this box cannot be reported anywhere"
elif [ -n "$CRED_PROBE_FIX" ] || systemd-creds decrypt --name=covex_alert_token "$CRED" - >/dev/null 2>&1; then
  # DECRYPTING IS NOT BEING ACCEPTED, AND BEING ACCEPTED TODAY IS NOT BEING ACCEPTED NEXT MONTH.
  # This leg used to stop at the line above and report "present and decrypts on this host", which
  # is a statement about THIS box and says nothing about whether GitHub still honours the value.
  # From 2026-09-02 to 2026-09-04 it printed that ok directly beneath "FAIL alert delivery",
  # because the token had been regenerated elsewhere and every delivery was coming back 401. A
  # credential check that cannot observe expiry or revocation is a check that grades the wrong
  # thing (AGENTS.md rule 6).
  #
  # So spend one authenticated call on the cheapest endpoint there is. /user needs no scope at
  # all, which is what makes it the right probe: a 200 proves the identity is live without
  # proving anything about permissions, and a 401 is unambiguous. The value is read into a
  # variable, passed as a header and never echoed, logged or written (AGENTS.md rule 10).
  #
  # The response HEADERS are kept as well as the status code, because GitHub states the token's
  # own deadline in github-authentication-token-expiration on every authenticated request. That
  # is why this is still ONE call: the expiry is already inside the answer the acceptance probe
  # was making anyway. Revocation is what the status code catches; simply running out of time is
  # what that header catches, and before 2026-09-07 nothing on this box caught it at all. The two
  # failures cost the same thing, because the autodeploy runs on this same token: the moment it
  # lapses, alerting and shipping stop together and both go quiet without a further word.
  #
  # The acceptance verdict and the expiry verdict are graded SEPARATELY and on purpose. Folded
  # into one line, a live token would report ok while its remaining lifetime was never looked at,
  # which is the same shape of blindness this block was already caught in once (AGENTS.md rules
  # 6 and 7).
  if [ -n "$CRED_PROBE_FIX" ]; then
    _cred_resp=$(cat "$CRED_PROBE_FIX" 2>/dev/null)
  else
    _cred_tok=$(systemd-creds decrypt --name=covex_alert_token "$CRED" - 2>/dev/null | tr -d '\r\n')
    _cred_resp=$(curl -sS -o /dev/null -D - -w 'covex-probe-status: %{http_code}\n' --max-time 15 \
      -H "Authorization: Bearer $_cred_tok" -H "User-Agent: covex-selfcheck" \
      https://api.github.com/user 2>/dev/null) || _cred_resp='covex-probe-status: 000'
    unset _cred_tok
  fi
  _cred_resp=$(printf '%s\n' "$_cred_resp" | tr -d '\r')
  # curl writes the -w line LAST, after every header block it received, so the final match is
  # ours even when a redirect or a proxy put an extra block of headers in front of it.
  _cred_code=$(printf '%s\n' "$_cred_resp" | sed -n 's/^covex-probe-status:[[:space:]]*//p' | tail -1)
  [ -n "$_cred_code" ] || _cred_code=000
  _cred_exp=$(printf '%s\n' "$_cred_resp" \
    | grep -i '^github-authentication-token-expiration:' \
    | tail -1 | sed 's/^[^:]*:[[:space:]]*//')
  unset _cred_resp
  case "$_cred_code" in
    200)
      ok "alert credential: decrypts AND GitHub accepts it (HTTP 200)" ;;
    000)
      cant "alert credential: decrypts, but GitHub could not be reached to test it - unproven, not healthy" ;;
    401|403|404)
      bad "alert credential: decrypts but GitHub REJECTS it (HTTP $_cred_code) - alerting and autodeploy both run on this token, so deploys are stopped and this box cannot raise an alarm until it is re-sealed" ;;
    *)
      cant "alert credential: decrypts, but GitHub answered HTTP $_cred_code so acceptance is unproven" ;;
  esac
  # Its own verdict. Never folded into the one above, and never skipped because that one passed.
  if [ -z "$_cred_exp" ]; then
    cant "alert credential expiry: no github-authentication-token-expiration header came back, so the time left on this token is UNKNOWN - an absent header is not evidence that it never expires"
  elif ! _cred_exp_at=$(date -u -d "$_cred_exp" +%s 2>/dev/null); then
    cant "alert credential expiry: github-authentication-token-expiration did not parse as a date, so the time left on this token is UNKNOWN"
  else
    _cred_days=$(( (_cred_exp_at - now) / 86400 ))
    if [ "$_cred_days" -lt "$CRED_MIN_DAYS" ]; then
      bad "alert credential expiry: ${_cred_days}d left (floor ${CRED_MIN_DAYS}d, expires $_cred_exp) - ROTATION IS DUE. The autodeploy runs on this same token, so when it lapses this box stops shipping AND stops being able to raise any alarm, both without further warning"
    else
      ok "alert credential expiry: ${_cred_days}d left (floor ${CRED_MIN_DAYS}d, expires $_cred_exp)"
    fi
  fi
  unset _cred_exp
else
  bad "alert credential: $CRED exists but does not decrypt on this host (re-encrypt it here)"
fi

# --- egress: outbound abuse, detected here instead of announced by the host ------------------------
# WHY THIS BLOCK EXISTS
# An earlier server run by this operator was flagged by its host for outbound abuse. This box is a
# plausible candidate for a repeat: it runs a Kaspa mainnet node, and a resolver-failover supervisor
# that deliberately talks to PUBLIC community Kaspa resolver nodes whenever our own node is
# unhealthy (deploy/EGRESS.md). Neither is abusive today - the whole point of these checks is that
# a recurrence would arrive as an alert on our own tracker rather than as an abuse notice from the
# host, which is the one channel where the first thing you learn is that it is already too late.
#
# Measured on this box, 2026-08-08, with everything below reading only local sources:
#   * outbound since 2026-07-22: 16.13 GB of a 21,990 GB monthly allowance (0.073%)
#   * port 53 is bound only on 127.0.0.53 and 127.0.0.54 - there is no open resolver
#   * established OUTBOUND sockets: kaspad 8-10, everything else 0-2
#   * the failover supervisor logs a mode heartbeat every 600s
# The thresholds below are set off those numbers and justified where they are defined.
#
# NOTHING HERE CALLS THE HOST'S API. That credential can power off and rebuild this server, so it
# must not live on the box; the monthly figure is reconstructed locally from interface counters
# instead. That reconstruction is the reason for the small state file: /proc/net/dev resets on
# reboot, so a month total has to be accumulated across boots rather than read.
EG_STATE=${COVEX_SELFCHECK_EGRESS_STATE:-/var/lib/covex-egress}
EG_NETDEV=${COVEX_SELFCHECK_NETDEV:-/proc/net/dev}
EG_IFACE=${COVEX_SELFCHECK_IFACE:-}
# Fixture hooks. Same contract as BACKUPS/CERT/HEALTH above: they exist so these checks can be
# falsified before anyone trusts them, and the service unit sets none of them.
EG_LISTEN_FIX=${COVEX_SELFCHECK_LISTEN_FIXTURE:-}
EG_ESTAB_FIX=${COVEX_SELFCHECK_ESTAB_FIXTURE:-}
EG_JOURNAL_FIX=${COVEX_SELFCHECK_JOURNAL_FIXTURE:-}

# Thresholds. Every one is env-overridable so that a legitimate change (more peers, a bigger node,
# a busier month) is an operator decision recorded in the unit, not a code change.
#
#   EGRESS_MONTH_WARN_GB 300  A persistent operator-visible signal. September 2026 crossed the old
#                             300 GB hard threshold while the instantaneous rate, socket count and
#                             open-resolver checks stayed healthy, so crossing it remains visible
#                             without leaving the entire health loop permanently red.
#   EGRESS_MONTH_MAX_GB  600  The hard monthly ceiling. At 2.7% of the 21,990 GB allowance it still
#                             trips far ahead of provider exhaustion, while covering the measured
#                             0.14-1.386 Mbit/s mainnet-node range (about 45-449 GB over 30 days).
#                             Rate spikes remain a separate hard failure at 50 Mbit/s below.
#   EGRESS_RATE_MAX_MBIT  50  The monthly cap alone is a slow detector: a 10 Mbit/s leak takes ~3
#                             days to trip it. This is the fast one. Baseline is 0.088 Mbit/s
#                             averaged and ~0.045 Mbit/s right now, so 50 Mbit/s is ~500x normal,
#                             yet only 1/20th of the NIC - an amplification flood saturates the
#                             link and trips this on the first sample after it starts.
#   EGRESS_RATE_MIN_WINDOW_S 300  A rate computed over a few seconds is noise. Below this the rate
#                             is not judged (and says so). The production timer fires every 30 min,
#                             so the real path always has a 1800s window; only back-to-back manual
#                             runs skip, and the month total still accumulates through them.
#   EGRESS_MAX_CONNS_PER_PROC 40  Measured maximum is kaspad at 8-10 (its outbound peer target is
#                             8); every other process sits at 0-2. 40 is ~4x the busiest real
#                             process, and far below the hundreds-to-thousands a scanner or a
#                             fan-out flood holds open. NOTE this counts concurrency, not churn: a
#                             loop that opens and closes one connection very fast is caught by the
#                             rate check above, not by this one.
#   EGRESS_MAX_PUBLIC_MODE_S 3600  Prolonged PUBLIC mode is the state that produces sustained
#                             outbound traffic to other people's infrastructure. RECOVER_STABLE is
#                             60s, so a healthy recovery completes within ~90s of our node coming
#                             back; an hour is 40x that and can only mean our node has been down
#                             the whole time. On 2026-08-07 this box sat on public resolver nodes
#                             from 04:39 until the 03:04 reboot the next morning - 22h with no
#                             RECOVERED line. This check is what turns that into an alert.
#   EGRESS_MAX_FAILOVERS   8  UNHEALTHY_AGE(150) + SWITCH_COOLDOWN(120) allow a theoretical ~320
#                             failovers/day. Normal is 0; the busiest real day in the journal
#                             (2026-07-26) had 5. 8 is 1.6x that - unambiguously flapping, still
#                             not twitchy. It also closes the obvious way to slip past the check
#                             above: repeatedly sitting on public nodes for just under an hour.
#   EGRESS_WARN_PUBLIC_PCT 25 Not a gate, a WARNING, printed on the mode line. The gate is the
#                             CONTINUOUS run, because that is what is true while the bad state is
#                             happening and false once it clears; a cumulative gate over a 24h
#                             window stays red for a day after the incident is already over, and
#                             an alarm that cannot be cleared is how alerting gets switched off
#                             (see ALERTING.md). The percentage is still worth saying out loud:
#                             on 2026-08-08 it read 94%, which is the whole reason this block
#                             exists.
#   EGRESS_SUP_MAX_SILENCE_S 1800  HEARTBEAT_EVERY is 600s, so this tolerates two consecutive
#                             missed heartbeats. A backend restart re-arms the heartbeat within
#                             TICK_SECS(30), so a restart cannot open a gap this wide.
EGRESS_MONTH_WARN_GB=${EGRESS_MONTH_WARN_GB:-300}
EGRESS_MONTH_MAX_GB=${EGRESS_MONTH_MAX_GB:-600}
EGRESS_RATE_MAX_MBIT=${EGRESS_RATE_MAX_MBIT:-50}
EGRESS_RATE_MIN_WINDOW_S=${EGRESS_RATE_MIN_WINDOW_S:-300}
EGRESS_MAX_CONNS_PER_PROC=${EGRESS_MAX_CONNS_PER_PROC:-40}
EGRESS_MAX_PUBLIC_MODE_S=${EGRESS_MAX_PUBLIC_MODE_S:-3600}
EGRESS_MAX_FAILOVERS=${EGRESS_MAX_FAILOVERS:-8}
EGRESS_WARN_PUBLIC_PCT=${EGRESS_WARN_PUBLIC_PCT:-25}
EGRESS_SUP_MAX_SILENCE_S=${EGRESS_SUP_MAX_SILENCE_S:-1800}
EGRESS_SUP_UNIT=${EGRESS_SUP_UNIT:-covex-backend.service}
EGRESS_SUP_LOOKBACK_S=${EGRESS_SUP_LOOKBACK_S:-86400}

# Split "addr:port" the way ss prints it, tolerating [::1]:53, 127.0.0.53%lo:53 and 0.0.0.0:53.
# Defined once as awk source because three of the four checks below need exactly this.
EG_AWK_SPLIT='
function hostof(s,   a) { a=s; sub(/:[^:]*$/,"",a); sub(/%.*$/,"",a); gsub(/^\[|\]$/,"",a); return a }
function portof(s,   p) { p=s; sub(/.*:/,"",p); return p }
function is_loopback(a) { return (a ~ /^127\./ || a == "::1") }
function procname(s,   n) { n="unknown"; if (match(s, /"[^"]+"/)) n=substr(s, RSTART+1, RLENGTH-2); return n }
'

# --- 1. no listener on port 53 reachable from anywhere but loopback -------------------------------
# The single highest-value thing to catch. An open recursive resolver is THE classic amplification
# vector: one small spoofed query, a large answer sent to a victim, and the abuse report names this
# box as the attacker. 127.0.0.0/8 and ::1 cannot be reached from off the box, so they are fine.
# Anything else - 0.0.0.0, ::, or the public address - is a hard failure, no grace, no threshold.
eg_listen=""; eg_listen_rc=0
if [ -n "$EG_LISTEN_FIX" ]; then
  if [ -r "$EG_LISTEN_FIX" ]; then eg_listen=$(cat "$EG_LISTEN_FIX"); else eg_listen_rc=3; fi
elif ! command -v ss >/dev/null 2>&1; then
  eg_listen_rc=127
else
  eg_listen=$(ss -H -lntup 2>/dev/null) || eg_listen_rc=4
fi
if [ "$eg_listen_rc" -ne 0 ]; then
  cant "open resolver: could not enumerate listening sockets (rc=$eg_listen_rc; ss missing, or the fixture is unreadable)"
elif [ -z "$eg_listen" ]; then
  # sshd alone guarantees at least one listener on this box, so an empty table is not "nothing is
  # listening", it is "the probe is not seeing anything" - which must never read as healthy.
  cant "open resolver: the listening-socket table came back empty - the probe is not observing this box"
else
  eg_open53=$(printf '%s\n' "$eg_listen" | awk "$EG_AWK_SPLIT"'
    { a=hostof($5); if (portof($5)=="53" && !is_loopback(a)) printf "%s %s %s; ", $1, $5, procname($NF) }')
  if [ -n "$eg_open53" ]; then
    bad "open resolver: port 53 is bound off-loopback -> ${eg_open53% } - this box can be used for DNS amplification"
  else
    eg_n53=$(printf '%s\n' "$eg_listen" | awk "$EG_AWK_SPLIT"'portof($5)=="53"{n++} END{print n+0}')
    ok "open resolver: none - $eg_n53 port-53 socket(s), all on loopback"
  fi
fi

# --- 1b. the admin console listens on loopback only ---------------------------------------------
# The console (covex-console.service, deploy/CONSOLE-TUNNEL.md) binds 127.0.0.1:3007 by design:
# the process refuses any other address at boot, and the unit's sandbox denies every packet to or
# from anything but localhost. This is the second opinion from the socket table, for the day a
# unit is edited by hand, a drop-in overrides the bind, or a stray process takes the port: the
# console's port bound off-loopback is a hard failure with no grace and no threshold, the same
# rule as port 53 above. Nothing listening is fine (the unit is optional and stops with the
# backend); anything listening must be on loopback.
#
# THE CONFIGURED BIND IS READ, NOT ASSUMED (hostile critic, 2026-09-07, A1). Until then this
# block watched a hardcoded 3007, so a console configured onto another port was invisible to it,
# and the one configuration that matters most was invisible twice over: COVEX_CONSOLE_BIND set
# to the BACKEND's port is loopback, so no socket-table rule here would ever have said a word,
# and nginx proxies that port to the internet. So the console's own environment file is read
# first and graded on its own, before the socket table is consulted:
#   * a configured bind that is not loopback is a hard failure;
#   * a configured bind on the backend's port is a hard failure, loopback or not;
#   * anything else sets the port this block then watches.
# An environment file that exists but cannot be read is CANNOT CHECK (AGENTS.md rule 7), never a
# pass. No file at all is fine: the unit is optional, and the default is what the process uses.
CONSOLE_ENV=${COVEX_SELFCHECK_CONSOLE_ENV:-/etc/covex/console.env}
CONSOLE_BACKEND_PORT=${COVEX_SELFCHECK_BACKEND_PORT:-3006}
CONSOLE_PORT=${COVEX_SELFCHECK_CONSOLE_PORT:-3007}
con_cfg_bad=0
if [ ! -e "$CONSOLE_ENV" ]; then
  ok "console bind: no $CONSOLE_ENV (covex-console.service not installed) - the default $CONSOLE_PORT is what would be used"
elif [ ! -r "$CONSOLE_ENV" ]; then
  cant "console bind: $CONSOLE_ENV exists but is not readable, so the configured bind was not graded"
  con_cfg_bad=1
else
  con_bind=$(awk -F= '/^[[:space:]]*COVEX_CONSOLE_BIND[[:space:]]*=/ {sub(/^[^=]*=/,""); gsub(/\r/,""); gsub(/^[[:space:]]*"?|"?[[:space:]]*$/,""); v=$0} END{print v}' "$CONSOLE_ENV")
  if [ -z "$con_bind" ]; then
    ok "console bind: $CONSOLE_ENV names no COVEX_CONSOLE_BIND, so the process uses the default $CONSOLE_PORT"
  else
    con_host=$(printf '%s' "$con_bind" | sed -e 's/:[^:]*$//' -e 's/^\[//' -e 's/\]$//')
    con_cfg_port=$(printf '%s' "$con_bind" | sed 's/.*://')
    case "$con_cfg_port" in
      ''|*[!0-9]*)
        bad "console bind: COVEX_CONSOLE_BIND=$con_bind in $CONSOLE_ENV is not an address with a port; the console would refuse to boot"
        con_cfg_bad=1 ;;
      *)
        case "$con_host" in
          127.*|::1) con_host_loopback=1 ;;
          *) con_host_loopback=0 ;;
        esac
        if [ "$con_host_loopback" -eq 0 ]; then
          bad "console bind: COVEX_CONSOLE_BIND=$con_bind in $CONSOLE_ENV is not loopback - the admin console must only ever be reachable through an SSH tunnel (deploy/CONSOLE-TUNNEL.md)"
          con_cfg_bad=1
        elif [ "$con_cfg_port" = "$CONSOLE_BACKEND_PORT" ]; then
          bad "console bind: COVEX_CONSOLE_BIND=$con_bind in $CONSOLE_ENV names the BACKEND's port $CONSOLE_BACKEND_PORT, which nginx proxies to the internet; the console unit is PartOf the backend, so on the next restart the console could win that port and serve the panels publicly"
          con_cfg_bad=1
        else
          CONSOLE_PORT="$con_cfg_port"
          ok "console bind: $CONSOLE_ENV configures $con_bind - loopback, and not the backend's port $CONSOLE_BACKEND_PORT"
        fi ;;
    esac
  fi
fi
if [ "$eg_listen_rc" -ne 0 ] || [ -z "$eg_listen" ]; then
  cant "console port: the listening-socket table was not readable above, so port $CONSOLE_PORT was not inspected"
else
  con_wide=$(printf '%s
' "$eg_listen" | awk -v port="$CONSOLE_PORT" "$EG_AWK_SPLIT"'
    { a=hostof($5); if (portof($5)==port && !is_loopback(a)) printf "%s %s %s; ", $1, $5, procname($NF) }')
  con_n=$(printf '%s
' "$eg_listen" | awk -v port="$CONSOLE_PORT" "$EG_AWK_SPLIT"'portof($5)==port{n++} END{print n+0}')
  if [ -n "$con_wide" ]; then
    bad "console port: $CONSOLE_PORT is bound off-loopback -> ${con_wide% } - the admin console must only ever be reachable through an SSH tunnel (deploy/CONSOLE-TUNNEL.md)"
  elif [ "$con_n" -eq 0 ]; then
    ok "console port: nothing listens on $CONSOLE_PORT (covex-console.service not installed or stopped) - nothing exposed"
  else
    ok "console port: $con_n socket(s) on $CONSOLE_PORT, all on loopback"
  fi
fi

# --- 2. outbound traffic budget, reconstructed locally --------------------------------------------
# /proc/net/dev is authoritative for what actually left the NIC, but it resets on reboot, so the
# month has to be accumulated: each run adds the delta since the previous run, and a counter that
# went BACKWARDS is a reboot, so the whole current counter is added instead. That over-counts by at
# most one sampling interval's traffic and never under-counts, which is the right direction for a
# budget. On the very first run the since-boot counter is taken as the month's floor - real
# observed egress, not a convenient zero.
[ -n "$EG_IFACE" ] || EG_IFACE=$(ip -o route show default 2>/dev/null | awk '{print $5; exit}')
eg_tx=""; eg_tx_rc=0
if [ -z "$EG_IFACE" ]; then
  eg_tx_rc=5
elif [ ! -r "$EG_NETDEV" ]; then
  eg_tx_rc=3
else
  eg_tx=$(awk -v i="$EG_IFACE" '{gsub(/:/," "); if ($1==i) {print $10; f=1; exit}} END{if(!f) exit 4}' "$EG_NETDEV") || eg_tx_rc=4
fi
case "$eg_tx" in ''|*[!0-9]*) [ "$eg_tx_rc" -eq 0 ] && eg_tx_rc=6 ;; esac
if [ "$eg_tx_rc" -ne 0 ]; then
  cant "egress budget: cannot read transmitted bytes for interface '${EG_IFACE:-<none>}' from $EG_NETDEV (rc=$eg_tx_rc)"
  cant "egress rate: no interface counter to sample (see above)"
elif ! mkdir -p "$EG_STATE" 2>/dev/null || [ ! -w "$EG_STATE" ]; then
  # No state dir means no accumulator, which means the month figure would silently be "since boot".
  # That is a smaller number than the truth, so it must not be reported as a pass.
  cant "egress budget: state directory $EG_STATE is missing or not writable - the month total cannot be accumulated"
  cant "egress rate: no state directory to sample against (see above)"
else
  eg_file="$EG_STATE/egress-counters.env"
  eg_month=$(date -u -d "@$now" +%Y-%m)
  eg_p_month=""; eg_p_total=0; eg_p_ctr=-1; eg_p_ts=0
  if [ -r "$eg_file" ]; then
    eg_p_month=$(awk -F= '$1=="month"{print $2}'          "$eg_file")
    eg_p_total=$(awk -F= '$1=="month_tx_bytes"{print $2}' "$eg_file")
    eg_p_ctr=$(awk -F=   '$1=="last_tx_counter"{print $2}' "$eg_file")
    eg_p_ts=$(awk -F=    '$1=="last_sample_ts"{print $2}'  "$eg_file")
  fi
  case "$eg_p_total" in ''|*[!0-9]*) eg_p_total=0 ;; esac
  case "$eg_p_ctr"   in ''|*[!0-9-]*) eg_p_ctr=-1 ;; esac
  case "$eg_p_ts"    in ''|*[!0-9]*) eg_p_ts=0 ;; esac

  eg_delta=0; eg_note=""
  if [ -z "$eg_p_month" ] || [ "$eg_p_ctr" -lt 0 ]; then
    eg_total=$eg_tx; eg_note=" (first sample: seeded from the since-boot counter)"
  elif [ "$eg_p_month" != "$eg_month" ]; then
    # New month: the budget starts again. The delta since the last sample straddles the boundary, so
    # it is counted into the NEW month rather than dropped - over-counting by at most one sampling
    # interval, which is the same safe direction as the reboot case below. Dropping it would let a
    # flood that started just before midnight on the 1st go unbudgeted.
    if [ "$eg_tx" -ge "$eg_p_ctr" ]; then eg_delta=$((eg_tx - eg_p_ctr)); else eg_delta=$eg_tx; fi
    eg_total=$eg_delta
    eg_note=" (new month $eg_month; previous month ended at $((eg_p_total/1000000000)) GB)"
  else
    if [ "$eg_tx" -ge "$eg_p_ctr" ]; then eg_delta=$((eg_tx - eg_p_ctr))
    else eg_delta=$eg_tx; eg_note=" (counter reset since the last sample - a reboot; whole counter added)"; fi
    eg_total=$((eg_p_total + eg_delta))
  fi
  # Atomic: a half-written state file on the next run would look like a fresh install and silently
  # reset the month to zero.
  eg_tmp=$(mktemp "$EG_STATE/.egress.XXXXXX" 2>/dev/null) && {
    printf 'month=%s\nmonth_tx_bytes=%s\nlast_tx_counter=%s\nlast_sample_ts=%s\n' \
      "$eg_month" "$eg_total" "$eg_tx" "$now" > "$eg_tmp" && mv -f "$eg_tmp" "$eg_file"
  } || rm -f "$eg_tmp" 2>/dev/null

  eg_gb=$(awk -v b="$eg_total" 'BEGIN{printf "%.2f", b/1000000000}')
  eg_budget_config_ok=1
  if ! awk -v w="$EGRESS_MONTH_WARN_GB" -v m="$EGRESS_MONTH_MAX_GB" 'BEGIN {
      number="^[0-9]+([.][0-9]+)?$";
      exit ! (w ~ number && m ~ number && (w + 0) > 0 && (m + 0) > 0 && (w + 0) < (m + 0));
    }'; then
    eg_budget_config_ok=0
    cant "egress budget: invalid thresholds (warning='${EGRESS_MONTH_WARN_GB}', hard='${EGRESS_MONTH_MAX_GB}'); require positive numbers with warning < hard"
  fi
  if [ "$eg_budget_config_ok" -eq 0 ]; then
    : # The configuration verdict above owns this check; never guess a budget classification.
  elif awk -v g="$eg_gb" -v m="$EGRESS_MONTH_MAX_GB" 'BEGIN{exit !(g > m)}'; then
    bad "egress budget: ${eg_gb} GB out on $EG_IFACE in $eg_month (hard limit ${EGRESS_MONTH_MAX_GB} GB; warning ${EGRESS_MONTH_WARN_GB} GB)${eg_note}"
  elif awk -v g="$eg_gb" -v w="$EGRESS_MONTH_WARN_GB" 'BEGIN{exit !(g > w)}'; then
    warn "egress budget: ${eg_gb} GB out on $EG_IFACE in $eg_month (above warning ${EGRESS_MONTH_WARN_GB} GB; hard limit ${EGRESS_MONTH_MAX_GB} GB)${eg_note}"
  else
    ok "egress budget: ${eg_gb} GB out on $EG_IFACE in $eg_month (warning ${EGRESS_MONTH_WARN_GB} GB; hard limit ${EGRESS_MONTH_MAX_GB} GB)${eg_note}"
  fi

  eg_win=$((now - eg_p_ts))
  # Same shape as the "verdict pending" case for in-progress backup units above: an explicitly
  # skipped sample, bounded and named, not a silent pass. The 30-minute timer never lands here.
  if [ "$eg_p_ts" -eq 0 ]; then
    ok "egress rate: no previous sample to measure against - not sampled this cycle (the next run will have one)"
  elif [ "$eg_win" -lt "$EGRESS_RATE_MIN_WINDOW_S" ]; then
    ok "egress rate: window ${eg_win}s < ${EGRESS_RATE_MIN_WINDOW_S}s - too short to be meaningful, not sampled this cycle"
  else
    eg_mbit=$(awk -v d="$eg_delta" -v w="$eg_win" 'BEGIN{printf "%.3f", (d*8)/w/1000000}')
    if awk -v r="$eg_mbit" -v m="$EGRESS_RATE_MAX_MBIT" 'BEGIN{exit !(r > m)}'; then
      bad "egress rate: ${eg_mbit} Mbit/s out on $EG_IFACE over the last ${eg_win}s (limit ${EGRESS_RATE_MAX_MBIT})"
    else
      ok "egress rate: ${eg_mbit} Mbit/s out on $EG_IFACE over the last ${eg_win}s (limit ${EGRESS_RATE_MAX_MBIT})"
    fi
  fi
fi

# --- 3. established OUTBOUND connections per process ----------------------------------------------
# "Outbound" is not "established". A socket is counted only when the peer is off-box (not 127/8, not
# ::1 - those are backend->postgres and nginx->backend, which are internal) AND our local port is
# not one we listen on (a socket on 443 or 22 is somebody connecting to US, not us to them).
eg_estab=""; eg_estab_rc=0
if [ -n "$EG_ESTAB_FIX" ]; then
  if [ -r "$EG_ESTAB_FIX" ]; then eg_estab=$(cat "$EG_ESTAB_FIX"); else eg_estab_rc=3; fi
elif ! command -v ss >/dev/null 2>&1; then
  eg_estab_rc=127
else
  eg_estab=$(ss -H -tnp state established 2>/dev/null) || eg_estab_rc=4
fi
if [ "$eg_estab_rc" -ne 0 ]; then
  cant "outbound connections: could not enumerate established sockets (rc=$eg_estab_rc)"
elif [ -z "$eg_estab" ] || [ -z "$eg_listen" ]; then
  # covex-backend holds loopback sessions to postgres and kaspad at all times, so an empty table
  # here means the probe is blind, not that the box is idle.
  cant "outbound connections: the established-socket table came back empty - the probe is not observing this box"
else
  eg_lports=$(printf '%s\n' "$eg_listen" | awk "$EG_AWK_SPLIT"'$1=="tcp"{printf "%s ", portof($5)}')
  eg_counts=$(printf '%s\n' "$eg_estab" | awk -v lp="$eg_lports" "$EG_AWK_SPLIT"'
    BEGIN { n=split(lp, a, " "); for (i=1; i<=n; i++) L[a[i]]=1 }
    { pa=hostof($4); if (is_loopback(pa)) next; if (portof($3) in L) next; c[procname($5)]++ }
    END { for (p in c) printf "%s=%d ", p, c[p] }')
  eg_max=$(printf '%s\n' "$eg_counts" | tr ' ' '\n' | awk -F= 'NF==2 && $2+0>m {m=$2+0; p=$1} END{printf "%d %s", m, (p==""?"-":p)}')
  eg_maxn=${eg_max%% *}; eg_maxp=${eg_max##* }
  eg_summary=${eg_counts:-none}
  if [ "$eg_maxn" -gt "$EGRESS_MAX_CONNS_PER_PROC" ]; then
    bad "outbound connections: $eg_maxp holds $eg_maxn established outbound sockets (limit $EGRESS_MAX_CONNS_PER_PROC) [${eg_summary% }]"
  else
    ok "outbound connections: busiest is $eg_maxp at $eg_maxn (limit $EGRESS_MAX_CONNS_PER_PROC) [${eg_summary% }]"
  fi
fi

# --- 4. (deleted 2026-08-10) the resolver-failover supervisor checks ----------------------------
# The supervisor itself was deleted along with backend/src/resolver_failover.rs (owner decision:
# die fast on OUR node, never silently read from public infrastructure). With no failover there is
# no heartbeat, no PUBLIC mode and no flapping to watch: the checks that lived here would be
# permanently blind. Node death is covered by check 1 (service up), the /status stall watchdog
# (node_sync.*.stalled) and covex-node-watchdog; egress volume by the checks above.

# --- verdict -------------------------------------------------------------------------------------
echo "---"
echo "checked=$CHECKED failed=$FAILED unverified=$UNVERIFIED warnings=$WARNED"
# 20 = the 14 the pre-egress script guaranteed, plus the 4 egress checks that remain after the
# resolver-supervisor checks died with the failover (2026-08-10, section 4 above), plus the 2
# always-on deploy-freshness checks added 2026-08-10 (the 4 public-surface checks can be
# legitimately switched off, so they stay above the floor). The real count is higher; the floor
# is deliberately below it so a legitimately-skipped optional check does not fire this, while a
# block that silently stopped running does.
if [ "$CHECKED" -lt 20 ]; then
  echo "FAIL selfcheck only ran $CHECKED checks - it is not inspecting what it claims to inspect"
  exit 2
fi
# Blindness outranks failure: exit 1 says the box is wrong, exit 2 says this script cannot tell you.
[ "$UNVERIFIED" -eq 0 ] || exit 2
[ "$FAILED" -eq 0 ] || exit 1
echo "covex selfcheck PASS"
exit 0
