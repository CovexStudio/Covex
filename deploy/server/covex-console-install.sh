#!/bin/bash
# Install the Covex admin console unit, its journal namespace and its environment template.
# Run as root, from the directory that holds the files next to this script.
#
#   sudo ./covex-console-install.sh
#
# What it installs:
#   covex-console.service            -> /etc/systemd/system/covex-console.service
#   journald@console.conf            -> /etc/systemd/journald@console.conf   (90-day retention)
#   covex-onfailure.conf             -> /etc/systemd/system/covex-console.service.d/onfailure.conf
#   covex-console.env.example        -> /etc/covex/console.env   ONLY if absent (never overwritten)
# and creates the covex-console operating-system user if it does not exist.
#
# What it does NOT do, on purpose:
#   - It never starts or enables the console. The role must be provisioned first
#     (deploy/CONSOLE-PROVISIONING.md, five steps, run by hand), and starting a unit whose
#     database role does not exist would only produce a failed unit and an alert. The last
#     lines print the two commands that remain.
#   - It never restarts covex-backend, covex-kaspad, postgresql or nginx. Installing an operator
#     tool is never a reason to bounce a live money service.
#   - It writes no secret anywhere. The environment template carries none: the console
#     authenticates by operating-system identity over the Postgres socket.
#   - It does not install the binary. The console is a MODE of the backend binary
#     (`covex-backend --console`), which the autodeploy already ships; the unit runs whatever
#     /srv/covex/bin/covex-backend currently is (the path deploy/install-binary.sh installs to).
set -euo pipefail
cd "$(dirname "$0")"
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }

for f in covex-console.service journald@console.conf covex-onfailure.conf covex-console.env.example; do
  [ -f "$f" ] || { echo "FATAL: $f is not next to this script; run it from deploy/server/" >&2; exit 1; }
done

# The unit file must be exactly what the repository ships: a CRLF in a unit is a parse error and
# an edited unit is a drifted box. Refuse to install one that carries a carriage return.
if grep -q $'\r' covex-console.service journald@console.conf; then
  echo "FATAL: a shipped unit or journal file carries CRLF line endings; fix the checkout first" >&2
  exit 1
fi

if ! id covex-console >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin covex-console
  echo "created operating-system user covex-console"
fi

install -o root -g root -m 0644 covex-console.service   /etc/systemd/system/covex-console.service
install -o root -g root -m 0644 journald@console.conf   /etc/systemd/journald@console.conf
mkdir -p /etc/systemd/system/covex-console.service.d
install -o root -g root -m 0644 covex-onfailure.conf    /etc/systemd/system/covex-console.service.d/onfailure.conf

mkdir -p /etc/covex
if [ -f /etc/covex/console.env ]; then
  echo "kept the existing /etc/covex/console.env (never overwritten)"
else
  install -o root -g covex-console -m 0640 covex-console.env.example /etc/covex/console.env
  echo "installed /etc/covex/console.env from the template (no secret in it; edit if the socket path or role name differ)"
fi

systemctl daemon-reload
# A namespaced journald instance reads its configuration at start. If one is already running for
# this namespace (a console that was installed before), pick up the retention change now; if none
# is, the first console start creates it with this configuration.
systemctl try-restart systemd-journald@console.service 2>/dev/null || true

echo "installed: covex-console.service, journald@console.conf (90-day retention), the OnFailure drop-in"
echo
echo "NOT started. Remaining steps, in this order:"
echo "  1. provision the read-only role by hand: deploy/CONSOLE-PROVISIONING.md (steps 1 to 5)"
echo "  2. systemctl enable --now covex-console.service"
echo "  3. journalctl --namespace=console -u covex-console.service -n 20   (expect 'console: listening on 127.0.0.1:3007')"
echo "  4. from your machine, open the tunnel: deploy/CONSOLE-TUNNEL.md"
