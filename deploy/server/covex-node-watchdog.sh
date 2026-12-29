#!/bin/bash
# Decide whether the Covex money path is actually working, and tell a human when it is not.
#
# THE MONEY PATH IS THREE THINGS: a mainnet kaspad node, Postgres, and the backend on
# 127.0.0.1:3006 behind nginx. If any of them is useless, payments are not confirmed. On
# 2026-08-04 that was true for hours while the site served perfectly, because the only thing
# anyone looked at was whether the site served.
#
# WHY THIS IS NOT `systemctl is-active`
# A process can be running and useless, and the four ways that happens do not look alike and do not
# have the same fix. This check names which one it is:
#
#   UNIT_DOWN      the unit is not running, or systemd has marked it failed.
#   NO_ANSWER      the unit is running but the health endpoint does not answer at all.
#   UNHEALTHY      it answers, and names a reason it is unhealthy.
#   CATCHING_UP    it answers, its tip is not advancing, AND that is correct behaviour because the
#                  node is doing an initial block download. NOT an outage. See below.
#   CANNOT_VERIFY  the check could not observe enough to have an opinion. This is a FAILURE, not a
#                  pass. A guard that cannot see must never report health.
#
# THE FALSE ALARM THIS FILE EXISTS TO NOT RAISE
# A Kaspa node doing an initial block download has a tip that does NOT advance, sometimes for
# hours. It is downloading and validating headers; the virtual chain it would report as "the tip"
# is not moving yet. The backend's own /status reports exactly this, honestly:
#
# "stalled": true, "stall_reason": "node_tip_frozen", "tip_unchanged_secs": 9525
#
# and that is TRUE and NOT AN OUTAGE. It was the live state of this box on 2026-08-08 after an
# unclean stop, with kaspad logging `IBD: Processed 498541 block headers (61%)` every couple of
# minutes and 400-540 headers every 10 seconds. Paging on that trains the operator to dismiss the
# alarm, and the next one - the real one - gets dismissed with it. So a frozen tip is only ever
# called an outage after this check has looked at what kaspad is actually DOING.
#
# It is also not a licence to ignore a frozen tip forever. Three separate things can still go red
# while a node is "catching up":
#   * the tip is frozen and kaspad processed ZERO blocks and ZERO headers in the work window, so it
#     is not catching up, it is wedged;
#   * kaspad has stopped logging entirely while its unit is still active;
#   * it HAS been catching up, but its own progress counter has not moved for COVEX_WD_IBD_MAX_S,
#     so the sync itself is stuck.
#
# WHERE THE ALERT GOES
# covex-notify.sh, which routes to Telegram when this project's own bot exists and to the existing
# tracked-issue alerting otherwise, and which FAILS LOUDLY when neither is available. This script
# never decides how to reach a human, and never assumes it succeeded.
#
# STATE lives in /var/lib, never /tmp: this box has an automatic RAM rescale armed that will stop
# services, power off, resize and reboot without warning. State in /tmp would reset the debounce
# on every reboot, which is exactly when a real outage is most likely.
#
# USAGE
#   covex-node-watchdog.sh                # probe, update state, notify if the rules below say so
#   covex-node-watchdog.sh --no-notify    # probe and report; never contacts anybody
#   covex-node-watchdog.sh --explain      # as above, plus the full evidence it reasoned from
#   covex-node-watchdog.sh --ack <incident-id> <primary|backup>
#   covex-node-watchdog.sh --status       # print the current persisted state and exit
#
# EXIT CODES
#   0  OK or CATCHING_UP
#   1  UNIT_DOWN, NO_ANSWER or UNHEALTHY
#   2  CANNOT_VERIFY - could not observe enough to judge
#   4  a verdict was reached and it needed to be reported, but reporting it FAILED
set -uo pipefail

STATUS_URL=${COVEX_WD_STATUS_URL:-http://127.0.0.1:3006/status}
KASPAD_UNIT=${COVEX_WD_KASPAD_UNIT:-covex-kaspad.service}
BACKEND_UNIT=${COVEX_WD_BACKEND_UNIT:-covex-backend.service}
EXTRA_UNITS=${COVEX_WD_EXTRA_UNITS:-}
STATE_DIR=${COVEX_WD_STATE:-/var/lib/covex-node-watchdog}
NOTIFY=${COVEX_WD_NOTIFY:-/usr/local/sbin/covex-notify.sh}
BACKUP_NOTIFY=${COVEX_WD_BACKUP_NOTIFY:-}
FIXTURE=${COVEX_WD_FIXTURE_DIR:-}

# ---- thresholds, and why they are these numbers -------------------------------------------------
# FAIL_THRESHOLD x the timer interval is how long something must be continuously broken before a
# human is woken. The timer ships at 5 minutes (covex-node-watchdog.timer), so 3 consecutive bad
# probes is 15 minutes. Measured justification, not a guess:
#   * this box has an automatic RAM rescale armed that stops services, powers off, resizes and
#     reboots. A full reboot plus kaspad and Postgres coming back is minutes, not fifteen.
#   * a frontend deploy reloads nginx and a backend deploy restarts covex-backend; both are
#     seconds, and both would page on a threshold of 1.
#   * the failure this is actually for lasted HOURS (2026-08-04). Fifteen minutes of delay costs
#     nothing against that, and buys immunity to every routine bounce above.
FAIL_THRESHOLD=${COVEX_WD_FAIL_THRESHOLD:-3}
# Re-notify ceiling. covex-alert.sh already uses 6h between repeat comments on one open issue, and
# using a different number here would mean two alerters disagreeing about how often is too often.
# MAX_NOTIFY caps a single continuous incident at 4 messages (about 24h) and then goes quiet until
# the verdict CHANGES - because after a day of the same message, more of it is not information.
# A verdict change resets the count, so a NEW problem always pages immediately.
RENOTIFY_S=${COVEX_WD_RENOTIFY_S:-21600}
MAX_NOTIFY=${COVEX_WD_MAX_NOTIFY:-4}
# kaspad logs a "Processed N blocks and M headers in the last 10.00s" line every 10 seconds while
# it is doing chain work. 180s is eighteen of those, so an empty window is not a scheduling
# accident. Measured on this box: 400-540 headers per 10s line during IBD.
IBD_WORK_S=${COVEX_WD_IBD_WORK_S:-180}
# The "IBD: Processed N block headers (P%)" progress line is much rarer. Measured on this box:
# 05:53:36 then 05:56:16, so about 160 seconds apart at 60% and slowing as batches get bigger.
# 1800s is a wide margin over that and still far shorter than any real outage.
IBD_MARKER_S=${COVEX_WD_IBD_MARKER_S:-1800}
# How long "catching up" may last with NO measurable progress before it is called stuck. A full
# mainnet IBD on this hardware is many hours, so this must not be short. 6h with a completely
# static progress counter is not a slow sync, it is a hung one.
IBD_MAX_S=${COVEX_WD_IBD_MAX_S:-21600}
# The indexer running behind the node it is reading. Kaspa mainnet is ~10 DAA/s, so 20000 DAA is
# roughly half an hour of lag: slow enough not to fire on a restart backlog, short enough that a
# payment confirmed half an hour late is still noticed the same day.
MAX_BEHIND_DAA=${COVEX_WD_MAX_BEHIND_DAA:-20000}

# Serialize a human acknowledgment with the timer's atomic state updates.
# Only the incident ID and on-call role are recorded.
ACK=0
if [ "${1:-}" = "--ack" ]; then
  [ "$#" -eq 3 ] || exit 64
  ACK=1
  ACK_ID=$2
  ACK_ROLE=$3
  shift 3
fi
DO_NOTIFY=1
EXPLAIN=0
for a in "$@"; do
  case "$a" in
    --no-notify) DO_NOTIFY=0 ;;
    --explain)   EXPLAIN=1 ;;
    --status)    cat "$STATE_DIR/state.json" 2>/dev/null || echo '{"note":"no state yet"}'; exit 0 ;;
    -h|--help)   sed -n '2,55p' "$0"; exit 0 ;;
    *) echo "covex-node-watchdog: unknown argument '$a'" >&2; exit 64 ;;
  esac
done

mkdir -p "$STATE_DIR" 2>/dev/null || { echo "covex-node-watchdog: cannot create $STATE_DIR" >&2; exit 2; }
chmod 700 "$STATE_DIR" 2>/dev/null || true
exec 9>"$STATE_DIR/probe.lock" || exit 2
flock -w 30 9 || exit 2
if [ "$ACK" = 1 ]; then
  python3 - "$STATE_DIR/state.json" "$ACK_ID" "$ACK_ROLE" <<'PY'
import json, os, sys, tempfile, time
path, identity, role = sys.argv[1:]
if not os.path.isfile(path): sys.exit(1)
with open(path) as src:
    state = json.load(src)
incident = state.get("incident", {})
if not identity or incident.get("id") != identity or role not in ("primary", "backup"):
    sys.exit(1)
if incident.get("acknowledged") or incident.get("restored"):
    sys.exit(1)
incident.update(role=role, acknowledged=int(time.time()))
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path))
with os.fdopen(fd, "w") as out:
    json.dump(state, out, indent=1)
    out.flush()
    os.fsync(out.fileno())
os.replace(tmp, path)
print("Acknowledged", identity, role)
PY
  exit "$?"
fi
WORK=$(mktemp -d) || { echo "covex-node-watchdog: mktemp -d failed" >&2; exit 2; }
trap 'rm -rf "$WORK"' EXIT

# =================================================================================================
# GATHER. Nothing here decides anything; it only writes down what it saw. The decision is one
# python program below, which reads only these files - so the selftest can hand it fixtures and
# exercise every branch without a node, a systemd or a network.
# =================================================================================================
if [ -n "$FIXTURE" ]; then
  # Explicit, loud, and impossible to mistake for a live verdict. Used by the selftest only.
  echo "### FIXTURE MODE: reading $FIXTURE, NOT the live box. This verdict describes nothing real."
  for f in units.txt status.code status.json journal_work.txt journal_marker.txt journal_any.txt; do
    cp "$FIXTURE/$f" "$WORK/$f" 2>/dev/null || : > "$WORK/$f"
  done
else
  # ---- units --------------------------------------------------------------------------------
  # A unit that is not installed is not a failure; a unit that is installed and not running is.
  # Postgres' unit name carries its major version, so it is discovered rather than hardcoded: a
  # hardcoded postgresql@17-main would have silently checked nothing after the upgrade to 18.
  PG_UNIT=$(systemctl list-units --type=service --all --no-legend 'postgresql@*' 2>/dev/null \
            | awk '{print $1}' | head -1)
  : > "$WORK/units.txt"
  for u in "$BACKEND_UNIT" "$KASPAD_UNIT" ${PG_UNIT:-} $EXTRA_UNITS; do
    [ -n "$u" ] || continue
    systemctl cat "$u" >/dev/null 2>&1 || { printf '%s\tNOT_INSTALLED\t-\n' "$u" >> "$WORK/units.txt"; continue; }
    st=$(systemctl is-active "$u" 2>/dev/null || true)
    sub=$(systemctl show -p SubState --value "$u" 2>/dev/null || true)
    printf '%s\t%s\t%s\n' "$u" "${st:-unknown}" "${sub:-unknown}" >> "$WORK/units.txt"
  done

  # ---- health endpoint ------------------------------------------------------------------------
  # -o to a file and -w the code, so a non-200 body is still available to quote and an empty body
  # is distinguishable from a failed connection.
  code=$(curl -sS --max-time 10 -o "$WORK/status.json" -w '%{http_code}' "$STATUS_URL" 2>"$WORK/curl.err")
  crc=$?
  if [ "$crc" -ne 0 ]; then printf 'CURL_RC=%s %s\n' "$crc" "$(head -c 200 "$WORK/curl.err")" > "$WORK/status.code"
  else printf '%s\n' "$code" > "$WORK/status.code"; fi

  # ---- kaspad's own account of itself ------------------------------------------------------------
  # journal_any is the READABILITY probe and it matters more than it looks. Run as a non-root user,
  # `journalctl -u covex-kaspad.service` prints NOTHING and exits 0. Not an error - silence. Without
  # this probe a permission problem would look exactly like a node that has stopped logging, and the
  # check would confidently report the wrong outage. If journal_any is empty the verdict is
  # CANNOT_VERIFY and nothing else.
  journalctl -u "$KASPAD_UNIT" -n 1 --no-pager -o cat            > "$WORK/journal_any.txt"    2>/dev/null || : > "$WORK/journal_any.txt"
  journalctl -u "$KASPAD_UNIT" --since "-${IBD_WORK_S}s"   --no-pager -o cat > "$WORK/journal_work.txt"   2>/dev/null || : > "$WORK/journal_work.txt"
  journalctl -u "$KASPAD_UNIT" --since "-${IBD_MARKER_S}s" --no-pager -o cat > "$WORK/journal_marker.txt" 2>/dev/null || : > "$WORK/journal_marker.txt"
fi

# =================================================================================================
# DECIDE.
# =================================================================================================
# Exported, not interpolated: a threshold spliced into the program text would be a shell quoting
# bug waiting to happen, and the evaluator must be runnable against fixtures with the same values.
export IBD_WORK_S IBD_MARKER_S IBD_MAX_S MAX_BEHIND_DAA STATUS_URL
python3 - "$WORK" "$STATE_DIR/state.json" > "$WORK/verdict.json" <<'PY'
import json, os, re, sys, time

work, statefile = sys.argv[1], sys.argv[2]
def read(n):
    try:
        with open(os.path.join(work, n), encoding="utf-8", errors="replace") as f: return f.read()
    except OSError: return ""

env = os.environ
def num(n, d):
    try: return int(env.get(n, d))
    except ValueError: return int(d)

IBD_WORK_S      = num("IBD_WORK_S", 180)
IBD_MARKER_S    = num("IBD_MARKER_S", 1800)
IBD_MAX_S       = num("IBD_MAX_S", 21600)
MAX_BEHIND_DAA  = num("MAX_BEHIND_DAA", 20000)
now = int(time.time())

evidence = []
def ev(k, v): evidence.append((k, str(v)))

# ---- 1. units -----------------------------------------------------------------------------------
down = []
for line in read("units.txt").splitlines():
    if not line.strip(): continue
    parts = line.split("\t")
    unit, state = parts[0], (parts[1] if len(parts) > 1 else "unknown")
    sub = parts[2] if len(parts) > 2 else "-"
    ev("unit " + unit, state + "/" + sub)
    if state == "NOT_INSTALLED":  continue
    if state != "active":         down.append("%s is %s (%s)" % (unit, state, sub))

# ---- 2. did the endpoint answer -------------------------------------------------------------------
code = read("status.code").strip()
ev("status http", code if re.fullmatch(r"[0-9]{3}",code) else "unreachable")

# ---- 3. can we read kaspad's journal at all -------------------------------------------------------
# Done before any verdict that would depend on the journal, because "I cannot see" outranks
# "I saw nothing".
journal_readable = bool(read("journal_any.txt").strip())
ev("kaspad journal readable", journal_readable)

verdict, reason, detail = None, None, []

if down:
    verdict, reason = "UNIT_DOWN", "a unit of the money path is not running"
    detail = down
elif code.startswith("CURL_RC=") or code != "200":
    verdict = "NO_ANSWER"
    reason  = "the units are running but the health endpoint did not answer with 200"
    detail  = ["Local status probe failed"]
else:
    raw = read("status.json")
    try:
        d = json.loads(raw)
        if not isinstance(d, dict): raise ValueError("top level is not an object")
    except Exception as e:
        # A 200 that is not the JSON this check understands is NOT health. This is the branch that
        # stops the whole file becoming vacuous the day the endpoint changes shape.
        verdict = "CANNOT_VERIFY"
        reason  = "the health endpoint answered 200 but not with JSON this check understands"
        detail  = ["Invalid status response"]
        d = None
    if d is not None:
        sync = d.get("node_sync")
        ns = sync.get("mainnet") if isinstance(sync, dict) else None
        # Every field this check reasons from must EXIST. Missing means the contract changed and
        # the check is now blind; blind is CANNOT_VERIFY, never OK.
        missing = [k for k in ("status", "node_connected") if k not in d]
        if not isinstance(ns, dict):
            missing.append("node_sync.mainnet")
        else:
            missing += ["node_sync.mainnet." + k for k in ("stalled", "connected", "tip_unchanged_secs", "behind_daa") if k not in ns]
            if not all(type(value) is bool for value in (d.get("node_connected"), ns.get("connected"), ns.get("stalled"))):
                missing.append("boolean connection and stall fields")
            if not all(type(ns.get(k)) is int for k in ("tip_unchanged_secs", "behind_daa", "last_ok_age_secs")):
                missing.append("integer age and backlog fields")
            # Keep historical frozen-tip evidence usable for the IBD check.
            # Only a complete current observation can announce a recovery.
            if ns.get("stalled") is False:
                if not all(type(v) is bool for v in (d.get("submit_ready"), ns.get("submit_ready"),
                                                     ns.get("chain_ready"))):
                    missing.append("aggregate and mainnet readiness fields")
                if not all(type(ns.get(k)) is int for k in ("tip_daa", "scanned_daa", "scanned_unchanged_secs")):
                    missing.append("mainnet scan progress")
        if missing:
            verdict = "CANNOT_VERIFY"
            reason  = "the health endpoint no longer reports the fields this check reads"
            detail  = ["missing: " + ", ".join(missing)]
        else:
            stall = ns.get("stall_reason")
            if stall not in ("", "disconnected", "node_tip_frozen", "indexer_frozen"):
                stall = "unspecified"
            ev("status.status", "ok" if d.get("status") == "ok" else "unexpected")
            ev("node_connected", d.get("node_connected"))
            ev("mainnet.connected", ns.get("connected"))
            ev("mainnet.stalled", ns.get("stalled"))
            ev("mainnet.stall_reason", stall)
            ev("mainnet.tip_unchanged_secs", ns["tip_unchanged_secs"])
            ev("mainnet.behind_daa", ns["behind_daa"])
            ev("mainnet.last_ok_age_secs", ns["last_ok_age_secs"])
            ev("mainnet.submit_ready", ns.get("submit_ready") is True)

            problems = []
            if d.get("status") != "ok":
                problems.append("health status is not ok")
            if not d["node_connected"] or not ns["connected"]:
                problems.append("the mainnet node connection is down")
            if not 0 <= ns["last_ok_age_secs"] < 180:
                problems.append("the latest node observation is stale")
            if not ns["stalled"]:
                # Match the backend's chain guard. Do not recover from
                # conflicting status fields or an out-of-date scanner.
                gap = ns["tip_daa"] - ns["scanned_daa"]
                if (d.get("network") != "mainnet" or not d["submit_ready"] or not ns["submit_ready"]
                        or not ns["chain_ready"] or ns.get("submit_policy") != "covex.chain-observation.v1"
                        or ns.get("last_error") != "" or stall or not 0 <= ns["tip_unchanged_secs"] <= 600):
                    problems.append("waiting for verified chain advancement before submission")
                if (ns["scanned_daa"] <= 0 or not 0 <= gap == ns["behind_daa"] <= 20000
                        or ns["scanned_unchanged_secs"] < 0 or (gap > 2000 and ns["scanned_unchanged_secs"] > 300)):
                    problems.append("mainnet scan is stale or inconsistent")
            if stall == "indexer_frozen":
                problems.append("the mainnet indexer stopped making progress")
            behind = ns["behind_daa"]
            if behind > MAX_BEHIND_DAA:
                problems.append("the indexer is %d DAA behind the node (limit %d): payments are being confirmed late" % (behind, MAX_BEHIND_DAA))

            if problems:
                verdict, reason, detail = "UNHEALTHY", "the service answered and named what is wrong", problems
            elif ns.get("stalled") is True:
                # ------------------------------------------------------------------------------
                # THE DISCRIMINATOR. A frozen tip is a QUESTION, not an answer.
                # ------------------------------------------------------------------------------
                if not journal_readable:
                    verdict = "CANNOT_VERIFY"
                    reason  = "the tip is frozen and kaspad's journal cannot be read, so this check cannot tell a sync from a stall"
                    detail  = ["run this as root; a non-root journalctl prints nothing and exits 0, which is silence, not health"]
                else:
                    wtxt = read("journal_work.txt")
                    mtxt = read("journal_marker.txt")
                    blocks = headers = 0
                    for b, h in re.findall(r"Processed\s+(\d+)\s+blocks?\s+and\s+(\d+)\s+headers", wtxt):
                        blocks += int(b); headers += int(h)
                    marks = re.findall(r"IBD:\s*Processed\s+(\d+)\s+block headers\s*\((\d+)%\)", mtxt)
                    ev("kaspad blocks processed in %ds" % IBD_WORK_S, blocks)
                    ev("kaspad headers processed in %ds" % IBD_WORK_S, headers)
                    ev("kaspad IBD markers in %ds" % IBD_MARKER_S, len(marks))
                    if marks: ev("kaspad IBD latest", "%s headers (%s%%)" % marks[-1])

                    stall_secs = ns.get("tip_unchanged_secs")
                    if blocks + headers == 0 and not wtxt.strip():
                        verdict = "UNHEALTHY"
                        reason  = "the tip is frozen and kaspad has written nothing to its journal"
                        detail  = ["tip unchanged for %ss" % stall_secs,
                                   "kaspad produced no log output at all in the last %ds while its unit is active" % IBD_WORK_S,
                                   "a live kaspad logs every 10s, so this is a wedged process, not a sync"]
                    elif blocks + headers == 0:
                        verdict = "UNHEALTHY"
                        reason  = "the tip is frozen and kaspad is doing no chain work: this is a real stall"
                        detail  = ["tip unchanged for %ss" % stall_secs,
                                   "0 blocks and 0 headers processed in the last %ds" % IBD_WORK_S,
                                   "stall_reason from the backend: %s" % stall]
                    elif marks:
                        verdict = "CATCHING_UP"
                        reason  = "the tip is frozen because kaspad is doing an initial block download, which is correct"
                        detail  = ["IBD progress: %s block headers (%s%%)" % marks[-1],
                                   "%d headers and %d blocks processed in the last %ds" % (headers, blocks, IBD_WORK_S),
                                   "tip unchanged for %ss, which is EXPECTED during IBD and is not an outage" % stall_secs]
                        # The progress metric that the stuck-sync ceiling watches.
                        globals()["progress_value"] = "ibd:" + marks[-1][0]
                    else:
                        verdict = "CATCHING_UP"
                        reason  = "the tip is frozen but kaspad is actively processing chain data"
                        detail  = ["%d blocks and %d headers in the last %ds, with no IBD progress line in the last %ds" % (blocks, headers, IBD_WORK_S, IBD_MARKER_S),
                                   "tip unchanged for %ss" % stall_secs,
                                   "this is treated as catching up, and the no-progress ceiling below will call it stuck if it never ends"]
                        globals()["progress_value"] = "daa:%s" % ns.get("scanned_daa")
            else:
                verdict, reason, detail = "OK", "node connected, indexer level with the node, tip advancing", []

if verdict is None:
    verdict, reason, detail = "CANNOT_VERIFY", "the check reached its end without forming a verdict", []

# ---- 4. persisted state, the debounce, and the stuck-sync ceiling ---------------------------------
try:
    with open(statefile, encoding="utf-8") as f: st = json.load(f)
    if not isinstance(st, dict): st = {}
except Exception:
    st = {}

pv = globals().get("progress_value")
if verdict == "CATCHING_UP":
    if pv is not None and pv != st.get("progress_value"):
        st["progress_value"] = pv
        st["progress_changed_at"] = now
    st.setdefault("progress_value", pv)
    st.setdefault("progress_changed_at", now)
    stuck_for = now - int(st.get("progress_changed_at") or now)
    ev("catching up with unchanged progress for", "%ds" % stuck_for)
    if stuck_for > IBD_MAX_S:
        verdict = "UNHEALTHY"
        reason  = "kaspad has been catching up for %dh with no measurable progress" % (stuck_for // 3600)
        detail  = ["progress metric %r has not moved since %s" % (st.get("progress_value"),
                    time.strftime("%FT%TZ", time.gmtime(int(st.get("progress_changed_at") or now)))),
                   "a slow sync moves. This one is not moving, so it is not a sync."]
else:
    st.pop("progress_value", None)
    st.pop("progress_changed_at", None)

bad = verdict in ("UNIT_DOWN", "NO_ANSWER", "UNHEALTHY", "CANNOT_VERIFY")
incident = st.get("incident", {})
if (bad and (not incident or incident.get("restored"))) or (not incident and st.get("notified_count")):
    import uuid
    incident = {"id": "covex-node-" + uuid.uuid4().hex[:16], "opened": now,
                "backup_delivered": 0}
    st["incident"] = incident
# Debounce belongs to each failure class. Delivery and acknowledgment belong
# to the whole incident, even across a single different failure or a sync.
delivered = bool(incident.get("primary_delivered") or incident.get("backup_delivered")
                 or st.get("notified_count"))
recovered = verdict == "OK" and bool(incident) and not incident.get("restored")
if recovered and not delivered:
    # A transient fault that never paged is over. Do not reuse its ID.
    incident["restored"] = now

prev_verdict = st.get("verdict")
if bad:
    st["consecutive_bad"] = int(st.get("consecutive_bad") or 0) + 1 if prev_verdict == verdict else 1
    if prev_verdict != verdict:
        # A DIFFERENT problem is new information and must be allowed to page immediately.
        st["notified_count"] = 0
        st["last_notify"] = 0
        st["bad_since"] = now
    st.setdefault("bad_since", now)
else:
    st["consecutive_bad"] = 0

st["verdict"], st["reason"], st["detail"] = verdict, reason, detail
st["last_run"] = now
st["evidence"] = evidence

json.dump({"state": st, "verdict": verdict, "reason": reason, "detail": detail,
           "evidence": evidence, "bad": bad, "prev_verdict": prev_verdict or "none",
           "was_notified": int(st.get("notified_count") or 0),
           "last_notify": int(st.get("last_notify") or 0),
           "bad_since": int(st.get("bad_since") or 0),
           "consecutive_bad": int(st.get("consecutive_bad") or 0),
           "recovered": bool(recovered and delivered)},
          sys.stdout)
PY
prc=$?
if [ "$prc" -ne 0 ] || [ ! -s "$WORK/verdict.json" ]; then
  echo "covex-node-watchdog: the evaluator itself failed (exit $prc). This is CANNOT VERIFY, not a pass." >&2
  exit 2
fi

jget() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); v=d
for k in sys.argv[2].split("."): v=v[k]
print(v)' "$WORK/verdict.json" "$1"; }

VERDICT=$(jget verdict)
REASON=$(jget reason)
BAD=$(jget bad)
CONSEC=$(jget consecutive_bad)
NOTIFIED=$(jget was_notified)
LAST_NOTIFY=$(jget last_notify)
RECOVERED=$(jget recovered)

# ---- the human-readable report ------------------------------------------------------------------
{
  printf '%s: %s\n' "$VERDICT" "$REASON"
  python3 -c 'import json,sys
d=json.load(open(sys.argv[1]))
for line in d["detail"]: print("  - " + line)' "$WORK/verdict.json"
  if [ "$EXPLAIN" = "1" ]; then
    echo "  evidence:"
    python3 -c 'import json,sys
d=json.load(open(sys.argv[1]))
for k,v in d["evidence"]: print("    %-38s %s" % (k, v))' "$WORK/verdict.json"
  fi
} | tee "$WORK/report.txt"

# =================================================================================================
# NOTIFY. Decided here rather than in the evaluator so that a failure to REACH a human is itself a
# non-zero exit, and so that the persisted state is only advanced once the message has actually
# gone out - a notification that failed must be retried, not recorded as sent.
# =================================================================================================
NOW=$(date -u +%s)
should_notify=0
notify_kind=""

if [ "$RECOVERED" = "True" ]; then
  should_notify=1; notify_kind="recovery"
elif [ "$BAD" = "True" ] && [ "$CONSEC" -ge "$FAIL_THRESHOLD" ]; then
  if [ "$NOTIFIED" -eq 0 ]; then
    should_notify=1; notify_kind="first"
  elif [ "$NOTIFIED" -lt "$MAX_NOTIFY" ] && [ $(( NOW - LAST_NOTIFY )) -ge "$RENOTIFY_S" ]; then
    should_notify=1; notify_kind="repeat"
  fi
fi

commit_state() { # commit_state <notified_count> <last_notify> [restored]
  python3 - "$WORK/verdict.json" "$STATE_DIR/state.json" "$1" "$2" "$notify_kind" "${primary_ok:-}" "${backup_ok:-}" "${3:-}" <<'PY'
import json, os, sys, tempfile
kind, primary, backup, completed = sys.argv[5:]
src, dst, ncount, lastn = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
st = json.load(open(src))["state"]
if "incident" in st and kind:
    incident = st["incident"]
    stamp = int(st["last_run"])
    if kind == "recovery":
        if completed == "restored":
            incident["restored"] = stamp
    elif primary == "0":
        incident.setdefault("primary_failed", stamp)
    elif primary == "1":
        incident.setdefault("primary_delivered", stamp)
    if backup == "1" and kind != "recovery":
        incident["backup_delivered"] = incident.get("backup_delivered") or stamp
st["notified_count"] = ncount
st["last_notify"] = lastn
# Atomic: the box can lose power mid-write during a RAM rescale, and a truncated state file on the
# next run would read as a fresh install - resetting the debounce in the middle of a real outage.
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(dst) or ".")
with os.fdopen(fd, "w", encoding="utf-8") as f:
    json.dump(st, f, indent=1); f.flush(); os.fsync(f.fileno())
os.replace(tmp, dst)
os.chmod(dst, 0o600)
PY
}

if [ "$should_notify" -eq 1 ] && [ "$DO_NOTIFY" -eq 1 ]; then
  incident_id=$(jget state.incident.id) || exit 2
  {
    echo "Incident $incident_id"
    if [ "$notify_kind" = "recovery" ]; then
      echo "The Covex money path is healthy again."
    else
      echo "The Covex money path is not working."
    fi
    echo
    echo "verdict: $VERDICT"
    echo "reason:  $REASON"
    echo
    cat "$WORK/report.txt"
    echo
    echo "consecutive bad probes: $CONSEC (threshold $FAIL_THRESHOLD)"
    echo "checked at $(date -u +%FT%TZ) by covex-node-watchdog.sh"
    echo
    echo "evidence:"
    python3 -c 'import json,sys
d=json.load(open(sys.argv[1]))
for k,v in d["evidence"]: print("  %-38s %s" % (k, v))' "$WORK/verdict.json"
  } > "$WORK/notify-body.txt"

  # STABLE title per condition: it is the de-duplication key on the issue side, so the changing
  # numbers stay in the body. A title with a timestamp opens a fresh issue every six hours.
  if [ "$notify_kind" = "recovery" ]; then
    SUBJ="covex money path RECOVERED (was: $(jget prev_verdict))"
  else
    SUBJ="covex money path $VERDICT"
  fi

  primary_ok=0
  backup_ok=0
  if [ -x "$NOTIFY" ] && "$NOTIFY" --subject "$SUBJ" --body-file "$WORK/notify-body.txt" --fingerprint "covex-money-path"; then
    primary_ok=1
  fi
  # The independent destination receives only the short controlled summary.
  # A primary failure remains visible to systemd even if the backup works.
  if [ "$primary_ok" = 0 ] || { [ "$notify_kind" = recovery ] && [ "$(jget state.incident.backup_delivered)" -gt 0 ]; }; then
    if [ "$notify_kind" = recovery ]; then
      backup_subject="covex node RECOVERED $incident_id"
    else
      backup_subject="covex node DELIVERY FAILED $incident_id"
    fi
    printf '%s\nCondition %s. Verify local status and acknowledge the incident.\n' "$backup_subject" "$VERDICT" > "$WORK/backup.txt"
    if [ -n "$BACKUP_NOTIFY" ] && [ "$BACKUP_NOTIFY" != "$NOTIFY" ] && [ -x "$BACKUP_NOTIFY" ] &&
      "$BACKUP_NOTIFY" --subject "$backup_subject" --body-file "$WORK/backup.txt" --fingerprint "covex-node-backup"; then
      backup_ok=1
    fi
  fi
  if [ "$notify_kind" = recovery ] && [ "$(jget state.incident.backup_delivered)" -gt 0 ] && [ "$backup_ok" = 0 ]; then
    commit_state "$NOTIFIED" "$LAST_NOTIFY" || exit 2
    echo "covex-node-watchdog: recovery could not reach prior backup, retrying" >&2
    exit 4
  fi
  if [ "$primary_ok" = 1 ] || [ "$backup_ok" = 1 ]; then
    if [ "$notify_kind" = recovery ]; then commit_state 0 0 restored || exit 2
    else commit_state $(( NOTIFIED + 1 )) "$NOW" || exit 2; fi
    echo "covex-node-watchdog: notified ($notify_kind) $incident_id"
  else
    commit_state "$NOTIFIED" "$LAST_NOTIFY" || exit 2
    echo "covex-node-watchdog: NOTIFICATION FAILED. Nobody has been told. Retrying." >&2
  fi
  [ "$primary_ok" = 1 ] || exit 4
else
  [ "$should_notify" -eq 1 ] && echo "covex-node-watchdog: --no-notify, so nothing was sent"
  commit_state "$NOTIFIED" "$LAST_NOTIFY" || exit 2
fi

case "$VERDICT" in
  OK|CATCHING_UP) exit 0 ;;
  CANNOT_VERIFY)  exit 2 ;;
  *)              exit 1 ;;
esac
