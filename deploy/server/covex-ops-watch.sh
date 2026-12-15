#!/bin/bash
# Watch the live service from OUTSIDE the box.
#
# Why this exists: every other alarm in this repository runs on the box. That covers a failing
# unit, a stale backup and a dead node - but not the one failure that looks exactly like health
# from the inside, because there is no inside left: the box being off, unreachable, out of disk,
# or cut off from the network. Nothing would be sent, and silence is indistinguishable from
# everything being fine.
#
# So this must run somewhere else. Its scheduled leg (a 6-hourly hosted-CI timer) retired with
# hosted CI on 2026-08-10, so TODAY NOTHING RUNS IT AUTOMATICALLY - the gap is recorded in
# ALERTING.md as an owner decision to make (an external uptime monitor, or any second machine on
# a timer running this). Until then it is a hand tool: run it from any machine with curl and
# python3, no credential needed.
#
# Deliberately narrow: it can only see what the public endpoint exposes. It is the backstop, not
# the primary.
#
# Exit codes: 0 healthy, 1 something is wrong (the caller opens an issue), 2 could not check.
set -uo pipefail

URL=${COVEX_WATCH_URL:-https://api.covex.studio/status}
MIN_TLS_DAYS=${COVEX_WATCH_MIN_TLS_DAYS:-14}
# How long a frozen tip is tolerated FROM OUT HERE before it is called an outage.
#
# This check used to fail the moment /status reported stalled=true. That was wrong, and it was
# wrong in the most expensive way: on 2026-08-08 the node was doing an initial block download after
# an unclean stop, its tip had not moved in three hours, /status said so honestly, and this file
# called a healthy box an outage. An alarm that cries wolf on a routine resync is an alarm the
# operator learns to close without reading.
#
# Telling a sync from a stall needs kaspad's journal, and this check runs off the box where
# there is no journal to read. So it does NOT try. covex-node-watchdog.sh on the box is the
# authority on that question and reports within about fifteen minutes; this stays what its header
# says it is - the backstop for total unreachability - and only calls a frozen tip an outage after
# six hours, which is longer than the watchdog's own stuck-sync ceiling and therefore only reached
# if the on-box alarm ALSO failed to reach anyone.
MAX_STALL_S=${COVEX_WATCH_MAX_STALL_S:-21600}
problems=""
note() { problems="${problems}- $1"$'\n'; }

body=$(curl -sS --max-time 25 -o /tmp/covex-watch.json -w '%{http_code}' "$URL" 2>/tmp/covex-watch.err)
rc=$?
if [ "$rc" -ne 0 ]; then
  note "\`$URL\` could not be reached at all (curl exit $rc): $(head -c 200 /tmp/covex-watch.err). The box may be down, unreachable, or the edge may be broken."
elif [ "$body" != "200" ]; then
  note "\`$URL\` returned HTTP $body."
else
  verdict=$(MAX_STALL_S="$MAX_STALL_S" python3 -c '
import json,os,sys
try: d=json.load(open(sys.argv[1]))
except Exception as e:
    print("PARSE %s"%e); raise SystemExit
p=[]
if d.get("status")!="ok":               p.append("status=%r"%d.get("status"))
if d.get("node_connected") is not True: p.append("node_connected=%r (chain reads are down: nothing can be verified on chain)"%d.get("node_connected"))
ns=(d.get("node_sync") or {}).get("mainnet")
# A missing node_sync.mainnet means this check can no longer see the thing it grades. That is a
# failure to report, not a reason to print GOOD.
if not isinstance(ns,dict):
    p.append("node_sync.mainnet is absent from the response, so sync cannot be graded from here at all")
    ns={}
if ns.get("connected") is False:        p.append("mainnet disconnected: %s"%ns.get("last_error"))
limit=int(os.environ.get("MAX_STALL_S","21600"))
if ns.get("stalled") is True:
    try: frozen=int(ns.get("tip_unchanged_secs") or 0)
    except (TypeError,ValueError): frozen=0
    if frozen > limit:
        p.append("the mainnet tip has not advanced in %dh (reason %r). That is past the point where an "
                 "initial block download explains it, AND the on-box watchdog has not resolved it."
                 %(frozen//3600, ns.get("stall_reason")))
    # Below the limit this is NOT reported as a problem. A node doing an initial block download has
    # a frozen tip for hours and is perfectly healthy; covex-node-watchdog.sh on the box can read
    # kaspad journal and tell the difference, and this check cannot.
print("BAD "+"; ".join(p) if p else "GOOD")
' /tmp/covex-watch.json 2>&1)
  case "$verdict" in
    GOOD) : ;;
    BAD*) note "the health endpoint is reachable but unhealthy: ${verdict#BAD }" ;;
    *)    note "the health endpoint returned something that is not the expected JSON ($verdict)." ;;
  esac
fi

# TLS as served to the public, which is not the same thing as the file on the box: a bad edge
# config or an unrenewed certificate at the proxy shows up here and nowhere else.
host=$(printf '%s' "$URL" | sed -E 's#^[a-z]+://##; s#/.*##; s#:.*##')
end=$(echo | timeout 25 openssl s_client -connect "$host:443" -servername "$host" 2>/dev/null \
      | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
if [ -z "$end" ]; then
  note "could not retrieve a TLS certificate from \`$host\`."
else
  days=$(( ( $(date -d "$end" +%s) - $(date -u +%s) ) / 86400 ))
  [ "$days" -gt "$MIN_TLS_DAYS" ] || note "the certificate served for \`$host\` expires in ${days}d (limit ${MIN_TLS_DAYS}d)."
fi

if [ -n "$problems" ]; then
  echo "COVEX OPS WATCH FAILED"
  printf '%s' "$problems"
  exit 1
fi
echo "covex ops watch PASS ($URL reachable, healthy, TLS ok)"
exit 0
