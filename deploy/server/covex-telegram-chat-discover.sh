#!/bin/bash
# Find the Telegram chat this project's alerts go to, and seal it next to the token.
#
# WHY THIS EXISTS. covex-notify.sh pages Telegram the moment THIS PROJECT'S bot token AND a chat id
# are both on the box, and it reads them from ONE sealed credential: token on line 1, chat id on
# line 2. The token is sealed by the operator. The chat id cannot be sealed in advance: Telegram only
# hands it out after a human opens a chat with the bot and sends it a message, and the one API that
# reports it (getUpdates) needs the token. So the step nobody could do by hand without pasting the
# token into a terminal is done here, on the box, by the same root-only reader the notifier uses, on
# a timer, until it is done.
#
# WHAT IT DOES, every 10 minutes:
#   line 2 already holds a chat id       -> exit 0 and print nothing
#   token loads, nobody has written yet  -> "no chat yet", exit 0
#   a PRIVATE chat has messaged the bot  -> send ONE confirmation to that chat, re-seal the
#      credential with the chat id on line 2, exit 0 (a "/start" beats any other text; among
#      several of the same kind the newest wins; group chats are ignored, because an alert channel
#      is one person's phone, not a room)
#   the token is missing, the API refuses, curl fails, the answer cannot be parsed, or the re-seal
#      does not read back -> exit 1, so the unit shows failed and the 30-minute self-check names it
#      under "failed units"
#
# CONFIRM BEFORE RECORD. The confirmation is sent first and the credential re-sealed only after
# Telegram accepted the send. A chat the bot cannot post to is not an alert channel; recording one
# would turn the next real alert into a Telegram failure while the page never leaves the box. A
# failed confirmation is therefore a failed run, retried on the next tick.
#
# THE RE-SEAL NEVER PUTS THE TOKEN IN A FILE. The new plaintext (token, newline, chat id) is fed to
# `systemd-creds encrypt` from a shell builtin on stdin, and the sealed output lands in a root-only
# temp file beside the credential that is read back and only then moved over the old one. No
# plaintext temp file, no argv, no log line: every line this prints is scrubbed of the token shape.
#
# WHO CAN CLAIM THE CHAT. Anyone who finds the bot can message it, so the claim is logged with the
# sender's Telegram username and numeric id. If that journal line names a stranger: revoke the
# token with @BotFather, seal the new one (two lines, chat line empty), and the timer picks up the
# next claim.
#
# ONE BOT PER PROJECT (deploy/EGRESS.md). This reads and writes only this project's own credential.
#
# Exit codes: 0 done or nothing to do, 1 could not discover (a visible failure).
set -uo pipefail

TELEGRAM_CRED_FILE=${COVEX_TELEGRAM_CRED:-/etc/covex/covex-telegram.cred}
TELEGRAM_PLAIN=${COVEX_TELEGRAM_FILE:-/etc/covex/telegram.conf}
API=${COVEX_TELEGRAM_API:-https://api.telegram.org}
CONFIRM_TEXT="Alerts from this box will arrive here."

scrub() { sed -E -e 's#[0-9]{6,12}:[A-Za-z0-9_-]{30,}#***#g' -e 's#(/bot)[^/[:space:]"]+#\1***#g'; }
log() { printf '%s\n' "covex-telegram-chat-discover: $*" | scrub; }
die() { log "$*"; exit 1; }

# ---- the credential, read exactly the way covex-notify.sh reads it ------------------------------
# Two bare lines (token, chat id) or COVEX_TELEGRAM_TOKEN= / COVEX_TELEGRAM_CHAT_ID= lines; the
# re-seal below always writes the two-line shape, which is what covex-alerting-install.sh writes.
TG_TOKEN=""; TG_CHAT=""; SOURCE=""
raw=""
if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -r "$CREDENTIALS_DIRECTORY/covex_telegram" ]; then
  raw=$(cat "$CREDENTIALS_DIRECTORY/covex_telegram" 2>/dev/null); SOURCE="credsdir"
elif [ -r "$TELEGRAM_CRED_FILE" ]; then
  raw=$(systemd-creds decrypt --name=covex_telegram "$TELEGRAM_CRED_FILE" - 2>/dev/null); SOURCE="sealed"
elif [ -e "$TELEGRAM_PLAIN" ]; then
  mode=$(stat -c '%a' "$TELEGRAM_PLAIN" 2>/dev/null || echo ""); owner=$(stat -c '%U' "$TELEGRAM_PLAIN" 2>/dev/null || echo "")
  if { [ "$mode" = "600" ] || [ "$mode" = "400" ]; } && [ "$owner" = "root" ]; then
    raw=$(cat "$TELEGRAM_PLAIN" 2>/dev/null); SOURCE="plain"
  else
    die "REFUSING $TELEGRAM_PLAIN: mode=${mode:-unknown} owner=${owner:-unknown} (must be 0600 root)"
  fi
fi
case "$raw" in
  *COVEX_TELEGRAM_*)
    TG_TOKEN=$(printf '%s\n' "$raw" | sed -n 's/^COVEX_TELEGRAM_TOKEN=//p'   | head -1 | tr -d '"'"'"' \r')
    TG_CHAT=$(printf  '%s\n' "$raw" | sed -n 's/^COVEX_TELEGRAM_CHAT_ID=//p' | head -1 | tr -d '"'"'"' \r') ;;
  *)
    TG_TOKEN=$(printf '%s\n' "$raw" | sed -n '1p' | tr -d ' \r')
    TG_CHAT=$(printf  '%s\n' "$raw" | sed -n '2p' | tr -d ' \r') ;;
esac
unset raw

# ---- nothing to do? ------------------------------------------------------------------------------
[ -z "$TG_CHAT" ] || exit 0
[ -n "$TG_TOKEN" ] || die "CANNOT DISCOVER: no bot token loads from $TELEGRAM_CRED_FILE (or the credentials directory)"

PY=$(command -v python3 2>/dev/null || command -v python 2>/dev/null || true)
[ -n "$PY" ] || die "CANNOT DISCOVER: python3 is not on PATH, so getUpdates cannot be parsed"

WORK=$(mktemp -d) || die "cannot mktemp"
trap 'rm -rf "$WORK"' EXIT
RESP="$WORK/resp"; ERR="$WORK/err"

# api <method> [curl args...] -> prints the HTTP status (000 when curl itself failed); body in $RESP.
# The URL carries the token, so it is fed to curl on stdin as a --config line: not argv, not `ps`.
api() {
  local method="$1"; shift
  printf 'url = "%s/bot%s/%s"\n' "$API" "$TG_TOKEN" "$method" \
    | curl -sS --max-time 25 --config - -o "$RESP" -w '%{http_code}' "$@" 2>"$ERR"
}
tail_err() { cat "$ERR" "$RESP" 2>/dev/null | tr '\n' ' ' | head -c 200; }

# ---- ask Telegram who has written --------------------------------------------------------------
code=$(api getUpdates); rc=$?
if [ "$rc" -ne 0 ] || [ "$code" != "200" ]; then
  die "getUpdates failed (curl exit $rc, HTTP $code): $(tail_err)"
fi

pick=$("$PY" - "$RESP" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception as e:
    print("ERR getUpdates answer is not JSON (%s)" % type(e).__name__); sys.exit(0)
if not isinstance(d, dict) or d.get("ok") is not True:
    desc = d.get("description", "") if isinstance(d, dict) else ""
    print("ERR getUpdates refused: %s" % str(desc)[:100]); sys.exit(0)
start = None; other = None
for u in d.get("result", []):
    m = u.get("message") if isinstance(u, dict) else None
    if not isinstance(m, dict):
        continue
    chat = m.get("chat") or {}
    if chat.get("type") != "private" or not isinstance(chat.get("id"), int):
        continue
    frm = m.get("from") or {}
    rec = (u.get("update_id", 0), chat["id"], str(frm.get("username") or "-"), str(frm.get("id", "-")))
    if str(m.get("text") or "").startswith("/start"):
        if start is None or rec[0] > start[0]:
            start = rec
    elif other is None or rec[0] > other[0]:
        other = rec
pick = start or other
if pick is None:
    print("NONE"); sys.exit(0)
print("CHAT %d %s %s %s" % (pick[1], pick[2], pick[3], "start" if start else "message"))
PY
)
case "$pick" in
  NONE)    log "no chat yet"; exit 0 ;;
  CHAT\ *) ;;
  *)       die "${pick:-getUpdates answer could not be parsed}" ;;
esac
# shellcheck disable=SC2086
set -- $pick
CHAT="$2"; WHO="$3"; WHOID="$4"; HOW="$5"
case "$CHAT" in ''|*[!0-9-]*) die "getUpdates named a chat id that is not a number" ;; esac
[ "$WHO" = "-" ] && WHO="(no username)" || WHO="@$WHO"

# ---- confirm, then record ---------------------------------------------------------------------
code=$(api sendMessage --data-urlencode "chat_id=$CHAT" --data-urlencode "text=$CONFIRM_TEXT" \
         --data-urlencode "disable_web_page_preview=true"); rc=$?
if [ "$rc" -ne 0 ] || [ "$code" != "200" ]; then
  die "chat $CHAT ($HOW from $WHO, id $WHOID) found, but the confirmation was not accepted (curl exit $rc, HTTP $code), so it is NOT recorded: $(tail_err)"
fi

# Where to record it: the sealed credential when there is one, else the root-only plain file.
target=""
if [ "$SOURCE" = "sealed" ] || { [ "$SOURCE" = "credsdir" ] && [ -e "$TELEGRAM_CRED_FILE" ]; }; then
  target="sealed"
elif [ "$SOURCE" = "plain" ] || { [ "$SOURCE" = "credsdir" ] && [ -e "$TELEGRAM_PLAIN" ]; }; then
  target="plain"
else
  die "chat $CHAT confirmed but there is no credential file on disk to record it in"
fi

if [ "$target" = "sealed" ]; then
  tmp="$TELEGRAM_CRED_FILE.tmp.$$"
  # printf is a bash builtin: the plaintext goes from this shell's memory straight into
  # systemd-creds' stdin, and only the sealed bytes ever reach the disk.
  if ! ( umask 077 && printf '%s\n%s\n' "$TG_TOKEN" "$CHAT" | systemd-creds encrypt --name=covex_telegram - "$tmp" ) 2>"$ERR"; then
    rm -f "$tmp"; die "systemd-creds encrypt failed, chat $CHAT NOT recorded: $(head -c 200 "$ERR" 2>/dev/null | tr '\n' ' ')"
  fi
  chmod 600 "$tmp" 2>/dev/null
  # Read the new credential back BEFORE it replaces the old one: a sealed file that does not
  # decrypt to what was sealed is a silent loss of the token as well as the chat.
  back=$(systemd-creds decrypt --name=covex_telegram "$tmp" - 2>/dev/null)
  if [ "$(printf '%s\n' "$back" | sed -n '1p' | tr -d ' \r')" != "$TG_TOKEN" ] \
     || [ "$(printf '%s\n' "$back" | sed -n '2p' | tr -d ' \r')" != "$CHAT" ]; then
    rm -f "$tmp"; unset back; die "the re-sealed credential does not read back as token + chat $CHAT, so the old one is kept and the chat is NOT recorded"
  fi
  unset back
  mv -f "$tmp" "$TELEGRAM_CRED_FILE" || { rm -f "$tmp"; die "could not move $tmp over $TELEGRAM_CRED_FILE"; }
  where="$TELEGRAM_CRED_FILE (re-sealed, chat id on line 2)"
else
  tmp="$TELEGRAM_PLAIN.tmp.$$"
  ( umask 077 && printf '%s\n%s\n' "$TG_TOKEN" "$CHAT" > "$tmp" ) || die "could not write $tmp"
  chmod 600 "$tmp" 2>/dev/null
  mv -f "$tmp" "$TELEGRAM_PLAIN" || { rm -f "$tmp"; die "could not move $tmp over $TELEGRAM_PLAIN"; }
  where="$TELEGRAM_PLAIN (line 2)"
fi
log "recorded chat $CHAT in $where (claimed by $HOW from $WHO, id $WHOID); confirmation sent; alerts now page Telegram as well as the tracker"
exit 0
