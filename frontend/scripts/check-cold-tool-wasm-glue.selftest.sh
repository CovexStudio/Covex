#!/usr/bin/env bash
# Selftest for check-cold-tool-wasm-glue.mjs (AGENTS.md rule 6: a gate is not
# trusted until you have watched it fail).
#
# Every mutation below is a defect that ACTUALLY SHIPPED in the cold-recovery tool
# at the same time, while both existing cold-tool gates reported OK, because they
# only grade the pure satisfier core and never look at the wasm glue.
#
# NOTE ON THE GLUE CASES: the kaspa-wasm ESM is embedded in the artifact as
# BASE64, so a plain text mutation of the HTML cannot reach it. That is exactly
# how the first draft of this gate fooled itself: its glue rules matched nothing,
# so they passed on any artifact whatsoever. The glue cases here therefore decode
# the block, mutate the source, and re-encode it, which also proves the gate is
# genuinely reading inside the blob.
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
FRONTEND="$(cd "$HERE/.." && pwd)"
GATE="$HERE/check-cold-tool-wasm-glue.mjs"
BUILT="$FRONTEND/public/tools/cold-recovery/covex-cold-recovery.html"

fail() { echo "SELFTEST FAIL: $1" >&2; exit 1; }

if [ ! -f "$BUILT" ]; then
  echo "SELFTEST CANNOT VERIFY: no built tool at $BUILT" >&2
  echo "  run: node tools/cold-recovery/build-cold-tool.mjs" >&2
  exit 2
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SANDBOX="$TMP/frontend/public/tools/cold-recovery"
mkdir -p "$SANDBOX" "$TMP/frontend/scripts"
cp "$GATE" "$TMP/frontend/scripts/gate.mjs"
GATE_IN_SANDBOX="$TMP/frontend/scripts/gate.mjs"
TARGET="$SANDBOX/covex-cold-recovery.html"

# 1. The unmutated artifact must PASS, or every red below proves nothing.
cp "$BUILT" "$TARGET"
if ! node "$GATE_IN_SANDBOX" >/dev/null 2>&1; then
  node "$GATE_IN_SANDBOX" >&2 || true
  fail "the real built tool does not pass the gate; fix the tool before trusting this selftest"
fi
echo "  ok: clean built tool passes"

expect_red() {
  local label="$1"
  if node "$GATE_IN_SANDBOX" >/dev/null 2>&1; then
    fail "gate stayed GREEN after reintroducing: $label"
  fi
  echo "  ok: gate goes red for $label"
}

# --- glue cases: decode the base64, mutate, re-encode ---
mutate_glue() {
  local find="$1" repl="$2"
  cp "$BUILT" "$TARGET"
  FIND="$find" REPL="$repl" node -e '
    const fs = require("fs");
    const f = process.argv[1];
    let html = fs.readFileSync(f, "utf8");
    const re = /(__KASPA_GLUE_SRC__\s*=\s*atob\(\s*")([A-Za-z0-9+/=]+)("\s*\))/;
    const m = re.exec(html);
    if (!m) { console.error("selftest: glue block not found"); process.exit(3); }
    const glue = Buffer.from(m[2], "base64").toString("utf8");
    if (!glue.includes(process.env.FIND)) {
      console.error("selftest: pattern not present in glue: " + process.env.FIND);
      process.exit(3);
    }
    const mutated = glue.split(process.env.FIND).join(process.env.REPL);
    html = html.replace(re, (x, a, _b, c) => a + Buffer.from(mutated, "utf8").toString("base64") + c);
    fs.writeFileSync(f, html);
  ' "$TARGET" || fail "could not mutate glue"
}

mutate_glue 'const instance = await WebAssembly.instantiate(module, imports);' \
            'const loadWebAssembly = require("./kaspa_bg.wasm.js");'
expect_red "the require() wasm loader"

mutate_glue 'await __wbg_load(module_or_path, imports)' 'await __wbg_load(undefined, imports)'
expect_red "__wbg_load receiving undefined"

# --- page cases: plain text mutations of the tool's own code ---
mutate_page() {
  cp "$BUILT" "$TARGET"
  if ! grep -q -- "$1" "$TARGET"; then fail "selftest pattern absent from page: $1"; fi
  sed -i "s|$1|$2|g" "$TARGET" || fail "sed failed for: $1"
}

mutate_page 'payToAddressScript(p.destAddr)' 'addressToScriptPublicKey(p.destAddr)'
expect_red "the missing addressToScriptPublicKey export"

mutate_page 'sig.length === 66' 'sig.length === 999'
expect_red "dropping the 66-byte signature unwrap"

mutate_page 'id="fundTx"' 'id="removedFundTx"'
expect_red "dropping the hand-entered UTXO fields"

mutate_page "typeof raw.covenant === 'object'" "typeof raw.nothing === 'object'"
expect_red "a parser that cannot read the product's kit"

# 2. "Cannot verify" must not look like a pass (rule 7).
rm -f "$TARGET"
node "$GATE_IN_SANDBOX" >/dev/null 2>&1
if [ $? -ne 2 ]; then
  fail "a missing artifact must exit 2 (cannot verify), not pass or plain-fail"
fi
echo "  ok: missing artifact exits 2"

# 3. A stripped glue block must be "cannot verify", never a pass: this is the
#    exact hole the first draft of the gate had.
cp "$BUILT" "$TARGET"
node -e '
  const fs = require("fs");
  const f = process.argv[1];
  const html = fs.readFileSync(f, "utf8").replace(/__KASPA_GLUE_SRC__\s*=\s*atob\(\s*"[A-Za-z0-9+/=]+"\s*\)/, "__KASPA_GLUE_SRC__ = \"\"");
  fs.writeFileSync(f, html);
' "$TARGET"
node "$GATE_IN_SANDBOX" >/dev/null 2>&1
if [ $? -ne 2 ]; then
  fail "an artifact whose glue cannot be decoded must exit 2, not pass"
fi
echo "  ok: undecodable glue exits 2"

echo "SELFTEST OK: the cold-tool wasm-glue gate goes red for all 6 shipped defects."
