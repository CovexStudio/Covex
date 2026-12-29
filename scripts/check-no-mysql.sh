#!/usr/bin/env bash
# Covex is Postgres-only. This proves it, rather than trusting that nobody typed "mysql".
#
# WHY A GUARD AND NOT A LOCKFILE EDIT
# `sqlx` is a facade crate that declares sqlx-mysql, sqlx-sqlite and sqlx-postgres as OPTIONAL
# dependencies. Cargo records every optional dependency in Cargo.lock whether or not its feature is
# enabled, so `sqlx-mysql` sits in the lockfile permanently and cannot be removed while we depend on
# the facade. It is NOT compiled: `cargo tree -e normal` contains it zero times.
#
# That distinction matters because `cargo audit` reads the LOCKFILE, so it reports RUSTSEC-2023-0071
# (Marvin Attack, in the `rsa` crate, which only sqlx-mysql pulls) against a driver that is never
# built. The advisory has no patched release, so the audit job ignores that one id by name - and this
# script is what stops that ignore from quietly becoming a lie. If MySQL is ever really enabled, the
# ignore would start hiding a live vulnerability, and this gate goes red first.
#
# It asserts two independent things, so neither alone can silently drift:
#   1. the DECLARATION stays postgres-only (Cargo.toml)
#   2. the BUILD stays mysql-free   (cargo tree)
set -uo pipefail
cd "$(dirname "$0")/.." || exit 2

MANIFEST=backend/Cargo.toml
fail=0
bad() { echo "MYSQL GUARD: $1"; fail=1; }

[ -f "$MANIFEST" ] || { echo "MYSQL GUARD: cannot find $MANIFEST - refusing to pass"; exit 2; }

# --- 1. the declaration -------------------------------------------------------------------------
# Read only the sqlx dependency block, so a stray "mysql" in an unrelated comment cannot trip this
# and, more importantly, so a real mysql feature cannot hide behind one.
SQLX_BLOCK=$(awk '/^sqlx *= *\{/{f=1} f{print} f&&/\]\s*\}/{exit}' "$MANIFEST")
[ -n "$SQLX_BLOCK" ] || bad "no sqlx dependency block found in $MANIFEST - the guard cannot verify anything"

grep -q 'default-features *= *false' <<<"$SQLX_BLOCK" \
  || bad "sqlx must set default-features = false, or the default driver set (mysql included) comes back"

if grep -qE '"mysql"' <<<"$SQLX_BLOCK"; then
  bad "sqlx has the \"mysql\" feature enabled in $MANIFEST - Covex is Postgres-only"
fi

grep -q '"postgres"' <<<"$SQLX_BLOCK" \
  || bad "sqlx no longer enables \"postgres\" - this guard is checking the wrong thing"

if grep -qE '"sqlite(-unbundled)?"' <<<"$SQLX_BLOCK"; then
  bad "sqlx enables SQLite, Covex is Postgres-only"
fi

# Check host and deployment builds, then the union across targets including
# build dependencies, tests and optional backend features. Do not rely on the
# driver declaration alone or treat a failed cargo invocation as an empty tree.
for target in host x86_64-unknown-linux-gnu all; do
  args=(-e normal)
  if [[ $target == all ]]; then
    args=(--all-features -e normal,build,dev --target all)
  elif [[ $target != host ]]; then
    args+=(--target "$target")
  fi
  if ! tree=$(cd backend && cargo tree --locked --prefix none --format '{p}' "${args[@]}") ||
     ! grep -q '^sqlx-postgres ' <<<"$tree"; then
    echo "DATABASE GUARD: could not verify the Postgres graph for $target"
    exit 2
  fi
  for driver in sqlx-mysql sqlx-sqlite libsqlite3-sys rsa; do
    if grep -q "^$driver " <<<"$tree"; then
      bad "$driver appears in the $target build graph. Review RustSec advisories."
    fi
  done
done
if [[ $fail == 0 ]]; then
  echo "DATABASE GUARD: Postgres-only on host, deployment target and combined feature graph"
fi
exit "$fail"
