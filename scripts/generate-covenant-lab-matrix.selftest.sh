#!/usr/bin/env bash
# Selftest for generate-covenant-lab-matrix.mjs: watch both refusal paths go red before
# trusting a green run (AGENTS.md rule 6 - a gate never seen red proves nothing).
#
#   red 1 (exit 2): a scan source is missing -> CANNOT VERIFY, never a matrix built from less.
#   red 2 (exit 1): a row's proof points at nothing -> MATRIX RED naming the row.
#   red 5 (exit 1): a row's proof exists on disk but git does not track it -> MATRIX RED, so a
#                   built checkout and a fresh clone always give the same verdict.
#   green:          the real tree generates, and the output parses as a matrix.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GEN="$HERE/scripts/generate-covenant-lab-matrix.mjs"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }

# ── red 1: missing scan source ────────────────────────────────────────────────────────────────
# A bare root has no backend/src/main.rs, so the very first read must refuse with exit 2.
mkdir -p "$TMP/empty-root"
node "$GEN" --root "$TMP/empty-root" --out "$TMP/never-written.md" >/dev/null 2>&1
rc=$?
[ "$rc" -eq 2 ] || fail "missing scan source: expected exit 2, got $rc"
[ ! -f "$TMP/never-written.md" ] || fail "missing scan source: output must not be written"
echo "ok   [missing scan source]: red, exit 2, nothing emitted"

# ── red 2: a proof that points at nothing ────────────────────────────────────────────────────
# Copy the generator and aim one classification proof at a file that does not exist. The
# verifier walks every row, so exactly this row must turn the run red with exit 1.
sed 's#frontend/src/pages/Recover.jsx#frontend/src/pages/DoesNotExist.jsx#' "$GEN" > "$TMP/gen-badproof.mjs"
grep -q "DoesNotExist" "$TMP/gen-badproof.mjs" || fail "mutation did not apply"
out=$(node "$TMP/gen-badproof.mjs" --root "$HERE" --out "$TMP/never-written2.md" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "broken proof: expected exit 1, got $rc"
echo "$out" | grep -q "DoesNotExist.jsx" || fail "broken proof: refusal must name the missing proof"
[ ! -f "$TMP/never-written2.md" ] || fail "broken proof: output must not be written"
echo "ok   [unverifiable proof]: red, exit 1, names the missing file"

# ── green: the real tree ─────────────────────────────────────────────────────────────────────
out=$(node "$GEN" --root "$HERE" --out "$TMP/matrix.md" 2>&1)
rc=$?
[ "$rc" -eq 0 ] || fail "real tree: expected exit 0, got $rc ($out)"
grep -q "^| Group | Item |" "$TMP/matrix.md" || fail "green output is not a matrix"
rows=$(grep -c "^| [A-Z]" "$TMP/matrix.md")
[ "$rows" -ge 30 ] || fail "suspiciously small matrix ($rows rows)"
echo "ok   [real tree]: green, $rows rows, header intact"

# The count above uses "^| [A-Z]", which misses the lowercase "e2e journey" group. It is a
# floor, not the row total, and it is left alone deliberately: it only has to catch a matrix
# that has collapsed.

# ── green must actually CONTAIN the kit ──────────────────────────────────────────────────────
# The kit scan skips silently when covenant/ is absent, which is right for a checkout that has
# no kit and wrong to leave unproven here. If the real tree has the kit, the matrix must show it.
if [ -d "$HERE/covenant" ]; then
  grep -q "covenant/onchain" "$TMP/matrix.md" || fail "covenant/ exists but no kit row reached the matrix: the kit scan is not running"
  kitrows=$(grep -c "| covenant/" "$TMP/matrix.md")
  [ "$kitrows" -ge 5 ] || fail "only $kitrows kit row(s); the kit scan is matching almost nothing"
  echo "ok   [kit present]: green run carries $kitrows row(s) proved by a file in covenant/"
else
  echo "skip [kit present]: this checkout has no covenant/ directory"
fi

# ── red 3: a kit that exists but grades nothing ──────────────────────────────────────────────
# The failure this guards is the one that created the scan in the first place: 1,855 lines of
# on-chain tests landed and the matrix did not move, because nothing read them. If covenant/ is
# there but the scan extracts no test from it, that is a scan that has stopped matching, and it
# must refuse rather than emit a quietly smaller matrix.
#
# Node resolves the path it is handed. $TMP here is a POSIX path that Node on Windows would
# read as C:\tmp\..., which does not exist, so an unconverted path would make this case pass
# for the WRONG reason: it would be testing an absent directory, which is red 4's job. Convert
# it, and then assert Node can actually see it before trusting the result.
KITDIR="$TMP/kit"
command -v cygpath >/dev/null 2>&1 && KITDIR="$(cygpath -m "$TMP/kit")"
mkdir -p "$TMP/kit"
printf 'fn helper_only() {}\n' > "$TMP/kit/onchain_nothing.rs"
node -e "process.exit(require('fs').existsSync(process.argv[1])?0:9)" "$KITDIR" \
  || fail "kit-dir path is not visible to Node, so this case would prove nothing"
sed "s#path.join(ROOT, 'covenant')#'$KITDIR'#" "$GEN" > "$TMP/gen-emptykit.mjs"
grep -q "$KITDIR" "$TMP/gen-emptykit.mjs" || fail "kit-dir mutation did not apply"
out=$(node "$TMP/gen-emptykit.mjs" --root "$HERE" --out "$TMP/never-written3.md" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "empty kit: expected exit 2 (grades nothing), got $rc ($out)"
echo "$out" | grep -q "grades nothing" || fail "empty kit: refusal must say the scan graded nothing, not that the kit is missing"
[ ! -f "$TMP/never-written3.md" ] || fail "empty kit: output must not be written"
echo "ok   [kit grades nothing]: red, exit 2, no matrix emitted"

# ── red 4: the kit directory is not there at all ─────────────────────────────────────────────
# Distinct from red 3: there the directory exists and yields nothing, here it is absent. Both
# must refuse, because both produce a matrix silently missing every box-kit row. This is the
# case that caught the first version of the scan, which skipped an absent kit and emitted 49
# rows instead of 68, exit 0.
GONE="$TMP/kit-gone"
command -v cygpath >/dev/null 2>&1 && GONE="$(cygpath -m "$TMP/kit-gone")"
sed "s#path.join(ROOT, 'covenant')#'$GONE'#" "$GEN" > "$TMP/gen-nokit.mjs"
out=$(node "$TMP/gen-nokit.mjs" --root "$HERE" --out "$TMP/never-written4.md" 2>&1)
rc=$?
[ "$rc" -eq 2 ] || fail "absent kit: expected exit 2, got $rc ($out)"
echo "$out" | grep -q "scan source missing" || fail "absent kit: refusal must name it as a missing scan source"
[ ! -f "$TMP/never-written4.md" ] || fail "absent kit: output must not be written"
echo "ok   [kit absent]: red, exit 2, names the missing scan source"

# ── red 5: a proof that exists on disk but git does not track ────────────────────────────────
# The failure this guards happened on 2026-08-17: the cold-recovery row pinned its proof to the
# BUILT single-file tool, which .gitignore forbids committing. On a built checkout the file
# exists and the old exists-on-disk check passed; on every fresh clone the same run went red.
# A proof must be tracked, so both kinds of checkout give the same verdict.
UNTRACKED_REL="docs/covenant-lab/.selftest-untracked-proof.tmp"
printf 'exists on disk, unknown to git\n' > "$HERE/$UNTRACKED_REL"
trap 'rm -rf "$TMP"; rm -f "$HERE/docs/covenant-lab/.selftest-untracked-proof.tmp"' EXIT
sed "s#frontend/src/pages/Recover.jsx#$UNTRACKED_REL#" "$GEN" > "$TMP/gen-untracked.mjs"
grep -q "selftest-untracked-proof" "$TMP/gen-untracked.mjs" || fail "untracked-proof mutation did not apply"
out=$(node "$TMP/gen-untracked.mjs" --root "$HERE" --out "$TMP/never-written5.md" 2>&1)
rc=$?
[ "$rc" -eq 1 ] || fail "untracked proof: expected exit 1, got $rc ($out)"
echo "$out" | grep -q "not tracked by git" || fail "untracked proof: refusal must say the proof is untracked, not that it is missing"
[ ! -f "$TMP/never-written5.md" ] || fail "untracked proof: output must not be written"
rm -f "$HERE/$UNTRACKED_REL"
echo "ok   [untracked proof]: red, exit 1, a file on disk that git does not know is refused"

echo "SELFTEST PASS: five refusal paths seen red, green run emits a real matrix carrying the kit."
