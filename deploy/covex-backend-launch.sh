#!/bin/bash
# Covex backend launcher. systemd decrypts the DB credential into
# $CREDENTIALS_DIRECTORY (ramfs, per-service); the password never exists in a
# config file or the unit environment.
set -euo pipefail
if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -f "$CREDENTIALS_DIRECTORY/covex-db-web" ]; then
  PW=$(cat "$CREDENTIALS_DIRECTORY/covex-db-web")
  export DATABASE_URL="postgres://covex_web:${PW}@127.0.0.1:5432/covex_app"
  unset PW
fi
exec /srv/covex/bin/covex-backend
