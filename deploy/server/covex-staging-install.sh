#!/bin/bash
# Install the STAGING auto-deploy on the box. Run as root, from the directory holding these files.
#
#   sudo ./covex-staging-install.sh                              # install scripts and units
#   printf %s '<read-only token>' | sudo ./covex-staging-install.sh --with-ci-token
#
# The timer is enabled ONLY once a CI token exists. A timer that runs every fifteen minutes and
# exits 78 "not configured" every time is a unit that is permanently failed for a reason that is
# not a failure, and a permanently red unit is one the operator stops reading - which is how the
# next genuinely red unit gets missed.
#
# The token needs exactly one permission: read this repository's Actions artifacts. Nothing else.
# On a fine-grained token that is Repository permissions -> Actions: Read-only, on this repository
# only. It cannot write code, cannot open issues, and cannot reach any other repository. That is
# the whole reason a credential is acceptable on this box at all; see the header of
# covex-staging-autodeploy.sh for the full argument, and deploy/STAGING.md for the trade against
# putting an SSH key in GitHub Actions instead.
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

REPO_DEPLOY=$(cd .. && pwd)

install -o root -g root -m 0700 covex-staging-autodeploy.sh /usr/local/sbin/covex-staging-autodeploy.sh
install -o root -g root -m 0755 "$REPO_DEPLOY/install-frontend.sh" /usr/local/sbin/covex-install-frontend.sh
mkdir -p /etc/covex
install -o root -g root -m 0644 "$REPO_DEPLOY/nginx-covex-staging.conf" /etc/covex/nginx-covex-staging.conf
install -o root -g root -m 0644 covex-staging-autodeploy.service /etc/systemd/system/covex-staging-autodeploy.service
install -o root -g root -m 0644 covex-staging-autodeploy.timer   /etc/systemd/system/covex-staging-autodeploy.timer

# The staging tree, created here rather than by the first deploy, so that the nginx config can be
# installed and tested before anything has ever been shipped to it.
mkdir -p /var/www/covex-staging-releases
chmod 755 /var/www/covex-staging-releases

if [ "${1:-}" = "--with-ci-token" ]; then
  umask 077
  tmp=$(mktemp)
  trap 'shred -u "$tmp" 2>/dev/null || rm -f "$tmp"' EXIT
  cat > "$tmp"
  [ -s "$tmp" ] || { echo "no token on stdin" >&2; exit 1; }
  systemd-creds encrypt --name=covex_ci_token "$tmp" /etc/covex/covex-ci-token.cred
  chmod 600 /etc/covex/covex-ci-token.cred
  echo "CI credential written to /etc/covex/covex-ci-token.cred"
fi

systemctl daemon-reload

if [ -r /etc/covex/covex-ci-token.cred ]; then
  systemctl enable --now covex-staging-autodeploy.timer
  echo "staging auto-deploy timer ENABLED"
else
  systemctl disable --now covex-staging-autodeploy.timer 2>/dev/null || true
  echo "staging auto-deploy timer NOT enabled: no CI token installed yet."
  echo "Install one with:  printf %s '<token>' | sudo ./covex-staging-install.sh --with-ci-token"
fi

echo
echo "installed. verify with:"
echo "  sudo /usr/local/sbin/covex-staging-autodeploy.sh --dry-run"
echo "  systemctl list-timers covex-staging-autodeploy.timer"
echo "  curl -sk --resolve staging.covex.studio:443:127.0.0.1 -D - -o /dev/null https://staging.covex.studio/"
echo
echo "PRODUCTION IS NOT TOUCHED BY ANY OF THIS. It is still deployed only by a human running"
echo "deploy/ship-frontend.sh. Confirm production is intact after any staging change with:"
echo "  readlink /var/www/covex && cat /var/www/covex-releases/last-deploy.txt"
