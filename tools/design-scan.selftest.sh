#!/usr/bin/env bash
# Proves tools/design-scan.mjs can go red (AGENTS.md rule 6): plants one violation
# per hard rule and demands exit 1 exactly, proves the allow-marker contract in every
# direction (reason required, rule scoping, CRLF files, pinned budget), asserts the
# warn counters count, and proves an empty or missing tree is "could not observe"
# (exit 2), never a pass. Run from anywhere; creates and removes its own temp trees.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
scan="$here/design-scan.mjs"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fail() { echo "design-scan.selftest: FAIL - $1" >&2; exit 1; }

# run <dir> -> sets $code and $out, never aborts the selftest itself.
run_scan() {
  set +e
  out=$(node "$scan" "$1" 2>&1)
  code=$?
  set -e
}

# 1) planted violations must go red with exit exactly 1 (one per hard rule,
#    both R1 shapes, both R2 shapes, and the R4 pairing).
mkdir -p "$tmp/red"
cat > "$tmp/red/planted.jsx" <<'EOF'
export const a = <p className="light:text-slate-400">x</p>;
export const a2 = <p className="light:text-slate-300">x</p>;
export const a3 = <input className="light:placeholder:text-slate-400" />;
export const b = <p className="animate-bounce">x</p>;
export const c = <p className="bg-clip-text">x</p>;
export const d = <p className="light:bg-slate-100 light:text-slate-500">x</p>;
export const d2 = <p className="bg-white/10 light:text-slate-500">x</p>;
export const a4 = <p className="light:data-[state=open]:text-slate-400">x</p>;
EOF
cat > "$tmp/red/planted.css" <<'EOF'
.x { animation: y 0.3s cubic-bezier(0.34, 1.56, 0.64, 1) both; }
EOF
run_scan "$tmp/red"
[ "$code" -eq 1 ] || fail "planted violations exited $code, expected 1; output: $out"
echo "$out" | grep -q "planted.jsx:1 " || fail "R1 plain variant not detected"
echo "$out" | grep -q "planted.jsx:2 " || fail "R1 slate-300 not detected"
echo "$out" | grep -q "planted.jsx:3 " || fail "R1 stacked placeholder variant not detected"
echo "$out" | grep -q "planted.jsx:8 " || fail "R1 bracketed variant (data-[...]:) not detected"
echo "$out" | grep -q "R2 bounce motion" || fail "R2 bounce not detected"
echo "$out" | grep -q "R2 elastic overshoot" || fail "R2 overshoot not detected"
echo "$out" | grep -q "R3 gradient text" || fail "R3 not detected"
echo "$out" | grep -q "planted.jsx:6 .*R4" || fail "R4 tinted pairing not detected"
echo "$out" | grep -q "planted.jsx:7 .*R4" || fail "R4 unbracketed bg-white/10 pairing not detected"

# 2) the warn counters must actually count.
echo "$out" | grep -q "warn W1 text-gray-500: 0 " || fail "W1 counter wrong on a gray-free tree"
mkdir -p "$tmp/warn"
cat > "$tmp/warn/w.jsx" <<'EOF'
export const a = <p className="text-gray-500">x</p>;
export const b = <p className="text-gray-500 transition-[width]">x</p>;
EOF
run_scan "$tmp/warn"
[ "$code" -eq 0 ] || fail "warn-only tree exited $code, expected 0; output: $out"
echo "$out" | grep -q "warn W1 text-gray-500: 2 " || fail "W1 did not count 2"
echo "$out" | grep -q "warn W2 transition-\[width\]: 1 " || fail "W2 did not count 1"

# 3) a scoped allow marker with a reason must suppress, loudly.
mkdir -p "$tmp/allowed"
cat > "$tmp/allowed/ok.jsx" <<'EOF'
{/* design-scan-allow[R3]: selftest planted suppression */}
export const a = <p className="bg-clip-text">x</p>;
EOF
run_scan "$tmp/allowed"
[ "$code" -eq 0 ] || fail "scoped marker did not suppress; output: $out"
echo "$out" | grep -q "allowed" || fail "suppression was silent"

# 4) the marker must survive CRLF line endings (regression pin: a $-anchored
#    regex once went blind on \r and silently disabled every suppression).
mkdir -p "$tmp/crlf"
printf '{/* design-scan-allow[R3]: crlf planted suppression */}\r\nexport const a = <p className="bg-clip-text">x</p>;\r\n' > "$tmp/crlf/ok.jsx"
run_scan "$tmp/crlf"
[ "$code" -eq 0 ] || fail "CRLF marker did not suppress; output: $out"
echo "$out" | grep -q "allowed" || fail "CRLF suppression was silent"

# 5) a bare marker (no reason) is itself a hard finding, suppresses nothing,
#    and is reported exactly ONCE (not re-reported by the line below it).
mkdir -p "$tmp/bare"
cat > "$tmp/bare/bad.jsx" <<'EOF'
{/* design-scan-allow: */}
export const a = <p className="bg-clip-text">x</p>;
EOF
run_scan "$tmp/bare"
[ "$code" -eq 1 ] || fail "bare marker exited $code, expected 1; output: $out"
[ "$(echo "$out" | grep -c 'reason is required')" -eq 1 ] || fail "bare marker reported more or less than once"
echo "$out" | grep -q "R3 gradient text" || fail "bare marker still suppressed the finding"

# 6) a marker scoped to one rule must NOT suppress a different rule on the line.
mkdir -p "$tmp/scope"
cat > "$tmp/scope/leak.jsx" <<'EOF'
{/* design-scan-allow[R3]: scoped to gradient only */}
export const a = <p className="bg-clip-text animate-bounce">x</p>;
EOF
run_scan "$tmp/scope"
[ "$code" -eq 1 ] || fail "scope leak exited $code, expected 1; output: $out"
echo "$out" | grep -q "allowed.*R3 gradient" || fail "R3 was not suppressed under its scope"
echo "$out" | grep -q "FAIL.*R2 bounce" || fail "R2 leaked through an R3-scoped marker"

# 7) the suppression budget is pinned: more suppressions than the pin fails,
#    and coexisting hard findings still print before the budget verdict.
mkdir -p "$tmp/budget"
cat > "$tmp/budget/many.jsx" <<'EOF'
{/* design-scan-allow[R3]: one */}
export const a = <p className="bg-clip-text">x</p>;
{/* design-scan-allow[R3]: two */}
export const b = <p className="bg-clip-text">x</p>;
{/* design-scan-allow[R3]: three */}
export const c = <p className="bg-clip-text">x</p>;
export const d = <p className="animate-bounce">x</p>;
EOF
run_scan "$tmp/budget"
[ "$code" -eq 1 ] || fail "over-budget suppressions exited $code, expected 1; output: $out"
echo "$out" | grep -q "exceed the pinned budget" || fail "budget breach not called out"
echo "$out" | grep -q "FAIL.*R2 bounce" || fail "hard finding was swallowed by the budget verdict"

# 8) an empty tree and a missing root are exit 2 (could not observe), never a pass.
mkdir -p "$tmp/empty"
run_scan "$tmp/empty"
[ "$code" -eq 2 ] || fail "empty tree exited $code, expected 2"
run_scan "$tmp/does-not-exist"
[ "$code" -eq 2 ] || fail "missing root exited $code, expected 2"

echo "design-scan.selftest: PASS (red per rule incl. stacked R1 + R4 pairing, warn counters count, marker contract enforced incl. CRLF, budget pinned, exit 2 on empty/missing)"
