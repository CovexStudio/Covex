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

# --- 2. the actual build graph ------------------------------------------------------------------
# The declaration could be right while a transitive dependency enables the feature anyway, so ask
# cargo what it would really compile. This is the assertion that cannot be talked around.
if command -v cargo >/dev/null 2>&1; then
  TREE=$(cd backend && cargo tree -e normal 2>/dev/null)
  if [ -z "$TREE" ]; then
    # A cargo failure must not read as "clean". Exit 2 = could not check, distinct from pass/fail.
    echo "MYSQL GUARD: cargo tree produced no output - cannot verify the build graph"
    exit 2
  fi
  N=$(grep -c 'sqlx-mysql' <<<"$TREE")
  if [ "$N" -ne 0 ]; then
    bad "sqlx-mysql appears $N time(s) in the compiled dependency graph"
    bad "  -> the cargo audit ignore of RUSTSEC-2023-0071 is now hiding a REACHABLE vulnerability"
  fi
else
  echo "MYSQL GUARD: cargo not on PATH - cannot verify the build graph"
  exit 2
fi

[ "$fail" -eq 0 ] && echo "MYSQL GUARD: clean - declared postgres-only, and sqlx-mysql is not in the build graph"
exit "$fail"
