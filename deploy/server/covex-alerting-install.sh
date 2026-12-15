#!/bin/bash
# Install the Covex box alerting: OnFailure hooks, the self-check timer, and the delivery script.
# Run as root, from the directory that holds the files next to this script.
#
#   sudo ./covex-alerting-install.sh                 # install/refresh units and scripts
#   printf %s '<token>' | sudo ./covex-alerting-install.sh --with-token
#   printf '%s\n' '<bot-token>' | sudo ./covex-alerting-install.sh --with-telegram
#   printf '%s\n%s\n' '<bot-token>' '<chat-id>' | sudo ./covex-alerting-install.sh --with-telegram
#
# --with-token reads the GitHub token from STDIN, never from an argument: an argument is visible
# in `ps` to every user on the box for as long as the command runs. --with-telegram does the same
# for the Telegram bot token, and optionally the chat id, two lines, token first. With the token
# alone, covex-telegram-chat-discover.timer (installed and enabled below) fills in the chat id by
# itself once the owner has sent /start to the bot - see ALERTING.md.
#
# TELEGRAM IS OPTIONAL AND SEPARATION IS NOT.
# The bot whose token goes in here must be a bot created for THIS PROJECT ALONE. A bot shared with
# anything else the operator runs would put those identities in one chat history behind one token,
# and alerts arrive exactly when something is wrong and someone is looking - the worst possible
# moment for a channel to link one thing to another. One project, one bot, one chat. Without a
# Telegram credential everything still alerts through the tracked-issue path; see covex-notify.sh.
#
# What this does NOT do: it never restarts covex-backend, covex-kaspad, postgresql or nginx.
# OnFailure= is attached with a drop-in and applied by `daemon-reload`, which is enough - systemd
# reads OnFailure= at the moment a unit fails, not at the moment it starts. Alerting must never be
# a reason to bounce a live money service.
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

# This candidate selfcheck uses the six-argument, wallet-aware deploy_scope API. Refuse a one-sided
# refresh while an older installed autodeployer only provides the original three-argument form.
# The autodeploy installer performs the inverse check and its candidate deliberately supports both.
scope6_compatible() { # <autodeploy-script>
  local script="$1"
  (
    set -uo pipefail
    export COVEX_AUTODEPLOY_LIB_ONLY=1
    # shellcheck disable=SC1090
    . "$script" >/dev/null 2>&1
    [ "$(deploy_scope aaaa aaaa 1 aaaa 1 aaaa)" = none ]
  )
}
if [ -x /usr/local/sbin/covex-autodeploy.sh ]; then
  scope6_compatible /usr/local/sbin/covex-autodeploy.sh || {
    echo "REFUSING TO INSTALL: installed autodeploy is incompatible with the candidate selfcheck." >&2
    echo "Refresh covex-autodeploy first, then install alerting in the same rollback-protected transaction." >&2
    exit 1
  }
fi
if [ -f ./covex-autodeploy.sh ]; then
  scope6_compatible "$PWD/covex-autodeploy.sh" || {
    echo "REFUSING TO INSTALL: release autodeploy is incompatible with the candidate selfcheck." >&2
    exit 1
  }
fi

# Units that get an OnFailure hook. Add to this list, do not edit the shipped unit files.
UNITS=(
  covex-backup.service
  covex-backup-encrypt.service
  covex-restore-drill.service
  covex-backend.service
  covex-kaspad.service
)

install -o root -g root -m 0700 covex-alert.sh      /usr/local/sbin/covex-alert.sh
install -o root -g root -m 0700 covex-selfcheck.sh  /usr/local/sbin/covex-selfcheck.sh
install -o root -g root -m 0700 covex-notify.sh         /usr/local/sbin/covex-notify.sh
install -o root -g root -m 0700 covex-node-watchdog.sh  /usr/local/sbin/covex-node-watchdog.sh
install -o root -g root -m 0700 covex-reclassify.sh     /usr/local/sbin/covex-reclassify.sh
install -o root -g root -m 0644 'covex-alert@.service'    /etc/systemd/system/'covex-alert@.service'
install -o root -g root -m 0644 covex-selfcheck.service   /etc/systemd/system/covex-selfcheck.service
install -o root -g root -m 0644 covex-selfcheck.timer     /etc/systemd/system/covex-selfcheck.timer
install -o root -g root -m 0644 covex-node-watchdog.service /etc/systemd/system/covex-node-watchdog.service
install -o root -g root -m 0644 covex-node-watchdog.timer   /etc/systemd/system/covex-node-watchdog.timer
install -o root -g root -m 0644 covex-reclassify.service  /etc/systemd/system/covex-reclassify.service
install -o root -g root -m 0644 covex-reclassify.timer    /etc/systemd/system/covex-reclassify.timer
install -o root -g root -m 0700 covex-telegram-chat-discover.sh      /usr/local/sbin/covex-telegram-chat-discover.sh
install -o root -g root -m 0644 covex-telegram-chat-discover.service /etc/systemd/system/covex-telegram-chat-discover.service
install -o root -g root -m 0644 covex-telegram-chat-discover.timer   /etc/systemd/system/covex-telegram-chat-discover.timer
# The Telegram leg of the alert handler. A drop-in on the template, so the shipped unit file stays
# byte-identical; it pages only when the bot is armed and never touches the issue path.
mkdir -p '/etc/systemd/system/covex-alert@.service.d'
install -o root -g root -m 0644 covex-alert-telegram.conf '/etc/systemd/system/covex-alert@.service.d/telegram.conf'

# VERIFY THE VERIFIER, at install time, before the timer is enabled.
# The watchdog is about to be trusted to tell a legitimate initial block download apart from a
# dead node, forever, unattended. Installing it without first watching it go red on every failure
# it claims to catch would be installing a guard nobody has ever seen fail.
if [ -f covex-node-watchdog.selftest.sh ]; then
  echo "proving the watchdog can go red before enabling it..."
  bash covex-node-watchdog.selftest.sh || { echo "REFUSING TO INSTALL: the watchdog selftest failed." >&2; exit 1; }
fi
if [ -f covex-notify.sh ]; then
  echo "proving the alert redaction masks real secret shapes..."
  bash covex-notify.sh --self-test >/dev/null || { echo "REFUSING TO INSTALL: alert redaction is not working." >&2; exit 1; }
  echo "redaction selftest passed"
fi
if [ -f covex-reclassify.selftest.sh ]; then
  echo "proving the reclassify entry point refuses loudly and never mutes a verdict..."
  bash covex-reclassify.selftest.sh || { echo "REFUSING TO INSTALL: the reclassify wrapper selftest failed." >&2; exit 1; }
fi
if [ -f covex-telegram-chat-discover.selftest.sh ]; then
  echo "proving the chat discovery confirms before it seals, and the Telegram leg pages an armed bot..."
  bash covex-telegram-chat-discover.selftest.sh >/dev/null || { echo "REFUSING TO INSTALL: the Telegram discovery selftest failed." >&2; exit 1; }
  echo "telegram discovery selftest passed"
fi

for u in "${UNITS[@]}"; do
  if systemctl cat "$u" >/dev/null 2>&1; then
    mkdir -p "/etc/systemd/system/$u.d"
    install -o root -g root -m 0644 covex-onfailure.conf "/etc/systemd/system/$u.d/onfailure.conf"
    echo "hooked $u"
  else
    echo "SKIP $u - not installed on this box" >&2
  fi
done

case "${1:-}" in
  --with-token)
    mkdir -p /etc/covex
    umask 077
    tmp=$(mktemp)
    trap 'shred -u "$tmp" 2>/dev/null || rm -f "$tmp"' EXIT
    cat > "$tmp"
    [ -s "$tmp" ] || { echo "no token on stdin" >&2; exit 1; }
    # --name must equal the credential ID in covex-alert@.service or systemd refuses to decrypt.
    systemd-creds encrypt --name=covex_alert_token "$tmp" /etc/covex/covex-alert-token.cred
    chmod 600 /etc/covex/covex-alert-token.cred
    echo "credential written to /etc/covex/covex-alert-token.cred"
    ;;
  --with-telegram)
    # Two lines on stdin: bot token, then chat id. Never an argument, for the `ps` reason above,
    # and never echoed back - not even a prefix, because a prefix plus a screenshot is a token.
    mkdir -p /etc/covex
    umask 077
    tmp=$(mktemp)
    trap 'shred -u "$tmp" 2>/dev/null || rm -f "$tmp"' EXIT
    cat > "$tmp"
    lines=$(wc -l < "$tmp")
    [ "$lines" -ge 1 ] || { echo "expected the bot token on stdin (one line), optionally the chat id on a second" >&2; exit 1; }
    systemd-creds encrypt --name=covex_telegram "$tmp" /etc/covex/covex-telegram.cred
    chmod 600 /etc/covex/covex-telegram.cred
    echo "Telegram credential written to /etc/covex/covex-telegram.cred (sealed, root-only)"
    if [ "$lines" -lt 2 ]; then
      echo "no chat id given: send /start to the bot and covex-telegram-chat-discover.timer seals it within 10 minutes"
    fi
    echo "REMINDER: this bot must belong to this project alone. See the header of this script."
    ;;
esac

systemctl daemon-reload
systemctl enable --now covex-selfcheck.timer
systemctl enable --now covex-node-watchdog.timer
systemctl enable --now covex-reclassify.timer
systemctl enable --now covex-telegram-chat-discover.timer
echo
echo "installed. verify with:"
echo "  systemctl show -p OnFailure covex-backup.service    # must echo covex-alert@covex-backup.service"
echo "  systemctl list-timers covex-selfcheck.timer covex-node-watchdog.timer covex-reclassify.timer covex-telegram-chat-discover.timer"
echo "  /usr/local/sbin/covex-notify.sh --probe             # must name at least one backend"
echo "  /usr/local/sbin/covex-telegram-chat-discover.sh; echo \"exit \$?\"   # 'no chat yet' until /start is sent"
echo "  systemctl cat covex-alert@.service | grep -c '^# /etc/systemd/system/covex-alert@.service.d/telegram.conf'   # 1: the Telegram leg is attached"
echo "  /usr/local/sbin/covex-node-watchdog.sh --no-notify --explain; echo \"exit \$?\""
echo "  /usr/local/sbin/covex-selfcheck.sh; echo \"exit \$?\""
