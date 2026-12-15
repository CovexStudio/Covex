#!/usr/bin/env bash
# deploy/takedown-display-name.selftest.sh - proves deploy/takedown-display-name.sh can go red
# before anyone trusts its green (AGENTS.md rule 6). No box, no database, no service: sudo, psql
# and curl are stand-ins on PATH, scripted per case, and every SQL statement the script sends is
# captured so the selftest can read it.
#
# Cases, and what each proves:
#   1. normal: the delete succeeds, the re-select is empty, the service serves no name -> exit 0,
#      and the DELETE the stand-in psql received names the profile table and carries the address
#      as a psql variable, never interpolated into the SQL text;
#   2. refused delete: psql rejects the DELETE -> exit 1, and nothing after it runs (no
#      after-select, no curl), so the script cannot talk itself into a green;
#   3. still served: the delete succeeds but the service still answers with the name -> exit 1,
#      the case the whole script exists for;
#   4. brake: the service answers ok:false -> exit 2, never 0;
#   5. down: curl fails -> exit 2, never 0;
#   6. --attestation: both tables are deleted, a still-served attested name is exit 1, and without
#      the flag an attested name is not this script's concern;
#   6c. the deny list: the script reads COVEX_DISPLAY_NAME_DENY_ADDRESSES from the backend's
#      environment file before deleting, says whether this address is on it, warns and names
#      the deny-first order when it is not, and says CANNOT CHECK when the file is missing.
#      Advisory throughout: the exit code never moves;
#   6b. nothing to take down: an address with no row (and no claim, with --attestation) is exit 2
#      and never prints TAKEDOWN DONE, because a typo'd address otherwise produces exactly the
#      output of a success;
#   7. bad input: a malformed address, an address carrying a quote, and no address at all are
#      refused before psql is ever called -> exit 2.
#
# Exit: 0 every case behaved, 1 a demand failed, 2 could not observe.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/takedown-display-name.sh"
[ -f "$SCRIPT" ] || { echo "SELFTEST CANNOT OBSERVE: $SCRIPT missing"; exit 2; }
PY=""
for c in python3 python; do command -v "$c" >/dev/null 2>&1 && { PY=$c; break; }; done
[ -n "$PY" ] || { echo "SELFTEST CANNOT OBSERVE: no python interpreter (the script under test needs one)"; exit 2; }

WORK=$(mktemp -d "${TMPDIR:-/tmp}/covex-takedown-selftest.XXXXXX") || { echo "SELFTEST CANNOT OBSERVE: mktemp failed"; exit 2; }
trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/bin"; mkdir -p "$BIN"

ADDR="kaspa:qpauqsvk7yf9unexwmxsnmg547mhyga37csh0kj53q6xxgl24ydxjsgzthw5j"

# Stand-in sudo: drops "-u postgres" and runs the rest, so `sudo -u postgres psql` reaches the
# stand-in psql through PATH exactly as the real one reaches the real psql.
cat > "$BIN/sudo" <<'SH'
#!/usr/bin/env bash
[ "${1:-}" = "-u" ] && shift 2
exec "$@"
SH
# Stand-in psql: driven by FAKE_PSQL_MODE (ok|refuse) and a state directory. Logs every
# invocation with its stdin. Answers selects from state: a row before the delete, none after.
cat > "$BIN/psql" <<'SH'
#!/usr/bin/env bash
STATE="$FAKE_STATE"
SQL=$(cat)
{ echo "ARGS: $*"; echo "SQL: $SQL"; echo "--"; } >> "$STATE/psql.log"
case "$SQL" in
  *DELETE*)
    if [ "$FAKE_PSQL_MODE" = "refuse" ]; then
      echo "ERROR:  permission denied for table address_profiles" >&2; exit 1
    fi
    touch "$STATE/deleted"; echo "BEGIN"; echo "DELETE 1"; echo "COMMIT"; exit 0 ;;
  *"count(*)"*)
    if [ -e "$STATE/deleted" ]; then echo 0; else echo 1; fi; exit 0 ;;
  *address_attestations*)
    case "$FAKE_PSQL_MODE" in norow) exit 0 ;; esac
    [ -e "$STATE/deleted" ] || echo "$FAKE_ADDR|alice.kas|1700000000"; exit 0 ;;
  *address_profiles*)
    case "$FAKE_PSQL_MODE" in norow|norow-claim) exit 0 ;; esac
    [ -e "$STATE/deleted" ] || echo "$FAKE_ADDR|Alice|1700000000"; exit 0 ;;
  *) echo "stand-in psql: unexpected SQL" >&2; exit 3 ;;
esac
SH
# Stand-in curl: FAKE_CURL_MODE gone|served|attested-served|refused|down. Logs the URL asked.
cat > "$BIN/curl" <<'SH'
#!/usr/bin/env bash
echo "URL: ${*: -1}" >> "$FAKE_STATE/curl.log"
case "$FAKE_CURL_MODE" in
  gone) printf '{"ok":true,"address":"%s","self_chosen":{"kind":"self_chosen","name":null},"attested":{"kind":"attested","name":null}}' "$FAKE_ADDR" ;;
  served) printf '{"ok":true,"address":"%s","self_chosen":{"kind":"self_chosen","name":"Alice"},"attested":{"kind":"attested","name":null}}' "$FAKE_ADDR" ;;
  attested-served) printf '{"ok":true,"address":"%s","self_chosen":{"kind":"self_chosen","name":null},"attested":{"kind":"attested","name":"alice.kas"}}' "$FAKE_ADDR" ;;
  refused) printf '{"ok":false,"error":"Names are not being shown just now."}' ;;
  down) echo "curl: (7) Failed to connect" >&2; exit 7 ;;
esac
SH
chmod +x "$BIN"/*

PASSN=0; FAILN=0; CASEN=0
LAST_STATE=""; LAST_OUT=""
run_case() { # <label> <psql mode> <curl mode> <expected exit> [args...]
  local label="$1" pmode="$2" cmode="$3" want="$4"; shift 4
  CASEN=$((CASEN+1))
  local state="$WORK/state-$CASEN"; mkdir -p "$state"
  local out code
  out=$(PATH="$BIN:$PATH" FAKE_STATE="$state" FAKE_PSQL_MODE="$pmode" FAKE_CURL_MODE="$cmode" FAKE_ADDR="$ADDR" \
        COVEX_TAKEDOWN_DSN=fake_db COVEX_TAKEDOWN_API="http://fake.invalid" \
        COVEX_TAKEDOWN_BACKEND_ENV="${FAKE_BACKEND_ENV:-$WORK/absent.env}" bash "$SCRIPT" "$@" 2>&1)
  code=$?
  LAST_STATE="$state"; LAST_OUT="$out"
  if [ "$code" = "$want" ]; then
    PASSN=$((PASSN+1)); printf 'ok    %s (exit %s)\n' "$label" "$code"
  else
    FAILN=$((FAILN+1)); printf 'FAIL  %s: exit %s, wanted %s\n' "$label" "$code" "$want"
    printf '%s\n' "$out" | sed 's/^/      /'
  fi
}
demand() { # <label> <grep -E pattern that MUST match> <text>
  if grep -Eq -- "$2" <<<"$3"; then PASSN=$((PASSN+1)); printf 'ok    %s\n' "$1"
  else FAILN=$((FAILN+1)); printf 'FAIL  %s (wanted a line matching: %s)\n' "$1" "$2"; printf '%s\n' "$3" | sed 's/^/      /'; fi
}
refuse() { # <label> <grep -E pattern that must match NO line> <text>
  if grep -Eq -- "$2" <<<"$3"; then FAILN=$((FAILN+1)); printf 'FAIL  %s (matched the forbidden pattern: %s)\n' "$1" "$2"; printf '%s\n' "$3" | sed 's/^/      /'
  else PASSN=$((PASSN+1)); printf 'ok    %s\n' "$1"; fi
}
absent() { # <label> <file that must NOT exist>
  if [ -e "$2" ]; then FAILN=$((FAILN+1)); printf 'FAIL  %s\n' "$1"; else PASSN=$((PASSN+1)); printf 'ok    %s\n' "$1"; fi
}

# 1. normal
run_case "normal takedown is green" ok gone 0 "$ADDR"
LOG=$(cat "$LAST_STATE/psql.log")
demand "the DELETE names the profile table" "DELETE FROM app\\.address_profiles WHERE address = :'addr'" "$LOG"
demand "the address travels as a psql variable" "addr=$ADDR" "$LOG"
refuse "the address is never interpolated into the SQL text" "address = '$ADDR'" "$LOG"
refuse "without --attestation the claim table is untouched" 'DELETE FROM app\.address_attestations' "$LOG"
demand "the delete runs under ON_ERROR_STOP" 'ARGS: -v ON_ERROR_STOP=1' "$LOG"
demand "the live service was asked about this address" "URL: http://fake.invalid/profile/$ADDR/names" "$(cat "$LAST_STATE/curl.log")"
demand "green says so" 'TAKEDOWN DONE' "$LAST_OUT"

# 2. refused delete
run_case "a refused delete is red" refuse gone 1 "$ADDR"
demand "and says the delete was refused" 'delete was refused' "$LAST_OUT"
absent "nothing after the refused delete ran (the service was never asked)" "$LAST_STATE/curl.log"

# 3. still served
run_case "a name still served after the delete is red" ok served 1 "$ADDR"
demand "and names the field still served" 'still served: self_chosen' "$LAST_OUT"

# 4. brake
run_case "a refusing service (brake on) is exit 2, not green" ok refused 2 "$ADDR"
demand "and says nothing was proven" 'CANNOT CHECK' "$LAST_OUT"
refuse "and never claims done" 'TAKEDOWN DONE' "$LAST_OUT"

# 5. down
run_case "an unreachable service is exit 2, not green" ok down 2 "$ADDR"
refuse "and never claims done" 'TAKEDOWN DONE' "$LAST_OUT"

# 6. attestation
run_case "--attestation deletes both and is green when both are gone" ok gone 0 "$ADDR" --attestation
demand "the claim table is deleted too" "DELETE FROM app\\.address_attestations WHERE address = :'addr'" "$(cat "$LAST_STATE/psql.log")"
run_case "--attestation with an attested name still served is red" ok attested-served 1 "$ADDR" --attestation
demand "and names the attested field" 'still served: attested' "$LAST_OUT"
run_case "without --attestation a served attested name is not this script's concern" ok attested-served 0 "$ADDR"

# 6b. nothing to take down (hostile critic 2026-09-07, T1). A typo'd address has no row, so the
# delete removes nothing, the re-select is empty and the service serves no name: exactly the
# shape of a success. It must be exit 2 and must never print TAKEDOWN DONE.
run_case "an address with no row is CANNOT CHECK, never green" norow gone 2 "$ADDR"
demand "and says there is nothing to take down"   'CANNOT CHECK: .*nothing to take down' "$LAST_OUT"
refuse "and never claims done"                    'TAKEDOWN DONE' "$LAST_OUT"
absent "and nothing was deleted"                  "$LAST_STATE/deleted"
absent "and the live service was never asked"     "$LAST_STATE/curl.log"
run_case "--attestation with neither row is CANNOT CHECK" norow gone 2 "$ADDR" --attestation
demand "and says both are missing"                'no profile row and no claim row' "$LAST_OUT"
absent "and nothing was deleted for it either"    "$LAST_STATE/deleted"
# A claim WITHOUT a profile row is something to take down, but only when --attestation asks for
# it: without the flag this script is not about the claim, so it is still exit 2.
run_case "--attestation with only a claim row proceeds" norow-claim gone 0 "$ADDR" --attestation
demand "and reports the takedown"                 'TAKEDOWN DONE' "$LAST_OUT"
run_case "a claim row alone, without --attestation, is CANNOT CHECK" norow-claim gone 2 "$ADDR"
refuse "and never claims done"                    'TAKEDOWN DONE' "$LAST_OUT"

# 6c. the deny list, read before anything is deleted (hostile critic 2026-09-07, T3). The order
# that closes the re-set window is deny first, then take down, so the script says plainly when
# the address is not denied. Advisory: it never changes the exit code.
printf 'COVEX_DISPLAY_NAME_DENY_ADDRESSES=%s, kaspa:someoneelse\nCOVEX_PROFILE_NAMES_PUBLIC=1\n' "$ADDR" > "$WORK/denied.env"
printf 'COVEX_DISPLAY_NAME_DENY_ADDRESSES=kaspa:someoneelse\n' > "$WORK/notdenied.env"
printf 'COVEX_PROFILE_NAMES_PUBLIC=1\n' > "$WORK/nolist.env"
FAKE_BACKEND_ENV="$WORK/denied.env" run_case "a denied address takes down cleanly" ok gone 0 "$ADDR"
demand "and says the address IS denied"             "deny list: $ADDR is on COVEX_DISPLAY_NAME_DENY_ADDRESSES" "$LAST_OUT"
refuse "and raises no warning"                      '^WARNING: ' "$LAST_OUT"
FAKE_BACKEND_ENV="$WORK/notdenied.env" run_case "an undenied address still takes down" ok gone 0 "$ADDR"
demand "but WARNS that it is not denied"            "WARNING: $ADDR is NOT on COVEX_DISPLAY_NAME_DENY_ADDRESSES" "$LAST_OUT"
demand "and names the order that closes the window" 'DENY FIRST .*THEN take down' "$LAST_OUT"
demand "and still reports the takedown"             'TAKEDOWN DONE' "$LAST_OUT"
FAKE_BACKEND_ENV="$WORK/nolist.env" run_case "an env file with no deny line warns too" ok gone 0 "$ADDR"
demand "and warns"                                  'WARNING: .*NOT on COVEX_DISPLAY_NAME_DENY_ADDRESSES' "$LAST_OUT"
FAKE_BACKEND_ENV="$WORK/no-such.env" run_case "a missing env file is stated, not guessed" ok gone 0 "$ADDR"
demand "and says it could not check"                'deny list: CANNOT CHECK' "$LAST_OUT"
refuse "and never pretends the address is denied"   'is on COVEX_DISPLAY_NAME_DENY_ADDRESSES' "$LAST_OUT"
unset FAKE_BACKEND_ENV

# 7. bad input, refused before psql
run_case "a malformed address is refused" ok gone 2 "not-an-address"
absent "and psql was never called for it" "$LAST_STATE/psql.log"
run_case "an address carrying a quote is refused" ok gone 2 "kaspa:qpauqsvk7yf9unexwmxsnmg547mhyga37csh0kj53q6xxgl24ydxjsg'zthw5j"
absent "and psql was never called for it either" "$LAST_STATE/psql.log"
run_case "no address is usage" ok gone 2
run_case "an unknown option is usage" ok gone 2 "$ADDR" --force

echo ""
echo "takedown-display-name selftest: $PASSN ok, $FAILN failed across $CASEN runs"
[ "$FAILN" = 0 ] || exit 1
exit 0
