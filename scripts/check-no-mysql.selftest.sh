#!/usr/bin/env bash
# Exercise the real graph check on unmodified and substituted build inputs.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp"/{scripts,backend/src}
cp scripts/check-no-mysql.sh "$tmp/scripts/"
cp backend/Cargo.{lock,toml} "$tmp/backend/"
ln -s "$PWD/backend/vendor" "$tmp/backend/vendor"
touch "$tmp/backend/src/main.rs"
cd "$tmp"
for db in sqlite mysql; do
  sed "s/\"postgres\",/\"postgres\", \"$db\",/" backend/Cargo.toml > changed
  cmp -s changed backend/Cargo.toml && exit 2
  cp backend/Cargo.toml original
  mv changed backend/Cargo.toml
  cp backend/Cargo.lock original.lock
  (cd backend && cargo tree --offline > /dev/null)
  status=0
  bash scripts/check-no-mysql.sh > log 2>&1 || status=$?
  mv original backend/Cargo.toml
  mv original.lock backend/Cargo.lock
  if [[ $status != 1 ]] || ! grep -q "sqlx-$db" log; then
    cat log
    echo "Expected a graph rejection for sqlx-$db"
    exit 1
  fi
  echo "Rejected $db driver"
done
bash scripts/check-no-mysql.sh
