#!/usr/bin/env bash
# Prove the separation guard's forward identity ratchet: historical near-miss
# authors and nine baseline commit messages stay green, a new author or a new
# forbidden commit message goes red, and a missing ratchet parent is cannot-verify.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
CHECKER="$HERE/separation-guard.sh"
REPO="$(cd "$HERE/.." && pwd)"
[ -f "$CHECKER" ] || { echo "FAIL: cannot find $CHECKER"; exit 2; }

WORK=$(mktemp -d 2>/dev/null) || { echo "FAIL: mktemp -d does not work here"; exit 2; }
trap 'rm -rf "$WORK"' EXIT
CASES=0
FAILURES=0

expect_red() {
  local name="$1" needle="$2" want_rc="$3"; shift 3
  local out rc
  CASES=$((CASES + 1))
  out=$("$@" 2>&1); rc=$?
  if [ "$rc" = "0" ]; then
    echo "FAIL [$name]: passed a world it must reject"
    printf '%s\n' "$out" | sed 's/^/  | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  if [ "$rc" != "$want_rc" ]; then
    echo "FAIL [$name]: exit $rc, wanted $want_rc"
    printf '%s\n' "$out" | sed 's/^/  | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  if ! printf '%s' "$out" | grep -qF "$needle"; then
    echo "FAIL [$name]: wrong reason, wanted '$needle'"
    printf '%s\n' "$out" | sed 's/^/  | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  echo "ok   [$name]"
}

expect_green() {
  local name="$1"; shift
  local out rc
  CASES=$((CASES + 1))
  out=$("$@" 2>&1); rc=$?
  if [ "$rc" != "0" ]; then
    echo "FAIL [$name]: rejected a good world (exit $rc)"
    printf '%s\n' "$out" | sed 's/^/  | /'
    FAILURES=$((FAILURES + 1)); return
  fi
  echo "ok   [$name]"
}

expect_green "real tree: historical identities and messages are baseline" bash "$CHECKER"

plant="$WORK/plant"
git clone -q "$REPO" "$plant" || { echo "FAIL: cannot clone fixture"; exit 2; }

git -C "$plant" -c user.name='Someone Else' -c user.email='other@example.com' \
  commit --allow-empty -qm "empty follow-up"
expect_red "new foreign author after ratchet" "unexpected commit identity" 1 \
  env SEPARATION_GUARD_ROOT="$plant" bash "$CHECKER"

git -C "$plant" reset -q --hard HEAD~1
FRAG="kor""acle"
git -C "$plant" -c user.name='CovexStudio' -c user.email='307423056+CovexStudio@users.noreply.github.com' \
  commit --allow-empty -qm "mention ${FRAG} in a new subject"
expect_red "new forbidden commit message" "forbidden string in commit messages" 1 \
  env SEPARATION_GUARD_ROOT="$plant" bash "$CHECKER"

missing="$WORK/missing-parent"
git init -q "$missing"
git -C "$missing" config user.name CovexStudio
git -C "$missing" config user.email 307423056+CovexStudio@users.noreply.github.com
printf 'ok\n' > "$missing/README.md"
git -C "$missing" add README.md
git -C "$missing" commit -qm "base"
expect_red "missing ratchet parent is cannot-verify" "CANNOT VERIFY" 2 \
  env SEPARATION_GUARD_ROOT="$missing" bash "$CHECKER"

if [ "$FAILURES" -ne 0 ]; then
  echo "SEPARATION-GUARD SELFTEST: $FAILURES / $CASES failed"
  exit 1
fi
echo "SEPARATION-GUARD SELFTEST: $CASES/$CASES"
exit 0
