#!/usr/bin/env bash
# Hermetic restore-drill regression. It proves the restored Studio rows are re-exported through
# PostgreSQL COPY, the same serializer that created the companion, rather than psql --csv.
set -euo pipefail

HERE=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/covex-restore-drill.sh"
TMP=$(mktemp -d)
trap 'rm -rf -- "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/backups"
export MOCK_PSQL_LOG="$TMP/psql.log"
export MOCK_CANONICAL_CSV="$TMP/canonical.csv"

# Both rows below describe the same values. The canonical form is what PostgreSQL COPY emitted;
# the alternate form quotes every field, modelling a byte-different psql display rendering.
cat > "$MOCK_CANONICAL_CSV" <<'CSV'
covenant_id,owner_address,tier,ui_html,ui_config,slug,is_published,featured,ui_generated_at,created_at,revision,content_digest
c1,kaspa:q,TERMINAL,<main>safe</main>,{},page,t,f,2026-09-20 01:02:03+00,2026-09-20 01:02:04+00,3,abcd
CSV

cat > "$TMP/alternate.csv" <<'CSV'
"covenant_id","owner_address","tier","ui_html","ui_config","slug","is_published","featured","ui_generated_at","created_at","revision","content_digest"
"c1","kaspa:q","TERMINAL","<main>safe</main>","{}","page","t","f","2026-09-20 01:02:03+00","2026-09-20 01:02:04+00","3","abcd"
CSV

sed -e 's/^"//' -e 's/"$//' -e 's/","/,/g' "$TMP/alternate.csv" > "$TMP/alternate.normalized.csv"
cmp -s "$MOCK_CANONICAL_CSV" "$TMP/alternate.normalized.csv" \
  || { echo 'fixture error: alternate CSV is not semantically identical' >&2; exit 1; }
if cmp -s "$MOCK_CANONICAL_CSV" "$TMP/alternate.csv"; then
  echo 'fixture error: alternate CSV is not byte-different' >&2
  exit 1
fi

cat > "$TMP/bin/sudo" <<'SH'
#!/usr/bin/env bash
set -e
if [ "${1:-}" = -u ]; then shift 2; fi
exec "$@"
SH

cat > "$TMP/bin/dropdb" <<'SH'
#!/usr/bin/env bash
exit 0
SH

cat > "$TMP/bin/createdb" <<'SH'
#!/usr/bin/env bash
exit 0
SH

cat > "$TMP/bin/pg_restore" <<'SH'
#!/usr/bin/env bash
exit 0
SH

cat > "$TMP/bin/psql" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$*" >> "$MOCK_PSQL_LOG"
args=" $* "
case "$args" in
  *" information_schema.tables "*) printf '1\n' ;;
  *" count(*) from app.covenants "*) printf '7\n' ;;
  *" count(*) FROM app.generated_uis "*) printf '1\n' ;;
  *" \\copy app.generated_uis "*) cat >/dev/null ;;
  *" COPY (SELECT "*" TO STDOUT WITH (FORMAT CSV, HEADER TRUE) "*) cat "$MOCK_CANONICAL_CSV" ;;
  *" --csv "*)
    # A regression to psql --csv must compare these semantically identical but byte-different
    # bytes and make the drill fail.
    cat "$(dirname "$MOCK_CANONICAL_CSV")/alternate.csv"
    ;;
  *) echo "unexpected psql invocation: $*" >&2; exit 91 ;;
esac
SH

chmod +x "$TMP/bin/sudo" "$TMP/bin/dropdb" "$TMP/bin/createdb" "$TMP/bin/pg_restore" "$TMP/bin/psql"

stamp=$(date -u +%Y%m%dT010203Z)
prefix="$TMP/backups/covex_app_${stamp}"
for db in covex_app covex_wallets covex_history covex_backup; do
  printf 'mock dump\n' > "$TMP/backups/${db}_${stamp}.dump"
done
printf '7 7\n' > "$prefix.rows"
cp "$MOCK_CANONICAL_CSV" "$prefix.uis.csv"
printf '1 1\n' > "$prefix.uis.count"
sha256sum "$prefix.uis.csv" | awk '{print $1}' > "$prefix.uis.sha256"

# The continuity check only needs app dump names for the preceding six UTC dates. Give each
# post-cutoff generation complete companions because the drill grades every retained generation.
for offset in 1 2 3 4 5 6; do
  day=$(date -u -d "-${offset} day" +%Y%m%d)
  old="$TMP/backups/covex_app_${day}T010203Z"
  printf 'mock dump\n' > "$old.dump"
  printf '7 7\n' > "$old.rows"
  cp "$MOCK_CANONICAL_CSV" "$old.uis.csv"
  printf '1 1\n' > "$old.uis.count"
  sha256sum "$old.uis.csv" | awk '{print $1}' > "$old.uis.sha256"
done

PATH="$TMP/bin:$PATH" BACKUP_ROOT="$TMP/backups" bash "$SCRIPT" > "$TMP/output" 2>&1

grep -q '^RESTORE DRILL: PASS$' "$TMP/output"
grep -q '^PASS ' "$TMP/backups/last-restore-drill.txt"
grep -q 'generated_uis companion: 1 row(s) imported with exact HTML, config, revision and digest' "$TMP/output"
grep -q 'COPY (SELECT .*TO STDOUT WITH (FORMAT CSV, HEADER TRUE)' "$MOCK_PSQL_LOG"
if grep -q -- '--csv' "$MOCK_PSQL_LOG"; then
  echo 'restore drill selftest FAIL: restored rows were rendered through psql --csv' >&2
  exit 1
fi

echo 'covex-restore-drill self-test: PASS (canonical COPY bytes, semantic CSV formatting regression, isolated backup root)'
