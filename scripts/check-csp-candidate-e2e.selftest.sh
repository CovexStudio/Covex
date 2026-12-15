#!/usr/bin/env bash
# Selftest for check-csp-candidate-e2e.sh: the browser must be able to say no.
#
#   red (exit 1): 'self' is removed from script-src, so the app's OWN scripts are refused; every
#                 measured page loads them, so violations must appear on every one of them.
#   green:        the real candidate, zero enforceable violations.
#
# Both legs drive the browser (about 45 s each). Structural mutations are the traces gate's job.
#
# WHY THE RED LEG IS ABOUT FIRST-PARTY SCRIPTS AND NOT A THIRD PARTY (2026-09-07).
# This leg used to remove a third-party origin the browser really loaded, and it broke twice in
# two days for the same reason both times: the origin stopped being loaded. It removed
# THIRD_PARTY.dagFrame while every app page framed the visualizer, and when the backdrop became
# click-to-load on 2026-09-06 a mutated candidate had nothing left to block, so the gate went
# GREEN on a policy that had lost an origin and this selftest passed on an exit code alone. The
# anchor moved to the font provider, and on 2026-09-07 the fonts moved onto this origin and it
# broke again. That is failure shape (b) in AGENTS.md rule 6, twice.
#
# A page load now reaches no third party at all, and that is the goal state rather than a passing
# phase, so there is no third-party anchor left to move to. The leg is anchored on the app's own
# scripts instead: every measured page loads them, no privacy work can ever take that away, and
# the thing under test is unchanged - a real browser, handed a candidate missing a source it
# needs, has to refuse something and the harness has to report it. If this leg ever goes green,
# the harness has stopped seeing violations, which is the only failure it exists to catch.
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
GATE="$HERE/scripts/check-csp-candidate-e2e.sh"
MODULE="$HERE/deploy/security-headers.mjs"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "SELFTEST FAIL: $1"; exit 1; }

# Every variant's script-src is built from the same literal, so one substitution covers them all.
sed "s|script-src 'self' 'wasm-unsafe-eval'|script-src 'wasm-unsafe-eval'|g" "$MODULE" > "$TMP/no-self-script.mjs"
cmp -s "$TMP/no-self-script.mjs" "$MODULE" && fail "the planted edit changed nothing"
out=$(bash "$GATE" --module "$TMP/no-self-script.mjs" 2>&1); rc=$?
[ "$rc" -eq 1 ] || fail "self removed from script-src: expected exit 1, got $rc ($(echo "$out" | tail -5))"
n=$(echo "$out" | grep -c "would block self")
[ "$n" -ge 30 ] || fail "self removed from script-src: expected violations on every measured page, saw $n"
echo "ok   ['self' removed from the candidate's script-src]: red, exit 1, $n pages reported their own scripts"

out=$(bash "$GATE" 2>&1); rc=$?
[ "$rc" -eq 0 ] || fail "real candidate: expected exit 0, got $rc ($(echo "$out" | tail -8))"
echo "$out" | grep -q "^OK: the candidate reports zero enforceable violations" || fail "real candidate: the pass line is missing"
echo "ok   [real candidate]: green"

echo "SELFTEST PASS: the browser reported the refused source on every page, and zero enforceable violations under the real candidate."
