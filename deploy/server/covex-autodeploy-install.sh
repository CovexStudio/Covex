#!/bin/bash
# Install (or refresh) the box-side auto-deployer. Run as root, from the directory holding it.
#
#   sudo ./covex-autodeploy-install.sh              # install, timer ENABLED and started
#   sudo ./covex-autodeploy-install.sh --paused --pause-operator NAME \
#     --pause-reason TEXT --pause-until YYYY-MM-DDTHH:MM:SSZ
#
# A paused install keeps the timer enabled and active so the watchdog can prove the loop exists.
# Each tick refuses through a structured record that says who paused it, why, and until when.
#
# This never restarts covex-backend itself. Installing the deployer must not be a deploy.
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

# Alerting and autodeploy are separate installers but share deploy_scope as an installed API.
# Prove this candidate accepts both the legacy selfcheck call and the current wallet-aware call
# before replacing the copy on which the box relies. This is hermetic: LIB_ONLY prevents a tick.
scope_contract_compatible() { # <autodeploy-script>
  local script="$1"
  (
    set -uo pipefail
    export COVEX_AUTODEPLOY_LIB_ONLY=1
    # shellcheck disable=SC1090
    . "$script" >/dev/null 2>&1
    [ "$(deploy_scope aaaa aaaa aaaa)" = none ]
    [ "$(deploy_scope aaaa aaaa 1 aaaa 1 aaaa)" = none ]
    if got=$(deploy_scope a b c d 2>/dev/null); then rc=0; else rc=$?; fi
    [ "$rc" -eq 2 ] && [ "$got" = invalid ]
  )
}
scope_contract_compatible "$PWD/covex-autodeploy.sh" || {
  echo "FATAL: candidate covex-autodeploy.sh is incompatible with an installed selfcheck (deploy_scope contract)" >&2
  exit 1
}

PAUSED=0
PAUSE_OPERATOR=""
PAUSE_REASON=""
PAUSE_UNTIL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --paused) PAUSED=1; shift ;;
    --pause-operator) [ $# -ge 2 ] || { echo "missing value for --pause-operator" >&2; exit 2; }; PAUSE_OPERATOR=$2; shift 2 ;;
    --pause-reason) [ $# -ge 2 ] || { echo "missing value for --pause-reason" >&2; exit 2; }; PAUSE_REASON=$2; shift 2 ;;
    --pause-until) [ $# -ge 2 ] || { echo "missing value for --pause-until" >&2; exit 2; }; PAUSE_UNTIL=$2; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
if [ "$PAUSED" = 1 ] && { [ -z "$PAUSE_OPERATOR" ] || [ -z "$PAUSE_REASON" ] || [ -z "$PAUSE_UNTIL" ]; }; then
  echo "FATAL: --paused requires --pause-operator, --pause-reason and --pause-until" >&2
  exit 2
fi
if [ "$PAUSED" = 0 ] && { [ -n "$PAUSE_OPERATOR" ] || [ -n "$PAUSE_REASON" ] || [ -n "$PAUSE_UNTIL" ]; }; then
  echo "FATAL: pause metadata is only valid with --paused" >&2
  exit 2
fi

# The credential must already exist: this reuses the one covex-alert.sh has read since 2026-08-05
# rather than adding a second secret to the money box. If it is absent, alerting is not installed
# either, and that is the thing to fix first.
if [ ! -r /etc/covex/covex-alert-token.cred ]; then
  echo "FATAL: /etc/covex/covex-alert-token.cred is missing." >&2
  echo "  Install alerting first: sudo ./covex-alerting-install.sh --with-token" >&2
  exit 1
fi

# Every tool the script calls, checked here rather than discovered at 03:00 on a Sunday by a unit
# that fails for a reason unrelated to deploying. Since 2026-08-10 the deployer BUILDS on this
# box, so the build chain is load-bearing too: git and tar for the source and the bundle, npm for
# the frontend, nice/ionice to keep the money path ahead of the compiler.
missing=
for c in curl git tar npm sha256sum flock df awk nice ionice systemctl; do
  command -v "$c" >/dev/null 2>&1 || missing="$missing $c"
done
command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1 || missing="$missing python3"
[ -z "$missing" ] || { echo "FATAL: missing required tools:$missing" >&2; exit 1; }

# The Rust toolchain the sandboxed unit uses lives OUTSIDE any HOME (ProtectHome=true): a system
# install at /opt. If it is absent, install it first (one-time, as root):
#   mkdir -p /opt/rustup /opt/cargo
#   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs -o /tmp/rustup-init.sh
#   RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo sh /tmp/rustup-init.sh -y --profile minimal \
#     --default-toolchain stable --no-modify-path && rm /tmp/rustup-init.sh
RUST_TC_BIN="${COVEX_RUST_TC_BIN:-/opt/rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}"
if [ ! -x "$RUST_TC_BIN/cargo" ] || [ ! -x "$RUST_TC_BIN/rustc" ]; then
  echo "FATAL: no toolchain at $RUST_TC_BIN (the on-box build needs the /opt install; see the comment above)" >&2
  exit 1
fi

# Prove the refusal logic before replacing the copy the timer trusts. This includes mutations of
# pause metadata, node health, tag identity and dead credentials.
bash ./covex-autodeploy.selftest.sh

if [ "$PAUSED" = 1 ]; then
  requested_pause=$(mktemp) || { echo "FATAL: could not validate requested pause" >&2; exit 2; }
  trap 'rm -f "$requested_pause"' EXIT
  printf 'version=1\noperator=%s\nreason=%s\nexpires_at=%s\n' \
    "$PAUSE_OPERATOR" "$PAUSE_REASON" "$PAUSE_UNTIL" > "$requested_pause"
  requested_verdict=$(
    COVEX_AUTODEPLOY_LIB_ONLY=1 . ./covex-autodeploy.sh >/dev/null 2>&1
    pause_verdict "$requested_pause" "$(date -u +%s)"
  )
  rm -f "$requested_pause"
  trap - EXIT
  case "$requested_verdict" in
    ACTIVE*) ;;
    *) echo "FATAL: requested pause metadata is invalid: $requested_verdict" >&2; exit 2 ;;
  esac
fi

# Never convert the legacy zero-byte switch into an alert loop merely by refreshing the
# deployer. A paused install replaces any old record atomically with explicit metadata. An
# unpaused refresh accepts only an already-valid active record; expired or malformed state needs
# the operator to choose resume or a new pause before any installed file changes.
if [ "$PAUSED" = 0 ] && [ -e /etc/covex/auto-deploy.disabled ]; then
  existing_pause=$(
    COVEX_AUTODEPLOY_LIB_ONLY=1 . ./covex-autodeploy.sh >/dev/null 2>&1
    pause_verdict /etc/covex/auto-deploy.disabled "$(date -u +%s)"
  )
  case "$existing_pause" in
    ACTIVE*) ;;
    *)
      echo "FATAL: existing pause control must be resolved before refresh: $existing_pause" >&2
      echo "  Re-run with --paused and complete metadata, or clear it explicitly with the control tool." >&2
      exit 2
      ;;
  esac
fi

install -o root -g root -m 0700 covex-autodeploy.sh      /usr/local/sbin/covex-autodeploy.sh
install -o root -g root -m 0700 covex-autodeploy-control.sh /usr/local/sbin/covex-autodeploy-control.sh
install -o root -g root -m 0644 covex-autodeploy.service /etc/systemd/system/covex-autodeploy.service
install -o root -g root -m 0644 covex-autodeploy.timer   /etc/systemd/system/covex-autodeploy.timer

mkdir -p /var/lib/covex-autodeploy
chmod 700 /var/lib/covex-autodeploy

systemctl daemon-reload

# Prove the unit parses and the credential decrypts BEFORE arming a timer that restarts the money
# daemon. A dry run exercises every step including the download and the sha256, then calls the
# installer in check-only mode, which changes nothing.
echo
echo "== dry run: everything except the actual install =="
if COVEX_AUTODEPLOY_DRY_RUN=1 \
   COVEX_AUTODEPLOY_KILL=/var/lib/covex-autodeploy/install-preflight.no-pause \
   /usr/local/sbin/covex-autodeploy.sh; then
  echo "== dry run OK =="
else
  rc=$?
  echo "FATAL: dry run exited $rc; timer was not armed" >&2
  exit "$rc"
fi

if [ "$PAUSED" = 1 ]; then
  /usr/local/sbin/covex-autodeploy-control.sh pause \
    --operator "$PAUSE_OPERATOR" --reason "$PAUSE_REASON" --until "$PAUSE_UNTIL"
fi

systemctl enable --now covex-autodeploy.timer
[ "$(systemctl is-enabled covex-autodeploy.timer 2>/dev/null)" = "enabled" ] || {
  echo "FATAL: covex-autodeploy.timer is not enabled after install" >&2; exit 2;
}
[ "$(systemctl is-active covex-autodeploy.timer 2>/dev/null)" = "active" ] || {
  echo "FATAL: covex-autodeploy.timer is not active after install" >&2; exit 2;
}
echo
if [ "$PAUSED" = 1 ]; then
  echo "installed with timer active and deployment paused by structured control."
elif [ -e /etc/covex/auto-deploy.disabled ]; then
  echo "installed with timer active; the existing pause record remains in force."
  /usr/local/sbin/covex-autodeploy-control.sh status
else
  echo "installed and armed."
fi

cat <<'EOS'

verify with:
  systemctl list-timers covex-autodeploy.timer
  cat /var/lib/covex-autodeploy/last-run.txt
  sudo journalctl -u covex-autodeploy.service -n 40

turn it OFF instantly, without editing anything:
  sudo covex-autodeploy-control.sh pause --operator NAME --reason TEXT --until YYYY-MM-DDTHH:MM:SSZ

turn it back on:
  sudo covex-autodeploy-control.sh resume

a commit that failed to deploy is quarantined and will NOT be retried. See why, then clear it:
  cat /var/lib/covex-autodeploy/quarantine
  sudo rm /var/lib/covex-autodeploy/quarantine
EOS
