#!/usr/bin/env bash
# Create, inspect or clear the structured auto-deploy pause record.
#
# The record is data, never shell, and is written atomically with root-only permissions. The
# deployer validates the same record through pause_verdict before making any production change.
set -euo pipefail

PAUSE_FILE=${COVEX_AUTODEPLOY_KILL:-/etc/covex/auto-deploy.disabled}
LIB=${COVEX_AUTODEPLOY_LIB:-/usr/local/sbin/covex-autodeploy.sh}

usage() {
  cat >&2 <<'EOF'
usage:
  covex-autodeploy-control.sh pause --operator NAME --reason TEXT --until YYYY-MM-DDTHH:MM:SSZ
  covex-autodeploy-control.sh resume
  covex-autodeploy-control.sh status
EOF
  exit 2
}

[ $# -ge 1 ] || usage
ACTION=$1
shift

if [ ! -r "$LIB" ]; then
  echo "FATAL: deployer library is not readable at $LIB" >&2
  exit 2
fi
export COVEX_AUTODEPLOY_LIB_ONLY=1
# shellcheck disable=SC1090
. "$LIB"
unset COVEX_AUTODEPLOY_LIB_ONLY
type pause_verdict >/dev/null 2>&1 || {
  echo "FATAL: pause_verdict is unavailable from $LIB" >&2
  exit 2
}

case "$ACTION" in
  status)
    [ $# -eq 0 ] || usage
    pause_verdict "$PAUSE_FILE" "$(date -u +%s)"
    ;;

  pause)
    [ "$(id -u)" -eq 0 ] || { echo "FATAL: pause requires root" >&2; exit 2; }
    operator=""
    reason=""
    until=""
    while [ $# -gt 0 ]; do
      case "$1" in
        --operator) [ $# -ge 2 ] || usage; operator=$2; shift 2 ;;
        --reason)   [ $# -ge 2 ] || usage; reason=$2; shift 2 ;;
        --until)    [ $# -ge 2 ] || usage; until=$2; shift 2 ;;
        *) usage ;;
      esac
    done
    [ -n "$operator" ] && [ -n "$reason" ] && [ -n "$until" ] || usage
    case "$operator$reason" in
      *$'\n'*|*$'\r'*|*$'\t'*)
        echo "FATAL: operator and reason must be single-line printable text" >&2
        exit 2
        ;;
    esac
    if ! [[ "$until" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]]; then
      echo "FATAL: --until must use UTC YYYY-MM-DDTHH:MM:SSZ" >&2
      exit 2
    fi
    until_epoch=$(date -u -d "$until" +%s 2>/dev/null) || {
      echo "FATAL: --until is not a real UTC timestamp" >&2
      exit 2
    }
    now_epoch=$(date -u +%s)
    [ "$until_epoch" -gt "$now_epoch" ] || {
      echo "FATAL: --until must be in the future" >&2
      exit 2
    }

    parent=$(dirname "$PAUSE_FILE")
    mkdir -p "$parent"
    tmp=$(mktemp "$parent/.auto-deploy.disabled.XXXXXX") || {
      echo "FATAL: could not create an atomic pause record in $parent" >&2
      exit 2
    }
    trap 'rm -f "$tmp"' EXIT
    umask 077
    printf 'version=1\noperator=%s\nreason=%s\nexpires_at=%s\n' \
      "$operator" "$reason" "$until" > "$tmp"
    chmod 600 "$tmp"
    verdict=$(pause_verdict "$tmp" "$now_epoch")
    case "$verdict" in
      ACTIVE*) ;;
      *) echo "FATAL: generated pause record did not validate: $verdict" >&2; exit 2 ;;
    esac
    mv -f "$tmp" "$PAUSE_FILE"
    trap - EXIT
    echo "PAUSED ${verdict#ACTIVE }"
    ;;

  resume)
    [ $# -eq 0 ] || usage
    [ "$(id -u)" -eq 0 ] || { echo "FATAL: resume requires root" >&2; exit 2; }
    if [ -e "$PAUSE_FILE" ]; then
      verdict=$(pause_verdict "$PAUSE_FILE" "$(date -u +%s)")
      rm -f "$PAUSE_FILE"
      echo "RESUMED removed pause record: $verdict"
    else
      echo "RESUMED no pause record was present"
    fi
    ;;

  *) usage ;;
esac
