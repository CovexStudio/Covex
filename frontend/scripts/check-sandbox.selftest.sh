#!/usr/bin/env bash
# Selftest for frontend/scripts/check-sandbox.mjs. Runs FIRST, immediately before the gate it
# proves, matching the convention used elsewhere in this repository.
#
# WHY THIS EXISTS. The gate had no selftest, and its iframe matcher was blind to an entire shape.
# It captured tags with /<iframe\b[\s\S]*?\/?>/g, which stops at the FIRST '>' in the source, so
# any '>' inside an attribute value truncated the tag and hid every attribute after it. Measured
# 2026-09-11 on the shipped tree: src/components/DagBackground.jsx's iframe was captured as 87
# characters, ending inside `onLoad={() =>`, so checks 1 and 3 never saw its sandbox= or
# allow-same-origin. An iframe rendering creator srcDoc with allow-same-origin, or creator HTML
# with no sandbox at all, passed unseen whenever an arrow function or a template literal appeared
# earlier in its attribute list. That is the exact escape this gate exists to prevent.
#
# Each case below plants one shape and demands the colour. The truncation cases are the point:
# they are green under the old matcher and red under the new one.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GATE="$HERE/check-sandbox.mjs"
[ -f "$GATE" ] || { echo "CANNOT VERIFY: gate not found at $GATE"; exit 2; }
command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available"; exit 2; }

pass=0
fail=0
note() {
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1)); printf 'ok   [%s]: exit %s as demanded\n' "$1" "$3"
  else
    fail=$((fail + 1)); printf 'SELFTEST FAIL: [%s]: expected exit %s, got %s\n' "$1" "$2" "$3"
    sed 's/^/        /' "$TMP/out" 2>/dev/null | head -4
  fi
}

TMP=$(mktemp -d) || { echo "CANNOT VERIFY: no temp dir"; exit 2; }
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

run_gate() { node "$GATE" "$1" > "$TMP/out" 2>&1; echo $?; }

fresh() { rm -rf "$TMP/src"; mkdir -p "$TMP/src"; }

# --- control: a clean tree must be green, or every red below proves nothing -------------------
fresh
cat > "$TMP/src/Clean.jsx" <<'EOF'
export default function Clean() {
  return <iframe title="viz" src="/relay/dag" sandbox="allow-scripts" />;
}
EOF
rc=$(run_gate "$TMP/src"); note "clean tree" 0 "$rc"

# --- a legitimate src= viz iframe with allow-same-origin is NOT creator content ---------------
# This is the shipped DagBackground shape. It must stay green, or the fix is a false positive
# factory and someone will weaken the gate to land a change.
fresh
cat > "$TMP/src/Viz.jsx" <<'EOF'
export default function Viz({ l, shown }) {
  return (
    <iframe
      key={l.id}
      src={SRC[l.theme]}
      onLoad={() => handleLoad(l.id)}
      style={{ opacity: shown ? 1 : 0, transform: `scale(${DAG_SCALE})` }}
      sandbox="allow-scripts allow-same-origin"
      title="viz"
    />
  );
}
EOF
rc=$(run_gate "$TMP/src"); note "src= viz iframe keeps allow-same-origin" 0 "$rc"

# --- THE REGRESSION: creator srcDoc + allow-same-origin, hidden behind an earlier '>' ---------
# Under the old first-'>' matcher the captured tag ended inside onLoad and neither srcDoc nor
# allow-same-origin was ever seen, so this returned 0.
fresh
cat > "$TMP/src/Escape.jsx" <<'EOF'
export default function Escape({ covenant }) {
  return (
    <iframe
      onLoad={() => ready(true)}
      srcDoc={covenant.custom_ui_html}
      sandbox="allow-scripts allow-same-origin"
      title="creator"
    />
  );
}
EOF
rc=$(run_gate "$TMP/src"); note "creator srcDoc + allow-same-origin behind an arrow fn" 1 "$rc"
grep -q 'same-origin' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but not for the same-origin reason"; }

# --- same shape, hidden behind a template literal containing markup ---------------------------
fresh
cat > "$TMP/src/Escape2.jsx" <<'EOF'
export default function Escape2({ covenant }) {
  const label = `<b>title</b>`;
  return (
    <iframe
      title={`frame ${label}`}
      srcDoc={covenant.custom_ui_code}
      sandbox="allow-scripts allow-same-origin"
    />
  );
}
EOF
rc=$(run_gate "$TMP/src"); note "creator srcDoc + allow-same-origin behind a template literal" 1 "$rc"

# --- creator srcDoc with NO sandbox at all, behind an earlier '>' -----------------------------
fresh
cat > "$TMP/src/NoSandbox.jsx" <<'EOF'
export default function NoSandbox({ covenant }) {
  return (
    <iframe
      onLoad={() => done()}
      srcDoc={covenant.custom_ui_html}
      title="creator"
    />
  );
}
EOF
rc=$(run_gate "$TMP/src"); note "creator srcDoc with no sandbox, behind an arrow fn" 1 "$rc"
grep -q 'missing sandbox' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: red, but not for the missing-sandbox reason"; }

# --- srcDoc whose expression nests braces: the old check 3 regex stopped at the first '}' -----
fresh
cat > "$TMP/src/Nested.jsx" <<'EOF'
export default function Nested({ covenant }) {
  return (
    <iframe srcDoc={`${wrap({ body: covenant.custom_ui_html })}`} title="creator" />
  );
}
EOF
rc=$(run_gate "$TMP/src"); note "creator srcDoc through a nested-brace expression, no sandbox" 1 "$rc"

# --- dangerouslySetInnerHTML of creator HTML bypasses the iframe entirely ----------------------
fresh
cat > "$TMP/src/Dsih.jsx" <<'EOF'
export default function Dsih({ covenant }) {
  return <div dangerouslySetInnerHTML={{ __html: covenant.custom_ui_html }} />;
}
EOF
rc=$(run_gate "$TMP/src"); note "creator HTML via dangerouslySetInnerHTML" 1 "$rc"

# --- an empty scan root must be CANNOT VERIFY, never a pass -----------------------------------
fresh
rc=$(run_gate "$TMP/src"); note "zero files under the scan root" 2 "$rc"
grep -q 'CANNOT VERIFY' "$TMP/out" || { fail=$((fail + 1)); echo "SELFTEST FAIL: exited 2 without saying CANNOT VERIFY"; }

echo ""
echo "passed=$pass failed=$fail"
if [ "$fail" -ne 0 ]; then
  echo "check-sandbox selftest FAIL"
  exit 1
fi
echo "check-sandbox selftest PASS: creator-content escapes go red even when an earlier '>' truncated the tag, and an empty scan root refuses."
exit 0
