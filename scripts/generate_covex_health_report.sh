#!/usr/bin/env bash
# ============================================================================
# Covex box health report. READ-ONLY: it inspects, it never changes anything.
#
#   bash scripts/generate_covex_health_report.sh            # report to stdout
#   bash scripts/generate_covex_health_report.sh out.md     # report to a file
#
# Run this ON the production box. For the checks that can only be made from
# OUTSIDE it (firewall, Cloudflare origin lock, edge headers) use
# deploy/postdeploy-check.sh instead; the two are complementary.
#
# WHY THIS WAS REWRITTEN
# Every fact in the previous version was stale. It looked for the tree in
# $HOME/<retired-project-name>, probed ports 3005 and 3001, expected pm2,
# expected a testnet-12 node, and told the operator to symlink
# deploy/nginx-covex.conf, a file that has never existed in this repository.
# A diagnostic that reports on a machine which does not exist is worse than no
# diagnostic: it produces confident FAIL lines for things that are fine, and
# confident remediation steps that do damage if followed. Every check below was
# verified against the live box on 2026-08-05.
# ============================================================================
set -uo pipefail

OUT="${1:-}"

SERVICE=covex-backend
NODE_SERVICE=covex-kaspad
BIN=/srv/covex/bin/covex-backend
DEPLOY_STATUS=/srv/covex/bin/last-deploy.txt
HEALTH=http://127.0.0.1:3006/status
NGINX_SITE=/etc/nginx/sites-enabled/covex-api.conf
EXPECTED_NETWORK=mainnet

pass() { echo "| $1 | PASS | $2 |"; }
fail() { echo "| $1 | FAIL | $2 |"; }
warn() { echo "| $1 | WARN | $2 |"; }

# Pull a scalar out of /status without needing jq (not installed on this box).
jsonf() { grep -o "\"$2\":[^,}]*" <<<"$1" | head -1 | cut -d: -f2- | tr -d '"'; }

report() {
  echo "# Covex box health report"
  echo
  echo "**Generated:** $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  echo "**Host:** $(hostname)"
  echo "**System:** $(uname -sr)"
  echo
  echo "## Services"
  echo
  echo "| Component | Status | Detail |"
  echo "|-----------|--------|--------|"

  for unit in "$SERVICE" "$NODE_SERVICE" nginx postgresql; do
    state=$(systemctl is-active "$unit" 2>/dev/null || true)
    case "$state" in
      active) pass "$unit" "active" ;;
      "")     fail "$unit" "systemctl could not report on it (not installed?)" ;;
      *)      fail "$unit" "$state" ;;
    esac
  done

  if [ -f "$BIN" ]; then
    pass "backend binary" "$BIN, $(stat -c %s "$BIN" 2>/dev/null || echo '?') bytes, mtime $(stat -c %y "$BIN" 2>/dev/null | cut -d. -f1)"
  else
    fail "backend binary" "$BIN is missing, and the unit's ExecStart points there"
  fi

  if [ -f "$NGINX_SITE" ]; then
    pass "nginx site" "$NGINX_SITE enabled"
  else
    fail "nginx site" "$NGINX_SITE not enabled, so the API has no TLS edge in front of it"
  fi

  echo
  echo "## API"
  echo
  echo "| Check | Status | Detail |"
  echo "|-------|--------|--------|"

  BODY=$(curl -fsS --max-time 5 "$HEALTH" 2>/dev/null || true)
  if [ -z "$BODY" ]; then
    fail "/status" "no answer on $HEALTH"
  else
    pass "/status" "answered on $HEALTH"
    NET=$(jsonf "$BODY" network)
    if [ "$NET" = "$EXPECTED_NETWORK" ]; then pass "network" "$NET"
    else fail "network" "reports '$NET', expected '$EXPECTED_NETWORK'"; fi
    # The node link is the failure that looks like nothing from outside: the API keeps
    # answering while payment verification is dead. See docs/OPERATIONS_RUNBOOK.md section 2.
    if [ "$(jsonf "$BODY" node_connected)" = "true" ]; then pass "node_connected" "true"
    else fail "node_connected" "FALSE, payment verification is down, see runbook section 2"; fi
    STALLED=$(grep -o '"stalled":[a-z]*' <<<"$BODY" | head -1 | cut -d: -f2)
    if [ "$STALLED" = "false" ]; then pass "indexer" "not stalled"
    else warn "indexer" "stalled='$STALLED', check node_sync in the full /status body"; fi
    echo "| indexed covenants | INFO | $(jsonf "$BODY" indexed_covenants) indexed, $(jsonf "$BODY" active_covenants) active |"
    echo "| running commit | INFO | $(jsonf "$BODY" git_commit_full) |"
  fi

  echo
  echo "## Last deploy"
  echo
  if [ -f "$DEPLOY_STATUS" ]; then
    echo '```'
    cat "$DEPLOY_STATUS"
    echo '```'
    grep -q '^PASS' "$DEPLOY_STATUS" \
      || echo "**The last recorded deploy did not end in PASS.** See deploy/install-binary.sh."
  else
    echo "No $DEPLOY_STATUS, so nothing has been deployed by deploy/install-binary.sh on this box."
  fi

  echo
  echo "## Disk and memory"
  echo
  echo '```'
  df -h / /srv 2>/dev/null
  free -m 2>/dev/null
  echo '```'

  echo
  echo "## What this report does NOT cover"
  echo
  echo "- Firewall exposure, the Cloudflare origin lock and the edge headers: run"
  echo "  \`deploy/postdeploy-check.sh <public-ip>\` from a machine that is not this box."
  echo "- Backup and restore health: those are their own systemd timers"
  echo "  (see deploy/server/covex-backup.timer and covex-restore-drill.timer)."
}

if [ -n "$OUT" ]; then
  mkdir -p "$(dirname "$OUT")" && report > "$OUT" && echo "wrote $OUT"
else
  report
fi
