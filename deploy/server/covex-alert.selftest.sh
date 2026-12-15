#!/usr/bin/env bash
# Selftest for the alert path's suppression decision.
#
# WHY THIS FILE EXISTS AT ALL. covex-alert.sh is the ONLY alarm this box has, and until now not one
# line of it was graded by anything. Its delivery logic decides, on every failure, whether a human
# is told or not, and the failure mode of that decision is silence, which is the one outcome that
# looks exactly like everything being fine.
#
# WHAT IT GRADES. The two pure functions the suppression decision is made of, driven directly:
#
#   condition_digest  - what is failing, read out of an alert body.
#   cooldown_verdict  - whether we have already said this, recently enough to stay quiet.
#
# It deliberately does NOT stand up a fake GitHub. The delivery mechanics around these functions
# need the network and python3, neither of which exists on every machine that runs the local gate,
# and a test that cannot run is worth nothing. The decision is what matters and the decision is
# pure, which is the same shape the reclassify pass uses for its own verdict.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/covex-alert.sh"
PASS=0; FAIL=0
ok()   { PASS=$((PASS + 1)); printf 'ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL + 1)); printf 'FAIL  %s\n' "$1"; }
[ -f "$SCRIPT" ] || { echo "CANNOT VERIFY: $SCRIPT is missing, so nothing here can be proven"; exit 2; }

# Load ONLY the function definitions. The script's top level reads a sealed credential and would
# refuse on any machine that is not the box, so it is never executed here.
eval "$(sed -n '/^condition_digest() {$/,/^}$/p;/^cooldown_verdict() {$/,/^}$/p' "$SCRIPT")"
command -v condition_digest >/dev/null 2>&1 || { echo "CANNOT VERIFY: condition_digest did not load from $SCRIPT"; exit 2; }
command -v cooldown_verdict >/dev/null 2>&1 || { echo "CANNOT VERIFY: cooldown_verdict did not load from $SCRIPT"; exit 2; }

expect() { # expect <label> <expected> <actual>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 -> wanted '$2', got '$3'"; fi
}

# ---- condition_digest ---------------------------------------------------------------------------

BODY_ONE=$(printf 'ok    backups fresh\nFAIL  failed units present: covex-reclassify.service\nok    TLS 46d left\n')
BODY_ONE_REORDERED=$(printf 'ok    TLS 46d left\nFAIL  failed units present: covex-reclassify.service\nok    backups fresh\n')
BODY_TWO=$(printf 'ok    backups fresh\nFAIL  failed units present: covex-reclassify.service\nFAIL  money path: indexer is behind the node\n')
BODY_NONE=$(printf 'ok    backups fresh\nok    TLS 46d left\n')
BODY_DISK_91=$(printf 'FAIL  disk / at 91%%\n')
BODY_DISK_92=$(printf 'FAIL  disk / at 92%%\n')

D_ONE=$(printf '%s\n' "$BODY_ONE" | condition_digest)
D_REORDERED=$(printf '%s\n' "$BODY_ONE_REORDERED" | condition_digest)
D_TWO=$(printf '%s\n' "$BODY_TWO" | condition_digest)
D_NONE=$(printf '%s\n' "$BODY_NONE" | condition_digest)
D_NONE_AGAIN=$(printf 'ok  something else entirely\n' | condition_digest)
D_91=$(printf '%s\n' "$BODY_DISK_91" | condition_digest)
D_92=$(printf '%s\n' "$BODY_DISK_92" | condition_digest)

expect 'the same failure digests the same twice' "$D_ONE" "$(printf '%s\n' "$BODY_ONE" | condition_digest)"
expect 'the order the checks ran in does not change the answer' "$D_ONE" "$D_REORDERED"
[ "$D_ONE" != "$D_TWO" ] \
  && ok 'A SECOND failure alongside the first is a DIFFERENT condition' \
  || bad 'a second failure must change the digest, or a new problem hides behind an old one'
expect 'a body with no failures is a constant, so old callers behave as before' "$D_NONE" "$D_NONE_AGAIN"
[ "$D_ONE" != "$D_NONE" ] \
  && ok 'failing is not the same as not failing' \
  || bad 'a failing body and a clean body must not digest alike'
expect 'a number creeping does not invent a new condition' "$D_91" "$D_92"

# ---- cooldown_verdict ---------------------------------------------------------------------------
# NOW is a fixed number: this function takes the clock as an argument precisely so a test does not
# have to wait six hours to grade a six-hour window.
NOW=1000000
WINDOW=21600
INSIDE=$((NOW - 60))          # a minute ago
OUTSIDE=$((NOW - WINDOW - 1)) # just past the window

expect 'nothing delivered before means deliver' \
  'deliver' "$(cooldown_verdict '' "$NOW" '' "$D_ONE" "$WINDOW")"
expect 'same failures, inside the window, stays quiet' \
  'suppress' "$(cooldown_verdict "$INSIDE" "$NOW" "$D_ONE" "$D_ONE" "$WINDOW")"
expect 'same failures, window elapsed, speaks again' \
  'deliver' "$(cooldown_verdict "$OUTSIDE" "$NOW" "$D_ONE" "$D_ONE" "$WINDOW")"

# THE CASE THIS WHOLE CHANGE EXISTS FOR. One check has been red for days, so an issue is open and a
# cooldown is running. A second, unrelated check fails a minute later. The old logic dropped it and
# wrote PASS to the delivery record.
expect 'A NEW FAILURE INSIDE THE WINDOW IS DELIVERED, not swallowed by the old one' \
  'deliver' "$(cooldown_verdict "$INSIDE" "$NOW" "$D_ONE" "$D_TWO" "$WINDOW")"
expect 'and a failure CLEARING is also a change worth delivering' \
  'deliver' "$(cooldown_verdict "$INSIDE" "$NOW" "$D_TWO" "$D_ONE" "$WINDOW")"

# A state file written before this change holds only a timestamp, so the condition line reads empty.
expect 'an upgraded box delivers its first alert rather than swallowing it' \
  'deliver' "$(cooldown_verdict "$INSIDE" "$NOW" '' "$D_ONE" "$WINDOW")"
# And a corrupt or non-numeric timestamp must never be read as "recently enough to stay quiet".
expect 'a corrupt timestamp fails towards being heard' \
  'deliver' "$(cooldown_verdict 'not-a-number' "$NOW" "$D_ONE" "$D_ONE" "$WINDOW")"

# The old behaviour is preserved exactly for bodies that name no failures: both digests are the
# same constant, so such an alert still honours its cooldown.
expect 'a caller whose body names no failures keeps the plain cooldown' \
  'suppress' "$(cooldown_verdict "$INSIDE" "$NOW" "$D_NONE" "$D_NONE" "$WINDOW")"

# ---- ratchet ------------------------------------------------------------------------------------
EXPECTED=14
TOTAL=$((PASS + FAIL))
echo "---"
if [ "$FAIL" -ne 0 ]; then
  echo "ALERT SELFTEST FAILED: $FAIL of $TOTAL case(s) wrong."
  exit 1
fi
if [ "$TOTAL" -ne "$EXPECTED" ]; then
  echo "ALERT SELFTEST FAILED: $TOTAL case(s) ran; this file defines $EXPECTED."
  echo "  If you added or removed a case, change EXPECTED in the same commit."
  exit 1
fi
echo "ALERT SELFTEST PASS: $PASS cases. A changed set of failures is delivered inside the cooldown; an unchanged one is not."
