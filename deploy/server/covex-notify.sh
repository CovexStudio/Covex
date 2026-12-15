#!/bin/bash
# Deliver one alert to a human, through whichever backend this box actually has.
#
# WHY THIS EXISTS SEPARATELY FROM covex-alert.sh
# covex-alert.sh is a GitHub-issue alerter that builds its own body from a systemd unit name. It
# is good at what it does and it is what already works on this box, so nothing here replaces it.
# What was missing is a place to decide WHERE an alert goes, so that a check does not have to know.
# The operator asked for Telegram. No Telegram credential exists for this project yet, so a
# notifier that only knew how to speak Telegram would have been a notifier that did nothing, and
# a notifier that does nothing is worse than none: the box would look quiet and be deaf.
#
# So this is a router with two backends and one rule:
#
#   telegram  enabled ONLY when this project's OWN bot token and chat id are present on the box.
#   github    the existing tracked-issue alerting, via covex-alert.sh. It works today.
#   neither   is a HARD FAILURE. Exit 3, "cannot notify". Never a quiet success.
#
# Both configured backends are used, not just the first. Telegram is the page you see in a minute;
# the GitHub issue is the durable, de-duplicated record with a 6h cooldown that covex-alert.sh
# already implements. Sending to both is not spam - the issue side de-duplicates by title - and it
# means losing one channel never loses the alert. Set COVEX_NOTIFY_BACKENDS to narrow it.
#
# SEPARATION (deploy/EGRESS.md, and it is not a formality)
# The Telegram bot configured here must be a bot created for THIS PROJECT ONLY. One bot messaging
# about several things the operator runs would put those identities in one chat history, behind one
# token, readable by anyone who ever gets that token or that phone. Alerts arrive precisely when
# something is wrong and someone is looking. That is the worst possible moment for a channel to
# link one thing the operator runs to another. One project, one bot, one chat.
#
# THE TOKEN IS NEVER ON A COMMAND LINE
# curl reads the URL from a --config file on stdin, so the bot token never appears in argv and
# therefore never appears in `ps` for other users on the box, and never in a shell history.
#
# REDACTION
# Every alert body is passed through redact() before it leaves this machine. Journal tails and
# check output are pasted into alerts, and an alert that leaks a credential while reporting an
# outage has made the outage worse.
#
# USAGE
#   covex-notify.sh --subject "<one line>" --body-file <file> [--fingerprint <id>]
#   covex-notify.sh --probe        # report which backends exist; exit 3 if NONE. Sends nothing.
#   covex-notify.sh --self-test    # prove redaction and routing on a body full of secret shapes.
#
# EXIT CODES
#   0  delivered by at least one backend (or --probe found at least one)
#   1  a backend was configured but delivery failed on every one of them
#   3  NO backend is configured at all - this box cannot notify anybody
#   64 usage error
set -uo pipefail

STATE=/var/lib/covex-notify
TELEGRAM_CRED_FILE=${COVEX_TELEGRAM_CRED:-/etc/covex/covex-telegram.cred}
TELEGRAM_PLAIN=${COVEX_TELEGRAM_FILE:-/etc/covex/telegram.conf}
ALERT_SH=${COVEX_ALERT_SH:-/usr/local/sbin/covex-alert.sh}
BACKENDS=${COVEX_NOTIFY_BACKENDS:-telegram,github}
API=${COVEX_TELEGRAM_API:-https://api.telegram.org}
HOST=$(hostname -s 2>/dev/null || echo unknown)

log() { echo "covex-notify: $*"; }

# ---- redaction --------------------------------------------------------------------------------
# The first six patterns are lifted from covex-alert.sh deliberately: the same shapes run on this
# box, and two alerters disagreeing about what a secret looks like is how one of them leaks. The
# seventh is new and is the one this file adds the risk of - a Telegram bot token is
# <digits>:<35ish base64ish chars> and matches none of the others.
redact() {
  sed -E \
    -e 's#gh[pousr]_[A-Za-z0-9]{16,}#***REDACTED-TOKEN***#g' \
    -e 's#github_pat_[A-Za-z0-9_]{20,}#***REDACTED-TOKEN***#g' \
    -e 's#AGE-SECRET-KEY-[A-Z0-9]+#***REDACTED-AGE-IDENTITY***#g' \
    -e 's#postgres(ql)?://[^[:space:]"]+#postgres://***REDACTED***#g' \
    -e 's#[Bb]earer[[:space:]]+[A-Za-z0-9._~+/-]{20,}#Bearer ***REDACTED***#g' \
    -e 's#(-----BEGIN [A-Z ]*PRIVATE KEY-----).*#\1 ***REDACTED***#g' \
    -e 's#[0-9]{6,12}:[A-Za-z0-9_-]{30,}#***REDACTED-BOT-TOKEN***#g' \
    -e 's#(kaspa|kaspatest):[a-z0-9]{60,}#\1:***REDACTED-ADDRESS***#g' \
    -e 's#\b(password|passwd|secret|token|api[_-]?key|apikey|seed|seedphrase|mnemonic|private[_-]?key)\b[[:space:]]*[=:].*#\1=***REDACTED***#gI' \
    -e 's#\b(password|passwd|secret|token|api[_-]?key|apikey|seed|seedphrase|mnemonic|private[_-]?key)\b[[:space:]]+[A-Za-z0-9._/+-]{8,}#\1=***REDACTED***#gI'
}
# The last two rules replaced one that looked equivalent and was not, and the self-test below is
# what found it rather than an incident:
#
#   the old pattern was `(keyword)([=:][[:space:]]*|[[:space:]]+)[^[:space:]"]+`, which on the line
#   `password = correcthorsebatterystaple` matched "password" + " " + "=" and rewrote it to
#   `password=***REDACTED***  correcthorsebatterystaple`. The word REDACTED appeared, the secret
#   was still there, and every eye that skimmed the alert would have read it as safe.
#
# So: on a `key = value` or `key: value` line the redaction now runs to END OF LINE, because a
# multi-word value (a mnemonic is twelve words) is otherwise only half covered. On a whitespace
# separated `key value` the following token is masked only when it is at least 8 characters of
# secret-shaped charset, so ordinary prose ("the seed of the problem") is not mangled into
# unreadability. Over-redacting an alert costs legibility; under-redacting one costs the secret.

# ---- telegram credential ------------------------------------------------------------------------
# Three sources, most protected first. All of them carry the same two lines: bot token, then chat
# id. TG_TOKEN and TG_CHAT are locals of this shell and are never exported, never printed, and
# never passed as an argument to anything.
TG_TOKEN=""
TG_CHAT=""
TG_SOURCE=""
TG_REFUSED=""

load_telegram() {
  local raw=""
  if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -r "$CREDENTIALS_DIRECTORY/covex_telegram" ]; then
    raw=$(cat "$CREDENTIALS_DIRECTORY/covex_telegram" 2>/dev/null)
    TG_SOURCE="systemd credential"
  elif [ -r "$TELEGRAM_CRED_FILE" ]; then
    raw=$(systemd-creds decrypt --name=covex_telegram "$TELEGRAM_CRED_FILE" - 2>/dev/null)
    TG_SOURCE="sealed file $TELEGRAM_CRED_FILE"
  elif [ -e "$TELEGRAM_PLAIN" ]; then
    # A plaintext credential is allowed, but only if it is genuinely root-only. A 0644 token file
    # is readable by every process on the box including the backend that faces the internet, so
    # this REFUSES it and says so rather than quietly using it.
    local mode owner
    mode=$(stat -c '%a' "$TELEGRAM_PLAIN" 2>/dev/null || echo "")
    owner=$(stat -c '%U' "$TELEGRAM_PLAIN" 2>/dev/null || echo "")
    if [ "$mode" != "600" ] && [ "$mode" != "400" ]; then
      TG_REFUSED="$TELEGRAM_PLAIN is mode ${mode:-unknown}; refusing to read a token any other process can read (chmod 600)"
    elif [ "$owner" != "root" ]; then
      TG_REFUSED="$TELEGRAM_PLAIN is owned by ${owner:-unknown}, not root; refusing to read it"
    else
      raw=$(cat "$TELEGRAM_PLAIN" 2>/dev/null)
      TG_SOURCE="root-only file $TELEGRAM_PLAIN"
    fi
  fi
  [ -n "$raw" ] || return 1
  # Accept either two bare lines or KEY=VALUE lines, because the operator will type this once by
  # hand and both shapes are the obvious thing to type.
  case "$raw" in
    *COVEX_TELEGRAM_*)
      TG_TOKEN=$(printf '%s\n' "$raw" | sed -n 's/^COVEX_TELEGRAM_TOKEN=//p'   | head -1 | tr -d '"'"'"' \r')
      TG_CHAT=$(printf  '%s\n' "$raw" | sed -n 's/^COVEX_TELEGRAM_CHAT_ID=//p' | head -1 | tr -d '"'"'"' \r')
      ;;
    *)
      TG_TOKEN=$(printf '%s\n' "$raw" | sed -n '1p' | tr -d ' \r')
      TG_CHAT=$(printf  '%s\n' "$raw" | sed -n '2p' | tr -d ' \r')
      ;;
  esac
  [ -n "$TG_TOKEN" ] && [ -n "$TG_CHAT" ]
}

telegram_configured() {
  case ",$BACKENDS," in *,telegram,*) : ;; *) return 1 ;; esac
  load_telegram
}

github_configured() {
  case ",$BACKENDS," in *,github,*) : ;; *) return 1 ;; esac
  [ -x "$ALERT_SH" ] || return 1
  # covex-alert.sh spools and exits non-zero without a token, which is honest but is not a backend
  # that can deliver. So "configured" means the token it needs is actually reachable.
  [ -r "${COVEX_ALERT_CRED:-/etc/covex/covex-alert-token.cred}" ] \
    || { [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -r "$CREDENTIALS_DIRECTORY/covex_alert_token" ]; }
}

# ---- telegram delivery ---------------------------------------------------------------------------
send_telegram() { # send_telegram <subject> <body-file>
  local subject="$1" bodyfile="$2" text code
  # 4096 is Telegram's hard limit for one message. Truncate with a visible marker rather than
  # letting the API reject the whole thing and losing the alert.
  text=$(printf '%s\n\n%s\n' "$subject" "$(cat "$bodyfile")" | redact | head -c 3800)
  printf '%s\n' "$text" > "$STATE/.tg.$$"
  printf '%s\n' "[truncated at 3800 chars]" >> "$STATE/.tg.$$"

  # The URL, and therefore the token, is fed to curl on stdin. It is not in argv, so it is not in
  # `ps`, and --config files are not logged by curl.
  code=$(printf 'url = "%s/bot%s/sendMessage"\n' "$API" "$TG_TOKEN" \
    | curl -sS --max-time 25 --config - \
        -o "$STATE/.tgresp.$$" -w '%{http_code}' \
        --data-urlencode "chat_id=${TG_CHAT}" \
        --data-urlencode "disable_web_page_preview=true" \
        --data-urlencode "text@$STATE/.tg.$$" 2>/dev/null)
  local rc=$?
  rm -f "$STATE/.tg.$$"
  if [ "$rc" -ne 0 ] || [ "$code" != "200" ]; then
    # The response body can echo the request. Redact it before it reaches a log.
    log "TELEGRAM FAILED: curl rc=$rc http=$code $(head -c 200 "$STATE/.tgresp.$$" 2>/dev/null | redact)"
    rm -f "$STATE/.tgresp.$$"
    return 1
  fi
  rm -f "$STATE/.tgresp.$$"
  log "telegram delivered (${TG_SOURCE})"
  return 0
}

# ---- github delivery ------------------------------------------------------------------------------
# No second issue implementation is written here. covex-alert.sh --raw takes a finished title and
# body and gives us everything it already gets right: one tracked issue per title, comment rather
# than duplicate, the 6h cooldown, the on-disk spool when GitHub is unreachable, and the delivery
# verdict that covex-selfcheck.sh grades. The title must stay STABLE for a condition, because it is
# the de-duplication key; the changing numbers belong in the body.
send_github() { # send_github <subject> <body-file> <fingerprint>
  local subject="$1" bodyfile="$2" fp="$3" rc
  redact < "$bodyfile" > "$STATE/.gh.$$"
  "$ALERT_SH" --raw "[ops] ${subject}" "$STATE/.gh.$$" 2>&1 | redact
  rc=${PIPESTATUS[0]}
  rm -f "$STATE/.gh.$$"
  [ "$rc" -eq 0 ] && log "github issue alerting accepted the alert"
  return "$rc"
}

# ---- argument parsing -------------------------------------------------------------------------------
SUBJECT=""
BODY_FILE=""
FINGERPRINT=""
MODE="send"
while [ $# -gt 0 ]; do
  case "$1" in
    --subject)     SUBJECT="${2:-}"; shift 2 ;;
    --body-file)   BODY_FILE="${2:-}"; shift 2 ;;
    --fingerprint) FINGERPRINT="${2:-}"; shift 2 ;;
    --probe)       MODE="probe"; shift ;;
    --self-test)   MODE="selftest"; shift ;;
    -h|--help)     sed -n '2,50p' "$0"; exit 0 ;;
    *) echo "covex-notify: unknown argument '$1'" >&2; exit 64 ;;
  esac
done

# Only the SEND path needs somewhere to stage a payload. --probe and --self-test deliberately do
# not, so they can run as an ordinary user on a CI runner where /var/lib is not writable - which is
# where the redaction gate runs on every pull request.
if [ "$MODE" = "send" ]; then
  mkdir -p "$STATE" 2>/dev/null || { echo "covex-notify: cannot create $STATE" >&2; exit 1; }
  chmod 700 "$STATE" 2>/dev/null || true
fi

# ---- probe ------------------------------------------------------------------------------------------
# The point of --probe is to make "this box cannot tell anybody anything" an alertable condition in
# its own right, checkable on a timer, instead of something discovered during an outage.
if [ "$MODE" = "probe" ]; then
  have=0
  enabled() { case ",$BACKENDS," in *,"$1",*) return 0 ;; *) return 1 ;; esac; }
  if telegram_configured; then echo "telegram: CONFIGURED (${TG_SOURCE})"; have=1
  elif ! enabled telegram; then echo "telegram: DISABLED by COVEX_NOTIFY_BACKENDS=$BACKENDS"
  else echo "telegram: not configured${TG_REFUSED:+ (REFUSED: $TG_REFUSED)}"; fi
  if github_configured; then echo "github:   CONFIGURED ($ALERT_SH)"; have=1
  elif ! enabled github; then echo "github:   DISABLED by COVEX_NOTIFY_BACKENDS=$BACKENDS"
  else echo "github:   not configured (need $ALERT_SH and its token credential)"; fi
  if [ "$have" -eq 0 ]; then
    echo "CANNOT NOTIFY: no alerting backend exists on this box. Every check that thinks it is"
    echo "reporting a failure is reporting it to nobody."
    exit 3
  fi
  exit 0
fi

# ---- self-test --------------------------------------------------------------------------------------
# Proves the redaction on a body that ACTUALLY contains secret shapes, without sending anything.
if [ "$MODE" = "selftest" ]; then
  tmp=$(mktemp) || exit 1
  trap 'rm -f "$tmp" "$tmp.out"' EXIT
  cat > "$tmp" <<'SECRETS'
github classic: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789
github fine:    github_pat_11ABCDEFG0abcdefghijklmnopqrstuvwxyz1234567890
telegram bot:   8123456789:AAH0kL9xQwErTyUiOpAsDfGhJkLzXcVbNmQ
age identity:   AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ
database:       postgresql://covex:hunter2@127.0.0.1:5432/covex
authorization:  Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9abcdefg
password = correcthorsebatterystaple
mnemonic: abandon abandon abandon abandon
-----BEGIN OPENSSH PRIVATE KEY-----b3BlbnNzaC1rZXktdjEAAAA
kaspa:qrc3hfvywhatever00000000000000000000000000000000000000000000000000
harmless: the node tip has not advanced in 9525 seconds
harmless: stall_reason node_tip_frozen at 61 percent, server_tokens off
SECRETS
  redact < "$tmp" > "$tmp.out"
  echo "--- redacted body ---"
  cat "$tmp.out"
  echo "---------------------"
  leaks=0
  while IFS= read -r pat; do
    if grep -qF -- "$pat" "$tmp.out"; then echo "LEAK: '$pat' survived redaction"; leaks=1; fi
  done <<'PATTERNS'
ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789
github_pat_11ABCDEFG0abcdefghijklmnopqrstuvwxyz1234567890
8123456789:AAH0kL9xQwErTyUiOpAsDfGhJkLzXcVbNmQ
AGE-SECRET-KEY-1QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ
hunter2
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9abcdefg
correcthorsebatterystaple
abandon abandon abandon abandon
b3BlbnNzaC1rZXktdjEAAAA
qrc3hfvywhatever00000000000000000000000000000000000000000000000000
PATTERNS
  # Non-vacuity: a redactor that deleted everything would also "pass" the loop above. So prove a
  # harmless line SURVIVES. Without this the whole self-test is satisfied by `cat /dev/null`.
  if ! grep -q "has not advanced in 9525 seconds" "$tmp.out"; then
    echo "VACUOUS: the redactor destroyed non-secret text too, so passing means nothing"; leaks=1
  fi
  if ! grep -q "stall_reason node_tip_frozen at 61 percent" "$tmp.out"; then
    echo "VACUOUS: ordinary operational text did not survive, so an alert would be unreadable"; leaks=1
  fi

  # DRIFT GUARD. covex-alert.sh has its own copy of these rules, because it is the older alerter
  # and runs on its own. Two redactors that disagree about what a secret looks like is how one of
  # them leaks, and it will be the one nobody tested. This does not re-test that file; it refuses
  # to pass while the two have drifted apart.
  alert_sh="$(dirname "$0")/covex-alert.sh"
  [ -f "$alert_sh" ] || alert_sh="$ALERT_SH"
  if [ -f "$alert_sh" ]; then
    for rule in 'REDACTED-BOT-TOKEN' 'mnemonic|private\[_-\]?key)\\b\[\[:space:\]\]\*\[=:\]'; do
      grep -qE "$rule" "$alert_sh" || { echo "DRIFT: $alert_sh is missing a redaction rule this file has"; leaks=1; }
    done
  fi
  [ "$leaks" -eq 0 ] || { echo "REDACTION SELF-TEST FAILED"; exit 1; }
  echo "REDACTION SELF-TEST PASS: every secret shape was masked and ordinary text survived"
  exit 0
fi

# ---- send ---------------------------------------------------------------------------------------------
[ -n "$SUBJECT" ] || { echo "covex-notify: --subject is required" >&2; exit 64; }
[ -n "$BODY_FILE" ] && [ -f "$BODY_FILE" ] || { echo "covex-notify: --body-file must name a file" >&2; exit 64; }
[ -n "$FINGERPRINT" ] || FINGERPRINT=$(printf '%s' "$SUBJECT" | sha256sum | cut -c1-12)

SUBJECT=$(printf '%s' "$SUBJECT" | redact | tr -d '\n' | head -c 200)

configured=0
delivered=0

if telegram_configured; then
  configured=$((configured+1))
  send_telegram "[covex/${HOST}] ${SUBJECT}" "$BODY_FILE" && delivered=$((delivered+1))
elif [ -n "$TG_REFUSED" ]; then
  log "telegram REFUSED: $TG_REFUSED"
fi

if github_configured; then
  configured=$((configured+1))
  send_github "$SUBJECT" "$BODY_FILE" "$FINGERPRINT" && delivered=$((delivered+1))
fi

if [ "$configured" -eq 0 ]; then
  echo "covex-notify: CANNOT NOTIFY - no backend is configured on this box." >&2
  echo "covex-notify: the alert below was NOT delivered to anyone:" >&2
  echo "covex-notify:   $SUBJECT" >&2
  exit 3
fi
if [ "$delivered" -eq 0 ]; then
  echo "covex-notify: every configured backend ($configured) failed to deliver." >&2
  exit 1
fi
log "delivered via $delivered of $configured configured backend(s)"
exit 0
