#!/usr/bin/env bash
# Selftest for covex-telegram-chat-discover.sh and the Telegram leg of covex-alert@.service.
#
# WHY THIS FILE EXISTS. The discovery script is the one piece of this box that RE-SEALS a
# credential on its own, on a timer, from something a stranger on the internet can influence
# (anyone can message the bot). A script like that is trusted or it is not, and "read the file"
# is not trust. So every state it must get right is driven here against a fake Telegram and a
# fake systemd-creds, and the seal is opened afterwards to see what is really in it:
#
#   nobody has written                          -> "no chat yet", exit 0, seal untouched, nothing sent
#   a private /start                            -> confirmation to THAT chat, credential re-sealed as
#                                                  token + chat, read back before the swap, exit 0
#   the chat is already sealed                  -> exit 0, prints nothing, no API call
#   HTTP failure, curl failure                  -> exit 1, seal untouched
#   ok:false, or a non-JSON answer              -> exit 1, seal untouched
#   the confirmation is refused                 -> exit 1, seal untouched (confirm BEFORE record)
#   a group /start, a newer private "hello",
#   an older private /start                     -> the private /start wins
#   systemd-creds encrypt fails                 -> exit 1, the OLD seal survives, no temp left
#   the KEY=VALUE credential shape, chat empty  -> discovery proceeds, re-sealed as two bare lines
#   no token at all                             -> exit 1
#
# ...and the property that outranks them: the token is in curl's stdin config, never in argv,
# never in a plaintext file, and never in anything the script prints - including the curl error
# path, where curl echoes the URL.
#
# Then the DROP-IN, which is the only thing standing between "the bot is armed" and "a failing unit
# reaches a phone". Its ExecStartPre line is lifted out of covex-alert-telegram.conf verbatim,
# systemd's "$$" and "%i" resolved the way systemd resolves them, and run against a fake systemctl,
# journalctl and notifier: not armed -> says so, sends nothing; armed -> the notifier is called
# with the unit's status and journal, narrowed to Telegram.
#
# No network, no systemd, no root. Exit: 0 all held, 1 something failed, 2 could not check.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/covex-telegram-chat-discover.sh"
DROPIN="$HERE/covex-alert-telegram.conf"
PASS=0; FAIL=0
ok()   { PASS=$((PASS + 1)); printf 'ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL + 1)); printf 'FAIL  %s\n' "$1"; }
[ -f "$SCRIPT" ] || { echo "CANNOT VERIFY: $SCRIPT is missing, so nothing here can be proven"; exit 2; }
[ -f "$DROPIN" ] || { echo "CANNOT VERIFY: $DROPIN is missing, so nothing here can be proven"; exit 2; }
command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1 \
  || { echo "CANNOT VERIFY: neither python3 nor python is on PATH"; exit 2; }

TMP=$(mktemp -d) || { echo "CANNOT VERIFY: could not mktemp"; exit 2; }
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/etc" "$TMP/nocreds"

# Shaped like a real bot token on purpose: the scrub rule is one of the things being proven.
FAKE_TG_TOKEN='8123456789:AAH0kL9xQwErTyUiOpAsDfGhJkLzXcVbNmQ'
CRED="$TMP/etc/covex-telegram.cred"

# A fake systemd-creds. A "sealed" file is a SEALED marker line followed by the plaintext, so the
# harness can tell a seal from a leak, and the --name must match on both sides or it refuses, as
# systemd does. FAKE_ENCRYPT_RC makes the encrypt step fail the way a TPM hiccup would.
cat > "$TMP/bin/systemd-creds" <<'FAKE'
#!/bin/bash
cmd="$1"; shift; name=""; pos=()
for a in "$@"; do case "$a" in --name=*) name="${a#--name=}" ;; *) pos+=("$a") ;; esac; done
echo "$cmd name=$name" >> "$FAKE_CREDS_LOG"
[ "$name" = "covex_telegram" ] || { echo "fake systemd-creds: refusing, name is '$name'" >&2; exit 1; }
case "$cmd" in
  decrypt) head -1 "${pos[0]}" | grep -q '^SEALED$' || { echo "fake systemd-creds: not a sealed file" >&2; exit 1; }
           tail -n +2 "${pos[0]}" ;;
  encrypt) [ "${FAKE_ENCRYPT_RC:-0}" = 0 ] || { cat >/dev/null; echo "fake systemd-creds: TPM unavailable" >&2; exit "$FAKE_ENCRYPT_RC"; }
           { echo SEALED; cat; } > "${pos[1]}" ;;
  *) exit 1 ;;
esac
FAKE
# A fake curl. Records argv (the token must NOT be there), the stdin --config (the token MUST be
# there) and every --data-urlencode. FAKE_HTTP fakes every status, FAKE_SEND_HTTP only
# sendMessage's, FAKE_RC makes curl fail the way a dead network does, echoing the URL to stderr.
cat > "$TMP/bin/curl" <<'FAKE'
#!/bin/bash
printf 'argv: %s\n' "$*" >> "$FAKE_LOG"
out=""; args=("$@"); i=0; data=()
while [ $i -lt ${#args[@]} ]; do
  case "${args[$i]}" in
    -o) out="${args[$((i+1))]}"; i=$((i+2)) ;;
    --data-urlencode) data+=("${args[$((i+1))]}"); i=$((i+2)) ;;
    --config|-w|--max-time) i=$((i+2)) ;;
    *) i=$((i+1)) ;;
  esac
done
cfg=$(cat)
printf 'config: %s\n' "$cfg" >> "$FAKE_CFG"
url=$(printf '%s\n' "$cfg" | sed -n 's/^url = "\(.*\)"$/\1/p'); method="${url##*/}"
printf 'call: %s\n' "$method" >> "$FAKE_DATA"
for d in "${data[@]}"; do printf '%s %s\n' "$method" "$d" >> "$FAKE_DATA"; done
if [ "${FAKE_RC:-0}" != 0 ]; then echo "curl: (7) Failed to connect to $url" >&2; printf '000'; exit "$FAKE_RC"; fi
case "$method" in
  getUpdates)  cp "$FAKE_UPDATES" "$out" ;;
  sendMessage) printf '{"ok":true,"result":{"message_id":7}}' > "$out"
               if [ -n "${FAKE_SEND_HTTP:-}" ]; then printf '%s' "$FAKE_SEND_HTTP"; exit 0; fi ;;
  *)           printf '{"ok":false,"description":"unknown method"}' > "$out" ;;
esac
printf '%s' "${FAKE_HTTP:-200}"
FAKE
chmod +x "$TMP/bin/systemd-creds" "$TMP/bin/curl"

cat > "$TMP/empty.json" <<'J'
{"ok":true,"result":[]}
J
cat > "$TMP/start.json" <<'J'
{"ok":true,"result":[
 {"update_id":10,"message":{"message_id":1,"from":{"id":424242,"is_bot":false,"first_name":"O","username":"owner"},
  "chat":{"id":424242,"first_name":"O","username":"owner","type":"private"},"date":1,"text":"/start"}}
]}
J
cat > "$TMP/mixed.json" <<'J'
{"ok":true,"result":[
 {"update_id":21,"message":{"message_id":1,"from":{"id":424242,"username":"owner"},
  "chat":{"id":424242,"type":"private"},"date":1,"text":"/start"}},
 {"update_id":22,"message":{"message_id":2,"from":{"id":555,"username":"stranger"},
  "chat":{"id":555,"type":"private"},"date":2,"text":"hello"}},
 {"update_id":23,"message":{"message_id":3,"from":{"id":424242,"username":"owner"},
  "chat":{"id":-100777,"title":"a room","type":"supergroup"},"date":3,"text":"/start"}}
]}
J
cat > "$TMP/refused.json" <<'J'
{"ok":false,"error_code":401,"description":"Unauthorized"}
J
printf '<html>502 Bad Gateway</html>\n' > "$TMP/notjson.txt"

seal_token_only() { printf 'SEALED\n%s\n' "$FAKE_TG_TOKEN" > "$CRED"; }
seal_line2()      { sed -n '3p' "$CRED" 2>/dev/null; }   # line 1 is the marker, 2 the token, 3 the chat

runn() {  # runn <env...> -- <args...>
  : > "$TMP/argv.log"; : > "$TMP/cfg.log"; : > "$TMP/data.log"; : > "$TMP/creds.log"
  local envs=(); while [ "$1" != "--" ]; do envs+=("$1"); shift; done; shift
  env PATH="$TMP/bin:$PATH" COVEX_TELEGRAM_CRED="$CRED" COVEX_TELEGRAM_FILE="$TMP/etc/telegram.conf" \
      FAKE_LOG="$TMP/argv.log" FAKE_CFG="$TMP/cfg.log" FAKE_DATA="$TMP/data.log" FAKE_CREDS_LOG="$TMP/creds.log" \
      "${envs[@]}" bash "$SCRIPT" "$@" > "$TMP/out.txt" 2>&1
  RC=$?; OUT=$(cat "$TMP/out.txt"); ARGV=$(cat "$TMP/argv.log"); CFG=$(cat "$TMP/cfg.log")
  DATA=$(cat "$TMP/data.log"); CREDS=$(cat "$TMP/creds.log")
}
has()   { case "$2" in *"$1"*) return 0 ;; *) return 1 ;; esac; }
says()  { has "$1" "$2" && ok "$3" || bad "$3 (missing: $1)"; }
lacks() { has "$1" "$2" && bad "$3 (found: ${1:0:24}...)" || ok "$3"; }
rc_is() { [ "$RC" = "$1" ] && ok "$2: exit $1" || bad "$2: expected exit $1, got $RC"; }
untouched() { [ "$(cat "$CRED")" = "$(printf 'SEALED\n%s' "$FAKE_TG_TOKEN")" ] && ok "$1: the seal is untouched" || bad "$1: the seal changed"; }
no_temp()   { ls "$TMP/etc" | grep -q '\.tmp\.' && bad "$1: a temp file was left beside the credential" || ok "$1: no temp file left beside the credential"; }

echo "== discovery =="

# Nobody has written.
seal_token_only
runn FAKE_UPDATES="$TMP/empty.json" --
rc_is 0 "empty updates"
says "no chat yet" "$OUT" "empty updates: says 'no chat yet'"
untouched "empty updates"
says "call: getUpdates" "$DATA" "empty updates: getUpdates was asked"
lacks "call: sendMessage" "$DATA" "empty updates: nothing was sent"
says "$FAKE_TG_TOKEN" "$CFG" "token travels in curl's stdin config"
lacks "$FAKE_TG_TOKEN" "$ARGV" "token is never in curl's argv"
lacks "$FAKE_TG_TOKEN" "$OUT" "token is never printed"

# A private /start: confirm, re-seal, read back, swap.
runn FAKE_UPDATES="$TMP/start.json" --
rc_is 0 "private /start"
[ "$(seal_line2)" = "424242" ] && ok "private /start: the re-sealed credential carries chat 424242 on line 2" \
                               || bad "private /start: line 2 of the seal is '$(seal_line2)'"
[ "$(sed -n 2p "$CRED")" = "$FAKE_TG_TOKEN" ] && ok "private /start: the token survived the re-seal intact" \
                                               || bad "private /start: the token did not survive the re-seal"
head -1 "$CRED" | grep -q '^SEALED$' && ok "private /start: the file on disk is sealed, not plaintext" \
                                     || bad "private /start: the file on disk is NOT sealed"
says "encrypt name=covex_telegram" "$CREDS" "private /start: sealed under the name the notifier decrypts"
[ "$(grep -c '^decrypt name=covex_telegram' "$TMP/creds.log")" -ge 2 ] && ok "private /start: the new seal was read back before the swap" \
                                                                         || bad "private /start: no read-back decrypt happened"
says "sendMessage chat_id=424242" "$DATA" "private /start: the confirmation went to that chat"
says "sendMessage text=Alerts from this box will arrive here." "$DATA" "private /start: the confirmation wording"
says "recorded chat 424242" "$OUT" "private /start: the journal line names the chat"
says "@owner" "$OUT" "private /start: the journal line names who claimed it"
lacks "$FAKE_TG_TOKEN" "$OUT" "private /start: the token is not in the journal line"
no_temp "private /start"
[ "$(ls "$TMP/etc")" = "covex-telegram.cred" ] && ok "private /start: nothing but the credential was written to etc" \
                                                || bad "private /start: etc now holds: $(ls "$TMP/etc" | tr '\n' ' ')"

# Already sealed: silent, one decrypt, no API call, and the file on disk is not rewritten.
sealed_before=$(cat "$CRED")
runn FAKE_UPDATES="$TMP/start.json" --
rc_is 0 "already sealed"
[ -z "$OUT" ] && ok "already sealed: prints nothing" || bad "already sealed: printed '$OUT'"
[ -z "$DATA" ] && ok "already sealed: no API call at all" || bad "already sealed: the API was called"
[ "$(grep -c '^encrypt' "$TMP/creds.log")" -eq 0 ] && ok "already sealed: nothing re-sealed" || bad "already sealed: re-sealed again"
[ "$(cat "$CRED")" = "$sealed_before" ] && ok "already sealed: the file on disk is byte-identical afterwards" || bad "already sealed: the file on disk changed"

# HTTP failure, then curl failure.
seal_token_only
runn FAKE_UPDATES="$TMP/empty.json" FAKE_HTTP=502 --
rc_is 1 "HTTP 502"
says "getUpdates failed" "$OUT" "HTTP 502: says getUpdates failed"
says "HTTP 502" "$OUT" "HTTP 502: names the status"
untouched "HTTP 502"
lacks "call: sendMessage" "$DATA" "HTTP 502: nothing was sent"
runn FAKE_UPDATES="$TMP/empty.json" FAKE_RC=7 --
rc_is 1 "curl exit 7"
says "curl exit 7" "$OUT" "curl exit 7: names the curl status"
lacks "$FAKE_TG_TOKEN" "$OUT" "curl exit 7: the URL curl echoed is scrubbed of the token"
says "/bot***" "$OUT" "curl exit 7: the scrub mark is visible where the token was"
untouched "curl exit 7"

# The API refuses, ok:false under 200, non-JSON.
runn FAKE_UPDATES="$TMP/refused.json" FAKE_HTTP=401 --
rc_is 1 "HTTP 401 ok:false"
untouched "HTTP 401 ok:false"
runn FAKE_UPDATES="$TMP/refused.json" --
rc_is 1 "ok:false under HTTP 200"
says "refused: Unauthorized" "$OUT" "ok:false under HTTP 200: carries the description"
untouched "ok:false under HTTP 200"
runn FAKE_UPDATES="$TMP/notjson.txt" --
rc_is 1 "non-JSON answer"
says "not JSON" "$OUT" "non-JSON answer: says so"
untouched "non-JSON answer"

# Confirmation refused: found, but NOT recorded.
runn FAKE_UPDATES="$TMP/start.json" FAKE_SEND_HTTP=400 --
rc_is 1 "confirmation refused"
says "sendMessage chat_id=424242" "$DATA" "confirmation refused: the send was attempted"
says "NOT recorded" "$OUT" "confirmation refused: says the chat is not recorded"
untouched "confirmation refused"

# Group /start, newer private text, older private /start.
runn FAKE_UPDATES="$TMP/mixed.json" --
rc_is 0 "mixed updates"
[ "$(seal_line2)" = "424242" ] && ok "mixed updates: the private /start wins" || bad "mixed updates: sealed '$(seal_line2)', wanted 424242"
lacks "chat_id=555" "$DATA" "mixed updates: the newer plain message did not win"
lacks "chat_id=-100777" "$DATA" "mixed updates: the group was ignored"

# The encrypt step fails: the old seal must survive and nothing may be left behind.
seal_token_only
runn FAKE_UPDATES="$TMP/start.json" FAKE_ENCRYPT_RC=1 --
rc_is 1 "encrypt fails"
says "encrypt failed" "$OUT" "encrypt fails: says so"
untouched "encrypt fails"
no_temp "encrypt fails"

# The KEY=VALUE shape the notifier also accepts, with the chat line empty: discovery must proceed,
# and the re-seal normalises the credential to the two bare lines the installer writes.
printf 'SEALED\nCOVEX_TELEGRAM_TOKEN=%s\nCOVEX_TELEGRAM_CHAT_ID=\n' "$FAKE_TG_TOKEN" > "$CRED"
runn FAKE_UPDATES="$TMP/start.json" --
rc_is 0 "KEY=VALUE credential, chat empty"
[ "$(sed -n 2p "$CRED")" = "$FAKE_TG_TOKEN" ] && [ "$(seal_line2)" = "424242" ] \
  && ok "KEY=VALUE credential, chat empty: re-sealed as token + chat 424242 on two bare lines" \
  || bad "KEY=VALUE credential, chat empty: the re-sealed credential is not token + chat 424242"

# No token anywhere.
rm -f "$CRED"
runn FAKE_UPDATES="$TMP/empty.json" --
rc_is 1 "no token"
says "CANNOT DISCOVER" "$OUT" "no token: says it cannot discover"
[ -z "$DATA" ] && ok "no token: the API was not called" || bad "no token: the API was called without a token"

echo "== the drop-in: does a failing unit reach the notifier? =="

LINE=$(sed -n 's/^ExecStartPre=-//p' "$DROPIN")
[ -n "$LINE" ] || { echo "CANNOT VERIFY: no ExecStartPre=- line in $DROPIN"; exit 2; }
grep -q '^StateDirectory=covex-notify$' "$DROPIN" && ok "drop-in: grants /var/lib/covex-notify (the notifier's staging dir under ProtectSystem=strict)" \
                                                  || bad "drop-in: StateDirectory=covex-notify is missing, the notifier cannot stage a payload"
CMD=$(printf '%s\n' "$LINE" | sed -e 's/\$\$/$/g' -e "s#/usr/local/sbin/covex-notify.sh#$TMP/bin/covex-notify.sh#g" -e 's/%i$/fixture-unit.service/')
has "fixture-unit.service" "$CMD" && ok "drop-in: %i resolved to the instance name" || bad "drop-in: %i not at the end of the line"
lacks '$$' "$CMD" "drop-in: every \$\$ was resolved (a stray one would reach bash as a PID)"

cat > "$TMP/bin/covex-notify.sh" <<'FAKE'
#!/bin/bash
if [ "${1:-}" = "--probe" ]; then
  if [ "${FAKE_TG_ARMED:-0}" = 1 ]; then echo "telegram: CONFIGURED (sealed file /etc/covex/covex-telegram.cred)"; else echo "telegram: not configured"; fi
  echo "github:   CONFIGURED (/usr/local/sbin/covex-alert.sh)"; exit 0
fi
{ echo "argv: $*"; echo "backends: ${COVEX_NOTIFY_BACKENDS:-unset}"; } >> "$FAKE_NOTIFY_LOG"
while [ $# -gt 0 ]; do case "$1" in --body-file) cat "$2" >> "$FAKE_NOTIFY_LOG"; shift 2 ;; *) shift ;; esac; done
exit 0
FAKE
cat > "$TMP/bin/systemctl" <<'FAKE'
#!/bin/bash
echo "x fixture-unit.service - a unit that failed on purpose"
echo "     Active: failed (Result: exit-code)"
FAKE
cat > "$TMP/bin/journalctl" <<'FAKE'
#!/bin/bash
echo "fixture journal: the daemon fell over"
FAKE
chmod +x "$TMP/bin/covex-notify.sh" "$TMP/bin/systemctl" "$TMP/bin/journalctl"

run_leg() {  # run_leg <armed 0|1>
  : > "$TMP/notify.log"
  env PATH="$TMP/bin:$PATH" FAKE_TG_ARMED="$1" FAKE_NOTIFY_LOG="$TMP/notify.log" bash -c "$CMD" > "$TMP/leg.txt" 2>&1
  RC=$?; OUT=$(cat "$TMP/leg.txt"); NOTIFY=$(cat "$TMP/notify.log")
}

run_leg 0
rc_is 0 "drop-in, not armed"
says "telegram not armed, github issue path only" "$OUT" "drop-in, not armed: says so in one line"
[ -z "$NOTIFY" ] && ok "drop-in, not armed: the notifier was not asked to send" || bad "drop-in, not armed: the notifier was called: $NOTIFY"

run_leg 1
rc_is 0 "drop-in, armed"
says "argv: --subject fixture-unit.service failed --body-file" "$NOTIFY" "drop-in, armed: pages with the unit's name"
says "backends: telegram" "$NOTIFY" "drop-in, armed: narrowed to the Telegram backend (ExecStart opens the issue)"
says "fixture journal: the daemon fell over" "$NOTIFY" "drop-in, armed: the unit's journal is in the body"
says "Active: failed" "$NOTIFY" "drop-in, armed: the unit's status is in the body"

# ---- ratchet ------------------------------------------------------------------------------------
EXPECTED=72
TOTAL=$((PASS + FAIL))
echo "---"
if [ "$FAIL" -ne 0 ]; then
  echo "TELEGRAM DISCOVERY SELFTEST FAILED: $FAIL of $TOTAL case(s) wrong."
  exit 1
fi
if [ "$TOTAL" -ne "$EXPECTED" ]; then
  echo "TELEGRAM DISCOVERY SELFTEST FAILED: $TOTAL case(s) ran; this file defines $EXPECTED."
  echo "  If you added or removed a case, change EXPECTED in the same commit."
  exit 1
fi
echo "TELEGRAM DISCOVERY SELFTEST PASS: $PASS cases. The chat is confirmed before it is sealed, the seal is read back before it is swapped, the token never leaves the config, and an armed bot is paged for every failing unit."
