#!/usr/bin/env bash
# deploy/takedown-display-name.sh - remove the self-chosen display name of ONE address from the
# live database, and refuse to say it is gone until the live service stops serving it.
#
# Names are PUBLIC BY ADDRESS (profile track, phase 4). This is the operator's takedown path:
# the only way a stored name is removed by anyone but the address that set it. It is run by the
# owner, by hand, on the box:
#
#   sudo deploy/takedown-display-name.sh <address> [--attestation]
#
#   --attestation   also removes the address's .kas claim (app.address_attestations). Without it
#                   the claim is left alone: an attested name is the resolver's answer, not this
#                   service's, and removing the pointer is a separate decision.
#
# What it does, in order, stopping at the first failure:
#   1. prints the row(s) as they stand, so the terminal shows what was removed, and REFUSES with
#      exit 2 when there is no row to remove;
#   2. DELETEs, under ON_ERROR_STOP and inside one transaction;
#   3. re-selects and demands zero rows;
#   4. asks the live service on loopback (GET /profile/<address>/names) and demands
#      self_chosen.name null (and attested.name null with --attestation). Step 4 is the one that
#      matters: a row can be gone while a copy is still being served, and a takedown that stops
#      at the database has not taken anything down. Today nothing caches the self-chosen name
#      (it is read from Postgres per request, nginx has no proxy_cache, the edge returns
#      no-store), so step 4 is expected to pass at once; it exists so that the day something
#      does cache it, this script goes red instead of lying.
#
# Exit codes (AGENTS.md rule 7: cannot-check is never a pass):
#   0  removed, and the live service no longer serves it
#   1  the delete was refused, rows remain, or the service STILL serves the name
#   2  could not check: bad arguments, NOTHING TO TAKE DOWN (no row for this address, and no claim
#      either when --attestation is given: a typo in the address produces exactly the output of a
#      successful takedown, so it must never be exit 0), a tool missing, the service unreachable,
#      or its answer not the documented shape (the emergency brake makes it answer ok:false; that
#      is exit 2, because nothing was proven either way)
#
# It does not stop the address setting the name again. That is the deny list
# (COVEX_DISPLAY_NAME_DENY_ADDRESSES / COVEX_DISPLAY_NAME_DENY_NAMES in the backend's environment
# file, read once at boot, so a restart follows); the two are meant to be used together, and the
# ORDER IS DENY FIRST (hostile critic, 2026-09-07, T3). The documented order used to be takedown
# then deny, which leaves a window: the row is gone, the deny list is not in force until the
# backend restarts, and the address can set the same name again in the meantime with a fresh
# signature. Denying first closes the door before the room is emptied; the only cost is that the
# holder briefly cannot change their own name, which is the intended state anyway. So this script
# READS the deny list before it deletes anything and says plainly when the address is not on it.
# That reading is advisory: it never changes the exit code, because what this script grades is
# whether the name is still served, not how the operator sequenced their two steps. See
# .env.example.
#
# The address reaches SQL only as a psql variable (:'addr'), which psql quotes; it is never
# interpolated into the SQL text by this script. Variables are only expanded from stdin, not from
# -c (psql sends -c strings to the server untouched), which is why every statement below is
# piped in.
#
# Overrides, for the selftest only (production uses the defaults):
#   COVEX_TAKEDOWN_DSN   database name or DSN handed to psql -d (default covex_app)
#   COVEX_TAKEDOWN_API   base URL of the live service (default http://127.0.0.1:3006)
#   COVEX_TAKEDOWN_BACKEND_ENV  the backend's environment file, read to see whether this address
#                        is already denied (default /etc/covex/backend.env). Read only, never
#                        written; no value from it is printed except the address you passed in.
# psql is always invoked as `sudo -u postgres psql`, the same way every other operator script in
# this directory reaches the database; the selftest puts stand-ins for sudo, psql and curl on PATH.
set -uo pipefail

DSN="${COVEX_TAKEDOWN_DSN:-covex_app}"
API="${COVEX_TAKEDOWN_API:-http://127.0.0.1:3006}"
BACKEND_ENV="${COVEX_TAKEDOWN_BACKEND_ENV:-/etc/covex/backend.env}"

usage() { echo "usage: $0 <address> [--attestation]" >&2; exit 2; }

ADDRESS=""
WITH_ATTESTATION=0
for arg in "$@"; do
  case "$arg" in
    --attestation) WITH_ATTESTATION=1 ;;
    --*) echo "unknown option: $arg" >&2; usage ;;
    *) [ -z "$ADDRESS" ] || usage; ADDRESS="$arg" ;;
  esac
done
[ -n "$ADDRESS" ] || usage

# Only the shape a mainnet Kaspa address has goes any further: the prefix, then lowercase
# letters and digits, within the length the backend itself accepts. Anything else is refused
# before a tool is even looked up, so a stray quote or a pasted sentence never reaches psql or
# a URL.
bad_address() { echo "CANNOT CHECK: '$ADDRESS' is not a mainnet Kaspa address (kaspa:...)" >&2; exit 2; }
case "$ADDRESS" in kaspa:[a-z0-9]*) ;; *) bad_address ;; esac
[ "${#ADDRESS}" -ge 40 ] && [ "${#ADDRESS}" -le 128 ] || bad_address
case "${ADDRESS#kaspa:}" in *[!a-z0-9]*) bad_address ;; esac

for tool in sudo psql curl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "CANNOT CHECK: $tool is not on PATH" >&2; exit 2; }
done
PY=""
for c in python3 python; do command -v "$c" >/dev/null 2>&1 && { PY=$c; break; }; done
[ -n "$PY" ] || { echo "CANNOT CHECK: no python interpreter to read the service's answer" >&2; exit 2; }

# One statement in, its rows out (tuples only, unaligned), the address as a psql variable.
sql() {
  printf '%s\n' "$1" | sudo -u postgres psql -tA -v ON_ERROR_STOP=1 -d "$DSN" -v addr="$ADDRESS"
}

echo "== takedown: display name of $ADDRESS =="
echo "-- before --"
BEFORE=$(sql "SELECT address, display_name, name_set_at FROM app.address_profiles WHERE address = :'addr';") \
  || { echo "CANNOT CHECK: the before-select failed" >&2; exit 2; }
if [ -n "$BEFORE" ]; then echo "profile: $BEFORE"; else echo "profile: (no row: this address has no self-chosen name stored)"; fi
if [ "$WITH_ATTESTATION" = 1 ]; then
  CLAIM_BEFORE=$(sql "SELECT address, kas_domain, claimed_at FROM app.address_attestations WHERE address = :'addr';") \
    || { echo "CANNOT CHECK: the before-select on the claim failed" >&2; exit 2; }
  if [ -n "$CLAIM_BEFORE" ]; then echo "claim:   $CLAIM_BEFORE"; else echo "claim:   (no row)"; fi
fi

# NOTHING TO TAKE DOWN IS NOT A TAKEDOWN (hostile critic, 2026-09-07, T1). Until this existed,
# an address with no row ran the whole script to the end: the DELETE removed nothing, the
# re-select found zero rows, the live service served no name, and it printed TAKEDOWN DONE and
# exited 0. A typo in a 60-character address therefore produced exactly the output of a
# successful takedown, and the name the owner meant to remove was still being served. There is
# no way to tell those two outcomes apart afterwards, so the only safe verdict is exit 2
# (AGENTS.md rule 7: could not check is never a pass).
NOTHING=1
[ -z "$BEFORE" ] || NOTHING=0
if [ "$WITH_ATTESTATION" = 1 ] && [ -n "${CLAIM_BEFORE:-}" ]; then NOTHING=0; fi
if [ "$NOTHING" = 1 ]; then
  if [ "$WITH_ATTESTATION" = 1 ]; then
    echo "CANNOT CHECK: $ADDRESS has no profile row and no claim row, so there is nothing to take down. Check the address: a typo produces exactly this, and looks like a success" >&2
  else
    echo "CANNOT CHECK: $ADDRESS has no profile row, so there is nothing to take down. Check the address (a typo produces exactly this), and add --attestation if what you meant to remove is a .kas claim" >&2
  fi
  exit 2
fi

# The deny list, read before anything is deleted. Advisory: it never changes the exit code.
echo "-- deny list --"
if [ ! -e "$BACKEND_ENV" ]; then
  echo "deny list: CANNOT CHECK, $BACKEND_ENV does not exist, so nothing says whether this address is denied" >&2
elif [ ! -r "$BACKEND_ENV" ]; then
  echo "deny list: CANNOT CHECK, $BACKEND_ENV is not readable (run this with sudo), so nothing says whether this address is denied" >&2
else
  DENIED_RAW=$(awk '/^[[:space:]]*COVEX_DISPLAY_NAME_DENY_ADDRESSES[[:space:]]*=/ {sub(/^[^=]*=/,""); v=$0} END{print v}' "$BACKEND_ENV"     | tr -d '\015' | tr -d '"' | tr "'" ' ')
  DENIED_HIT=0
  OLD_IFS="$IFS"; IFS=','
  for entry in $DENIED_RAW; do
    entry=$(printf '%s' "$entry" | tr 'A-Z' 'a-z' | tr -d '[:space:]')
    [ -n "$entry" ] || continue
    [ "$entry" = "$(printf '%s' "$ADDRESS" | tr 'A-Z' 'a-z')" ] && DENIED_HIT=1
  done
  IFS="$OLD_IFS"
  if [ "$DENIED_HIT" = 1 ]; then
    echo "deny list: $ADDRESS is on COVEX_DISPLAY_NAME_DENY_ADDRESSES in $BACKEND_ENV. It cannot set a name again, provided the backend has been restarted since that line was added"
  else
    echo "WARNING: $ADDRESS is NOT on COVEX_DISPLAY_NAME_DENY_ADDRESSES in $BACKEND_ENV. Removing the row does not stop this address setting the same name again five minutes from now with a fresh signature. The order that closes that window is DENY FIRST (add the address, restart the backend), THEN take down. Continuing anyway; this is advice, not a refusal" >&2
  fi
fi

echo "-- delete --"
DELETE_SQL="BEGIN;
DELETE FROM app.address_profiles WHERE address = :'addr';"
if [ "$WITH_ATTESTATION" = 1 ]; then
  DELETE_SQL="$DELETE_SQL
DELETE FROM app.address_attestations WHERE address = :'addr';"
fi
DELETE_SQL="$DELETE_SQL
COMMIT;"
if ! printf '%s\n' "$DELETE_SQL" | sudo -u postgres psql -v ON_ERROR_STOP=1 -d "$DSN" -v addr="$ADDRESS"; then
  echo "TAKEDOWN FAILED: the delete was refused; nothing is claimed removed" >&2
  exit 1
fi

echo "-- after --"
AFTER=$(sql "SELECT count(*) FROM app.address_profiles WHERE address = :'addr';") \
  || { echo "CANNOT CHECK: the after-select failed" >&2; exit 2; }
if [ "$AFTER" != "0" ]; then
  echo "TAKEDOWN FAILED: $AFTER profile row(s) remain after the delete" >&2
  exit 1
fi
echo "profile rows remaining: 0"
if [ "$WITH_ATTESTATION" = 1 ]; then
  CLAIM_AFTER=$(sql "SELECT count(*) FROM app.address_attestations WHERE address = :'addr';") \
    || { echo "CANNOT CHECK: the after-select on the claim failed" >&2; exit 2; }
  if [ "$CLAIM_AFTER" != "0" ]; then
    echo "TAKEDOWN FAILED: $CLAIM_AFTER claim row(s) remain after the delete" >&2
    exit 1
  fi
  echo "claim rows remaining:   0"
fi

echo "-- live service --"
BODY=$(curl -fsS --max-time 10 "$API/profile/$ADDRESS/names") || {
  echo "CANNOT CHECK: the live service at $API did not answer; the rows are gone but nothing proves the name is no longer served" >&2
  exit 2
}
# The verdict is read from the documented shape and nothing else: ok must be true and the name
# fields must be JSON null. A refusal (the brake, a read failure) proves nothing either way.
VERDICT=$(printf '%s' "$BODY" | "$PY" -c '
import json, sys
try:
    b = json.load(sys.stdin)
except Exception as e:
    print("unreadable: " + str(e)); sys.exit(2)
if not isinstance(b, dict) or b.get("ok") is not True:
    print("refused: " + str(b.get("error") if isinstance(b, dict) else b)); sys.exit(2)
want = ["self_chosen"] + (["attested"] if sys.argv[1] == "1" else [])
still = [k for k in want if not isinstance(b.get(k), dict) or b[k].get("name") is not None]
if still:
    print("still served: " + ", ".join(still)); sys.exit(1)
print("not served"); sys.exit(0)
' "$WITH_ATTESTATION")
CODE=$?
case "$CODE" in
  0) echo "live service: $VERDICT"; echo "TAKEDOWN DONE: $ADDRESS no longer has a served name"; exit 0 ;;
  1) echo "TAKEDOWN FAILED: the live service reports '$VERDICT' for $ADDRESS after the delete" >&2; exit 1 ;;
  *) echo "CANNOT CHECK: the live service answered but proved nothing ($VERDICT)" >&2; exit 2 ;;
esac
