#!/bin/bash
# Turn a failure on this box into something a human actually sees.
#
# Why this exists: every gate on this box wrote its verdict to a status file or a journal line and
# then stopped. A failed backup, a stalled node, an expired certificate - all of it sat there being
# correct and unread. On 2026-08-04 payment verification was down for hours while the site served
# normally; the journal knew, nobody did. A check nobody reads is not a check.
#
# What it does: opens (or updates) an issue in this project's OWN private repository, using this
# project's OWN token. GitHub then does the notifying. No new service, no new account, no mail
# server, no third party that has to be signed up for or paid.
#
# IDENTITY RULE (deploy/EGRESS.md): the token, the account and the User-Agent below are Covex-only.
# Nothing here may ever be shared with any other thing the operator runs - a shared alert channel
# would tie the identities together at the exact moment something is going wrong and being looked at.
#
# CREDENTIAL: read from $CREDENTIALS_DIRECTORY, never from the environment and never from a
# plaintext file on disk. systemd decrypts it into a private tmpfs for this process only. See
# covex-alert@.service for the one-time install command.
#
# DELIVERY IS NOT ASSUMED. If GitHub is unreachable the payload is spooled to disk and this exits
# non-zero; every later run drains the spool first. The spool depth and the last delivery verdict
# are themselves checked by covex-selfcheck.sh, so "the alerter is broken" is itself an alertable
# condition rather than a second silent failure stacked on the first.
#
# Exit codes: 0 delivered (or deliberately suppressed by cooldown), 1 could not deliver (spooled).
set -uo pipefail

REPO_SLUG="CovexStudio/covex"
API="https://api.github.com"
UA="covex-box-alert"          # Covex-only identity. Never reuse this string anywhere else.
LABEL="ops-alert"
STATE=/var/lib/covex-alert
SPOOL="$STATE/spool"
DELIVERY="$STATE/last-delivery.txt"
COOLDOWN_S=${COVEX_ALERT_COOLDOWN_S:-21600}   # 6h between repeat comments on an already-open issue
HOST=$(hostname -s 2>/dev/null || echo unknown)

mkdir -p "$SPOOL" || { echo "cannot create $SPOOL" >&2; exit 1; }
chmod 700 "$STATE" "$SPOOL" 2>/dev/null

log() { echo "covex-alert: $*"; }
fail_delivery() {
  printf 'FAIL %s %s\n' "$(date -u +%FT%TZ)" "$1" > "$DELIVERY"
  echo "covex-alert: DELIVERY FAILED: $1" >&2
}

# ---- the token ------------------------------------------------------------------------------
# Two sources, in order: a credential systemd already unsealed for us, else decrypt the sealed file
# ourselves. The second path is why the unit does not declare LoadCredentialEncrypted= - a missing
# credential must not stop this script from running, because this script is what turns a silent
# failure into a visible one. A missing token is recorded as a delivery FAILURE, not ignored.
CRED_FILE=${COVEX_ALERT_CRED:-/etc/covex/covex-alert-token.cred}
TOKEN=""
if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -r "$CREDENTIALS_DIRECTORY/covex_alert_token" ]; then
  TOKEN=$(tr -d '\r\n' < "$CREDENTIALS_DIRECTORY/covex_alert_token")
elif [ -r "$CRED_FILE" ]; then
  TOKEN=$(systemd-creds decrypt --name=covex_alert_token "$CRED_FILE" - 2>/dev/null | tr -d '\r\n')
fi

# ---- redaction ------------------------------------------------------------------------------
# Journal tails are pasted into the issue body. Backend logs, connection strings and drill output
# can carry secrets, and an alert that leaks a credential while reporting an outage has made the
# outage worse. Strip the shapes we know we run.
redact() {
  sed -E \
    -e 's#gh[pousr]_[A-Za-z0-9]{16,}#***REDACTED-TOKEN***#g' \
    -e 's#github_pat_[A-Za-z0-9_]{20,}#***REDACTED-TOKEN***#g' \
    -e 's#AGE-SECRET-KEY-[A-Z0-9]+#***REDACTED-AGE-IDENTITY***#g' \
    -e 's#postgres(ql)?://[^[:space:]"]+#postgres://***REDACTED***#g' \
    -e 's#[Bb]earer[[:space:]]+[A-Za-z0-9._~+/-]{20,}#Bearer ***REDACTED***#g' \
    -e 's#(-----BEGIN [A-Z ]*PRIVATE KEY-----).*#\1 ***REDACTED***#g' \
    -e 's#[0-9]{6,12}:[A-Za-z0-9_-]{30,}#***REDACTED-BOT-TOKEN***#g' \
    -e 's#\b(password|passwd|secret|token|api[_-]?key|apikey|seed|seedphrase|mnemonic|private[_-]?key)\b[[:space:]]*[=:].*#\1=***REDACTED***#gI' \
    -e 's#\b(password|passwd|secret|token|api[_-]?key|apikey|seed|seedphrase|mnemonic|private[_-]?key)\b[[:space:]]+[A-Za-z0-9._/+-]{8,}#\1=***REDACTED***#gI'
}
# The last two rules are a FIX, not a tidy-up. The single rule they replaced looked equivalent and
# was not: on `password = hunter2` it matched "password", the space, and the "=" as the value, and
# produced `password=***REDACTED***  hunter2`. The alert said REDACTED and still carried the
# secret. Found by covex-notify.sh --self-test, which feeds the redactor a body full of real secret
# shapes and greps the output for each one; run it after touching anything above.

# ---- payload construction --------------------------------------------------------------------
# ---- what is failing, and whether we have already said so -------------------------------------
#
# THE PROBLEM THESE TWO SOLVE. An alert is identified by its UNIT, so every failure of
# covex-selfcheck.service carries the same title and the same cooldown key whichever of its
# thirty-odd checks failed. While one check stays red - a refusing unit, say - a NEW and
# unrelated failure inside the same self-check is matched to the already-open issue and dropped
# for the whole cooldown, and the delivery record for that run reads PASS. The alarm is loudest
# exactly when it has least to say, and silent when something new breaks.
#
# The cooldown is still right for what it was written for, which is a condition that has not
# changed repeating itself. A DIFFERENT set of failures is a different condition and must not be
# suppressed by a timer started for the old one.
#
# Both functions below are PURE: no network, no filesystem, no clock. The selftest drives them
# directly, the same way the reclassify pass exposes its verdict, because a decision that can
# only be reached by standing up a fake GitHub is a decision nobody will ever test.

# condition_digest: read a body on stdin, print a stable digest of WHAT is failing.
#
# Only the FAIL lines count. Everything else in a body moves every run - timestamps, journal
# tails, durations - and hashing any of it would make every run look like a new condition and
# turn the cooldown off altogether. Digits are normalised so a disk creeping from 91% to 92% is
# the same condition rather than a fresh alert every half hour, and the set is sorted and
# deduplicated so the order the checks happen to run in cannot change the answer.
#
# A body with no FAIL lines digests to the same constant every time, which is deliberate: it
# reproduces the old behaviour exactly for every caller whose body does not name its failures.
condition_digest() {
  grep -E '^[[:space:]]*FAIL' 2>/dev/null \
    | sed -e 's/[0-9][0-9]*/N/g' -e 's/[[:space:]][[:space:]]*/ /g' -e 's/^ //' -e 's/ $//' \
    | sort -u \
    | sha256sum | cut -c1-16
}

# cooldown_verdict <last_ts> <now> <prev_condition> <new_condition> <cooldown_s>
#
# Prints "suppress" or "deliver". Suppress ONLY when all three hold: we have delivered before,
# we are still inside the window, and what is failing is the same as what was failing then.
# Any change in the failing set delivers immediately, which is the whole point.
#
# An empty last_ts means nothing has ever been delivered for this alert, so there is no window
# to be inside and the answer is always deliver. A state file written before this function
# existed holds only a timestamp, so prev_condition reads empty; that compares unequal to any
# real digest and the first alert after an upgrade is delivered rather than swallowed, which is
# the safe direction to be wrong in.
cooldown_verdict() {
  local last_ts="${1:-}" now="${2:-0}" prev_cond="${3:-}" new_cond="${4:-}" window="${5:-0}"
  case "$last_ts" in
    '' | *[!0-9]* ) printf 'deliver'; return 0 ;;
  esac
  [ "$prev_cond" = "$new_cond" ] || { printf 'deliver'; return 0; }
  if [ $(( now - last_ts )) -lt "$window" ]; then printf 'suppress'; else printf 'deliver'; fi
}

# One JSON file per undelivered alert. Written BEFORE any network call, so a crash mid-delivery
# leaves the alert on disk rather than losing it.
json_escape() { python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))'; }

build_payload() {
  local unit="$1" title body payload fp cond
  fp=$(printf '%s' "$unit" | sha256sum | cut -c1-16)
  title="[ops] ${unit} failed on ${HOST}"

  {
    echo "Automatic alert from \`covex-alert.sh\` on \`${HOST}\`."
    echo
    echo "| field | value |"
    echo "|---|---|"
    echo "| unit | \`${unit}\` |"
    echo "| detected | $(date -u +%FT%TZ) |"
    echo "| fingerprint | \`${fp}\` |"
    echo
    echo "### systemctl status"
    echo '```'
    systemctl status --no-pager --lines=0 "$unit" 2>&1 | head -20 | redact
    echo '```'
    echo
    echo "### last journal lines"
    echo '```'
    journalctl -u "$unit" --no-pager --lines=60 -o cat 2>&1 | tail -c 4000 | redact
    echo '```'
    echo
    echo "_Repeat occurrences are added as comments on this issue, at most once every "
    echo "$((COOLDOWN_S/3600))h. Close the issue once the underlying cause is fixed - the next"
    echo "failure will open a fresh one._"
  } > "$STATE/.body.$$"

  cond=$(condition_digest < "$STATE/.body.$$")
  body=$(redact < "$STATE/.body.$$" | json_escape)
  rm -f "$STATE/.body.$$"
  payload=$(printf '{"fingerprint":"%s","condition":"%s","title":%s,"body":%s}' \
              "$fp" "$cond" "$(printf '%s' "$title" | json_escape)" "$body")
  printf '%s' "$payload" > "$SPOOL/$(date -u +%Y%m%dT%H%M%SZ).$fp.json"
  chmod 600 "$SPOOL"/*.json 2>/dev/null
  log "queued alert for $unit (fingerprint $fp)"
}

# Spool an alert whose text the CALLER wrote, rather than one built from a unit name.
#
# WHY: the shape above answers exactly one question, "which unit failed", by pasting that unit's
# status and journal. A watchdog verdict is not that shape - the interesting text is the reasoning
# ("the tip is frozen BUT kaspad is doing initial block download and advancing"), and there is no
# single unit whose journal says it. Rather than write a second issue-delivery implementation for
# it, callers hand the finished title and body here and inherit everything this file already gets
# right: one tracked issue per title, comment-not-duplicate, the cooldown, the spool, and the
# delivery verdict that covex-selfcheck.sh grades.
#
# The title is the de-duplication key, so callers must keep it STABLE for a condition and put the
# changing numbers in the body. A title with a timestamp in it opens a new issue every run.
build_payload_raw() { # build_payload_raw <title> <body-file>
  local title="$1" bodyfile="$2" fp body payload cond
  fp=$(printf '%s' "$title" | sha256sum | cut -c1-16)
  cond=$(condition_digest < "$bodyfile")
  body=$(redact < "$bodyfile" | json_escape)
  payload=$(printf '{"fingerprint":"%s","condition":"%s","title":%s,"body":%s}' \
              "$fp" "$cond" "$(printf '%s' "$title" | json_escape)" "$body")
  printf '%s' "$payload" > "$SPOOL/$(date -u +%Y%m%dT%H%M%SZ).$fp.json"
  chmod 600 "$SPOOL"/*.json 2>/dev/null
  log "queued alert '$title' (fingerprint $fp)"
}

# ---- delivery --------------------------------------------------------------------------------
api() {  # api <method> <path> [body-file]
  local method="$1" path="$2" bodyfile="${3:-}"
  if [ -n "$bodyfile" ]; then
    curl -sS --max-time 25 -o "$STATE/.resp.$$" -w '%{http_code}' \
      -X "$method" -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
      -H "User-Agent: $UA" -H "Content-Type: application/json" \
      --data-binary "@$bodyfile" "$API$path" 2>/dev/null
  else
    curl -sS --max-time 25 -o "$STATE/.resp.$$" -w '%{http_code}' \
      -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
      -H "User-Agent: $UA" "$API$path" 2>/dev/null
  fi
}

deliver_one() {  # deliver_one <spoolfile> -> 0 delivered, 1 keep spooled
  local f="$1" fp title body existing code cond
  fp=$(python3    -c 'import json,sys; print(json.load(open(sys.argv[1]))["fingerprint"])' "$f") || return 1
  title=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["title"])' "$f")      || return 1
  # Older spooled files predate this field; an absent condition reads empty and simply behaves
  # as it always did.
  cond=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("condition",""))' "$f") || cond=""

  # Is an issue for this exact condition already open? Comment rather than pile up duplicates -
  # 48 identical issues a day is the same as no alerting, just louder.
  code=$(api GET "/repos/$REPO_SLUG/issues?state=open&labels=$LABEL&per_page=100")
  if [ "$code" != "200" ]; then
    fail_delivery "listing issues returned HTTP $code"; rm -f "$STATE/.resp.$$"; return 1
  fi
  existing=$(python3 - "$STATE/.resp.$$" "$title" <<'PY'
import json,sys
issues=json.load(open(sys.argv[1])); want=sys.argv[2]
print(next((str(i["number"]) for i in issues if i.get("title")==want), ""))
PY
)
  rm -f "$STATE/.resp.$$"

  if [ -n "$existing" ]; then
    # The cooldown file holds the delivery time on line 1 and WHAT WAS FAILING on line 2, so a
    # changed set of failures is delivered at once instead of waiting out a window that was
    # started for a different problem.
    local last="$STATE/cooldown.$fp" now last_ts prev_cond verdict
    now=$(date -u +%s)
    last_ts=$(sed -n 1p "$last" 2>/dev/null || true)
    prev_cond=$(sed -n 2p "$last" 2>/dev/null || true)
    verdict=$(cooldown_verdict "$last_ts" "$now" "$prev_cond" "$cond" "$COOLDOWN_S")
    if [ "$verdict" = "suppress" ]; then
      log "issue #$existing already open for $fp, same failures, inside cooldown - not commenting"
      printf 'PASS %s suppressed (issue #%s open, cooldown, failures unchanged)\n' "$(date -u +%FT%TZ)" "$existing" > "$DELIVERY"
      return 0
    fi
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps({"body":d["body"]}))' "$f" > "$STATE/.req.$$"
    code=$(api POST "/repos/$REPO_SLUG/issues/$existing/comments" "$STATE/.req.$$")
    rm -f "$STATE/.req.$$" "$STATE/.resp.$$"
    if [ "$code" = "201" ]; then
      { date -u +%s; printf '%s\n' "$cond"; } > "$last"
      printf 'PASS %s commented on issue #%s\n' "$(date -u +%FT%TZ)" "$existing" > "$DELIVERY"
      log "commented on existing issue #$existing"; return 0
    fi
    fail_delivery "comment on #$existing returned HTTP $code"; return 1
  fi

  # New issue. The label is created on demand; a missing label must not swallow the alert.
  printf '{"name":"%s","color":"b60205","description":"Automatic alert from the box"}' "$LABEL" > "$STATE/.req.$$"
  api POST "/repos/$REPO_SLUG/labels" "$STATE/.req.$$" >/dev/null 2>&1
  rm -f "$STATE/.req.$$" "$STATE/.resp.$$"

  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps({"title":d["title"],"body":d["body"],"labels":["'"$LABEL"'"]}))' "$f" > "$STATE/.req.$$"
  code=$(api POST "/repos/$REPO_SLUG/issues" "$STATE/.req.$$")
  if [ "$code" != "201" ]; then
    # Retry once with no labels: losing the label is acceptable, losing the alert is not.
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps({"title":d["title"],"body":d["body"]}))' "$f" > "$STATE/.req.$$"
    code=$(api POST "/repos/$REPO_SLUG/issues" "$STATE/.req.$$")
  fi
  local num=""
  [ "$code" = "201" ] && num=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["number"])' "$STATE/.resp.$$" 2>/dev/null)
  rm -f "$STATE/.req.$$" "$STATE/.resp.$$"
  if [ "$code" = "201" ]; then
    date -u +%s > "$STATE/cooldown.$fp"
    printf 'PASS %s opened issue #%s\n' "$(date -u +%FT%TZ)" "$num" > "$DELIVERY"
    log "opened issue #$num"; return 0
  fi
  fail_delivery "creating issue returned HTTP $code"
  return 1
}

# ---- main ------------------------------------------------------------------------------------
case "${1:-}" in
  --unit) [ -n "${2:-}" ] || { echo "usage: $0 --unit <unit>" >&2; exit 64; }
          build_payload "$2" ;;
  --test) build_payload "${2:-covex-alert-selftest.service}" ;;
  --raw)  [ -n "${2:-}" ] && [ -f "${3:-}" ] \
            || { echo "usage: $0 --raw <title> <body-file>" >&2; exit 64; }
          build_payload_raw "$2" "$3" ;;
  --flush|"") : ;;
  *) echo "usage: $0 [--unit <unit>|--raw <title> <body-file>|--test [name]|--flush]" >&2; exit 64 ;;
esac

if [ -z "$TOKEN" ]; then
  fail_delivery "no covex_alert_token credential - alerts are spooled in $SPOOL and NOT delivered"
  exit 1
fi

rc=0; delivered=0; kept=0
for f in $(ls -1 "$SPOOL"/*.json 2>/dev/null | sort); do
  if deliver_one "$f"; then rm -f "$f"; delivered=$((delivered+1)); else kept=$((kept+1)); rc=1; fi
done
log "delivered=$delivered still_spooled=$kept"
exit $rc
