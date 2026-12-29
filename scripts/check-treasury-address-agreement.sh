#!/usr/bin/env bash
# MONEY GATE: the address the site shows a paying customer and the address the payment verifier
# monitors must be the same address, and it must be impossible for them to drift quietly.
#
# WHY THIS EXISTS
# On 2026-08-05 they were different. The storefront displayed one mainnet address (hardcoded as a
# JS string literal in three separate display surfaces), and the backend payment verifier monitored
# another, set through COVENANT_TREASURY_ADDRESS in the service environment. Customers paid the
# address the site showed them; the verifier watched an address that had never received anything;
# no tier was ever credited. Nothing anywhere was red: the site was up, the service was healthy,
# the log printed the address it monitored, and there was nothing to compare it against.
#
# WHAT THE TREE NOW LOOKS LIKE, AND WHAT THIS CHECKS
# The configured treasury must not be pasted into source. Two committed one-line text files hold
# the address, and each side EMBEDS its file at build time:
#   frontend/src/config/mainnet-treasury.address  -> frontend/src/config/treasury.js (Vite ?raw)
# backend/src/mainnet_treasury.address -> dev_wallets::TREASURY_ADDRESS_MAINNET
#                                                    (include_str!, compile time)
# Two files rather than one because the two build contexts are physically disjoint: the frontend is
# deployed by uploading frontend/ alone, and the backend image copies backend/ alone, so a single
# shared file would be reachable by at most one of them. That leaves exactly ONE seam where drift
# can hide - the two files - and closing that seam is this gate's job.
#
# It also refuses to pass when it cannot see what it is grading. A check that greps for a string it
# cannot find and concludes "fine" is the failure mode that produced the bug in the first place, so
# every structural precondition below is asserted before any comparison is made:
#   * both address files exist, hold exactly one canonical mainnet address and pass the wallet codec;
#   * the frontend module really embeds its file, and at least one display surface imports it;
#   * no shipped frontend source and no backend source carries the address as a literal;
#   * the Rust constant is really include_str! of its file, not a pasted string;
#   * the boot assertion exists in main.rs and is wired at the mainnet call site, and its
#     failure path really exits.
# Any of those missing is reported as CANNOT VERIFY and fails, exactly like a disagreement.
#
# USAGE
#   bash scripts/check-treasury-address-agreement.sh            # this repository
#   bash scripts/check-treasury-address-agreement.sh <tree>     # any tree (used by the selftest)
#
# Exit 0 only when the two addresses agree AND every structural precondition held.
set -uo pipefail

ROOT="${1:-}"
if [ -z "$ROOT" ]; then
  ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || {
    echo "CANNOT VERIFY: no tree given and this is not a git repository, so there is nothing to check."
    exit 1
  }
fi
[ -d "$ROOT" ] || { echo "CANNOT VERIFY: '$ROOT' is not a directory."; exit 1; }

ROOT="$(cd "$ROOT" && pwd)" || exit 1
FE_ADDR="$ROOT/frontend/src/config/mainnet-treasury.address"
BE_ADDR="$ROOT/backend/src/mainnet_treasury.address"
FE_CFG="$ROOT/frontend/src/config/treasury.js"
BE_CONST="$ROOT/backend/src/dev_wallets.rs"
BE_MAIN="$ROOT/backend/src/main.rs"

RUNBOOK="deploy/TREASURY-ADDRESS-MISMATCH.md"
# Load the trusted checkout's codec, including when a selftest grades an isolated tree.
# Missing node, codec or dependencies are hard verification failures.
CHECKOUT=$(cd "$(dirname "$0")/.." && pwd) || exit 1
with_codec() (
  cd "$CHECKOUT/frontend" || exit 1
  node --input-type=module - "$@" <<'JS'
import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from '@babel/parser';
import { secp256k1 } from '@noble/curves/secp256k1';
import { decodeKaspaAddress, encodeKaspaAddress, ADDRESS_VERSION } from './src/lib/multiparty/kaspaAddress.js';

const [mode, path, treasury] = process.argv.slice(2);
function canonical(value) {
  const { prefix, version, payload } = decodeKaspaAddress(value);
  // Roundtrip enforces canonical case, exact length and padding, and validates Schnorr keys.
  if (prefix !== 'kaspa' || encodeKaspaAddress(payload, { prefix, version }) !== value) {
    throw new Error('expected a canonical mainnet address');
  }
  if (version === ADDRESS_VERSION.PUBKEY_ECDSA) secp256k1.ProjectivePoint.fromHex(payload);
}
if (mode === 'read') {
  // Both deployments trim their embedded file. Accept LF or CRLF at its end, never internally.
  const value = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
  try { canonical(value); }
  catch { process.exit(1); }
  process.stdout.write(value);
  process.exit(0);
}
if (mode !== 'scan' || !treasury) process.exit(1);

// The fee key is also imported by the configuration module. A surviving import of
// the right file is insufficient if the public payment export uses the other binding.
const config = parse(readFileSync(join(path, 'config/treasury.js'), 'utf8'), { sourceType: 'module' });
const statements = config.program.body;
const sources = statements.filter(s => s.type === 'ImportDeclaration' && s.source.value === './mainnet-treasury.address?raw')
  .flatMap(s => s.specifiers.filter(x => x.type === 'ImportDefaultSpecifier').map(x => x.local.name));
const exports = statements.filter(s => s.type === 'ExportNamedDeclaration' && s.declaration?.kind === 'const')
  .flatMap(s => s.declaration.declarations.filter(x => x.id.name === 'MAINNET_TREASURY_ADDRESS'));
const call = exports[0]?.init;
if (sources.length !== 1 || exports.length !== 1 || call?.type !== 'CallExpression' ||
    call.arguments.length || call.callee.type !== 'MemberExpression' || call.callee.computed ||
    call.callee.property.name !== 'trim' || call.callee.object.name !== sources[0]) {
  console.error('CANNOT VERIFY: MAINNET_TREASURY_ADDRESS must trim the exact storefront file import.');
  process.exit(1);
}

// Customer tier payments must use the single treasury source. Other product features display
// public covenant scripts and creator addresses. Pin their exact declarations, surrounding
// lines and order per path. Adding, copying or changing even one literal requires review.
// Pins never permit the configured treasury, a treasury consumer, or an invalid address.
const reviewed = new Map([
  ['lib/chessOpeningHop.js', 'a27ac719abb8b58c57dc2aae003d6dddb36222cd7c05198187eba5aa94a0bfe6'], // opening transaction lock
  ['lib/dotkVenue.js', 'd4766d399f3177eaa150993e113b20f7e9cf0aea7e5d999db6dd7f9611625859'], // Studio.k creator, separate venue payout
  ['lib/heldLocks.js', '971d08327296e4889c080ffa1306c200386b40bda52675ccc39739bd923853ed'], // held draw locks
  ['lib/houseCovenants.js', 'a1c7e6d44b3a5cb17b094b21a850a04283bfb19dd67589f22e086d7934483920'], // house creator filters
  ['lib/nightReveal.js', 'd25b6ed305a6ffa8ca58e42b62fadf03a5e665ee382ba6d2b4b0dda1b0d4895a'], // binary event lock
  ['lib/outcomePages.js', 'defadbf4283d22960535995250238f002535025d5279969dc822e4c7fcc1fdc3'], // earlier outcome locks
  ['lib/pool/eventPreview.js', '895ec400149e59831c4918d9ea22a224271248371dfb9daf98b89343400245ec'], // isolated event preview
  ['lib/standingEvents.js', 'c7be7680c72eb46285c57081f8256ca76a135d4e8e5563314f03f6066276eec9'], // draw creator and lock
  ['pages/Explorer.jsx', 'b808d3124deb7bc2ca4a4f30e71e27ad105e5cb65af84550f5f1e55c80921dd3'], // archival event and chess locks
  ['pages/Raffle.jsx', 'fce01737e0376f915c5da1a0dd81798a692fc6a847b3704462dadae519e7bb29'], // previous script warning
]);
let files = 0;
for (const name of readdirSync(path, { recursive: true })) {
  const rel = name.split(sep).join('/');
  if (!/\.[jt]sx?$/.test(rel) || /(?:^|\/)__tests__\/|\.(?:self)?test\./.test(rel)) continue;
  const src = readFileSync(join(path, name), 'utf8').replace(/\r\n/g, '\n');
  files++;
  const lines = src.split('\n');
  const hits = [];
  for (const [i, line] of lines.entries()) {
    if (/kaspa:[a-z0-9]{50,}/i.test(line)) hits.push(i);
  }
  if (!hits.length) continue;
  const body = hits.map(i => lines.slice(Math.max(0, i - 1), i + 2).join('\n')).join('\n');
  const digest = createHash('sha256').update(body).digest('hex');
  try {
    if (reviewed.get(rel) !== digest || /MAINNET_TREASURY_ADDRESS|config\/treasury\b/.test(src) ||
        src.toLowerCase().includes(treasury)) throw new Error('unapproved address literal');
    for (const i of hits) {
      for (const [value] of lines[i].matchAll(/kaspa:[a-z0-9]{50,}/ig)) canonical(value);
    }
  } catch {
    console.error('FAIL: a mainnet address literal is back in shipped frontend source at ' +
      rel + ' (lines ' + hits.map(i => i + 1).join(', ') + '). Review every payment destination.');
    process.exitCode = 1;
  }
}
if (!files) throw new Error('no frontend sources scanned');
JS
)

fail=0
note() { echo "  $*"; }

# ---- 1. both address files exist and hold exactly one address -----------------------------------
read_addr_file() { # <path> <label>; echoes the single trimmed line, or nothing on failure
  local path="$1" label="$2" value
  if [ ! -f "$path" ]; then
    echo "CANNOT VERIFY: $label is missing ($path)." >&2
    echo "               Without it there is no record of which address that side uses, so this" >&2
    echo "               gate cannot say the two agree. Refusing to pass." >&2
    return 1
  fi
  if ! value=$(with_codec read "$path") || [ -z "$value" ]; then
    echo "CANNOT VERIFY: $label must hold exactly one canonical mainnet kaspa: address. Check the file, checksum and frontend codec installation." >&2
    return 1
  fi
  printf '%s' "$value"
}

DISPLAYED=$(read_addr_file "$FE_ADDR" "the address the site displays") || fail=1
WATCHED=$(read_addr_file "$BE_ADDR" "the address the payment verifier monitors") || fail=1

if [ "$fail" != "0" ]; then
  echo "TREASURY ADDRESS GATE: CANNOT VERIFY"
  exit 1
fi

# ---- 2. the two addresses must be the same -------------------------------------------------------
if [ "$DISPLAYED" != "$WATCHED" ]; then
  echo "FAIL: TREASURY ADDRESS DISAGREEMENT. The storefront and the money path point at different"
  echo "      addresses, which is the bug this gate exists to make impossible to have silently."
  echo
  echo "  the site displays to paying customers : $DISPLAYED"
  echo "        ($FE_ADDR)"
  echo "  the payment verifier would monitor    : $WATCHED"
  echo "        ($BE_ADDR)"
  echo
  echo "      Shipped like this, customers pay an address nobody is watching: the verifier credits"
  echo "      a tier only from payments to the address it monitors, so every payment made from the"
  echo "      site lands somewhere the backend never looks and no tier is ever granted."
  echo
  echo "      DO NOT 'fix' this by editing whichever file is easier. Which address is authoritative"
  echo "      is a decision about funds and about which wallet can spend them, and it belongs to"
  echo "      the owner. Read $RUNBOOK first."
  exit 1
fi

# ---- 3. the frontend really derives its displayed address from that file -------------------------
if [ ! -f "$FE_CFG" ]; then
  echo "CANNOT VERIFY: $FE_CFG is missing. That module is what turns the address file into the"
  echo "               value the site renders; without it, the file above may be a dead artifact"
  echo "               and the real displayed address could be anything. Refusing to pass."
  fail=1
else
  if ! grep -q "mainnet-treasury.address?raw" "$FE_CFG"; then
    echo "CANNOT VERIFY: $FE_CFG no longer embeds ./mainnet-treasury.address (?raw import gone)."
    echo "               The displayed address would then come from somewhere this gate does not"
    echo "               grade. Refusing to pass."
    fail=1
  fi
  if ! grep -q "export const MAINNET_TREASURY_ADDRESS" "$FE_CFG"; then
    echo "CANNOT VERIFY: $FE_CFG no longer exports MAINNET_TREASURY_ADDRESS, so the display"
    echo "               surfaces cannot be importing it. Refusing to pass."
    fail=1
  fi
fi

# Every shipped frontend source file, tests excluded (a test literal is a fixture or a pin, not
# something a customer is shown).
FE_SRC="$ROOT/frontend/src"
if [ ! -d "$FE_SRC" ]; then
  echo "CANNOT VERIFY: $FE_SRC does not exist, so there is no storefront source to grade."
  fail=1
else
  fe_files=$(find "$FE_SRC" -type f \( -name '*.js' -o -name '*.jsx' -o -name '*.ts' -o -name '*.tsx' \) \
    | grep -v '__tests__' | grep -v '\.test\.' | grep -v '\.selftest\.' | sort)
  fe_count=$(printf '%s\n' "$fe_files" | grep -c '[^[:space:]]')
  if [ "$fe_count" = "0" ]; then
    echo "CANNOT VERIFY: no shipped frontend source files were found under $FE_SRC. A scan that"
    echo "               inspected nothing must not report success."
    fail=1
  fi

  # 3a. importers: at least one display surface must consume the module, or nothing on the site is
  #     actually driven by the file this gate compares.
  importers=$(printf '%s\n' "$fe_files" | grep -v "^$FE_CFG$" \
    | while IFS= read -r f; do [ -n "$f" ] && grep -lE "MAINNET_TREASURY_ADDRESS" "$f"; done)
  imp_count=$(printf '%s\n' "$importers" | grep -c '[^[:space:]]')
  if [ "$imp_count" = "0" ]; then
    echo "CANNOT VERIFY: no shipped frontend file imports MAINNET_TREASURY_ADDRESS. Either the"
    echo "               payment surfaces were removed or they get the address from somewhere"
    echo "               else; either way this gate can no longer claim to grade what the site"
    echo "               displays. Refusing to pass."
    fail=1
  fi

  # Scan configuration too, so a valid import cannot conceal a pasted fallback.
  if ! with_codec scan "$FE_SRC" "$DISPLAYED"; then
    echo "CANNOT VERIFY: frontend address literals must pass the treasury source check."
    fail=1
  fi
fi

# ---- 4. the backend constant really is the file --------------------------------------------------
if [ ! -f "$BE_CONST" ]; then
  echo "CANNOT VERIFY: $BE_CONST is missing, so the treasury constant cannot be graded."
  fail=1
elif ! grep -qE '^pub const TREASURY_ADDRESS_MAINNET: *&str *= *include_str!\("mainnet_treasury\.address"\)\.trim_ascii\(\);[[:space:]]*$' "$BE_CONST"; then
  echo "CANNOT VERIFY: TREASURY_ADDRESS_MAINNET in $BE_CONST is no longer include_str! of"
  echo "               mainnet_treasury.address. If it is a pasted literal again, the file this"
  echo "               gate compares is not what the binary monitors. Refusing to pass."
  fail=1
fi

BE_SRC="$ROOT/backend/src"
if [ ! -d "$BE_SRC" ]; then
  echo "CANNOT VERIFY: $BE_SRC does not exist, so there is no backend source to grade."
  fail=1
else
  # This is exact text after case normalization, independent of address version.
  be_literals=$(grep -rinF "$WATCHED" "$BE_SRC" --include='*.rs')
  if [ "$?" -gt 1 ]; then
    echo "CANNOT VERIFY: could not read every backend source."
    fail=1
  fi
  if [ -n "$be_literals" ]; then
    echo "FAIL: the treasury address is pasted as a literal in backend source. It must come from"
    echo "      backend/src/mainnet_treasury.address only, so that the file and the binary cannot"
    echo "      say different things."
    printf '%s\n' "$be_literals" | head -20
    fail=1
  fi
fi

# ---- 5. the boot assertion exists and is wired at mainnet startup -------------------------
if [ ! -f "$BE_MAIN" ]; then
  echo "CANNOT VERIFY: $BE_MAIN is missing, so the boot assertion cannot be graded."
  fail=1
else
  if ! grep -q '^fn validate_treasury_matches_storefront(' "$BE_MAIN"; then
    echo "CANNOT VERIFY: validate_treasury_matches_storefront is not defined in $BE_MAIN."
    fail=1
  fi
  # The mainnet-only service has a single startup path. An ignored result or a guard
  # surviving only in a line comment must never count as a wired check.
  calls=$(awk '
    /^[[:space:]]*if let Err\(e\) = validate_treasury_matches_storefront\(&network, &treasury\) \{[[:space:]]*$/ {
      if (getline > 0 && $0 ~ /^[[:space:]]*treasury_disagreement_fatal\(&e\);[[:space:]]*$/) count++
    }
    END { print count+0 }
  ' "$BE_MAIN")
  if [ "$calls" != 1 ]; then
    echo "CANNOT VERIFY: expected one mainnet storefront check wired to the fatal path in $BE_MAIN."
    fail=1
  fi
  if ! grep -q '^fn treasury_disagreement_fatal(' "$BE_MAIN"; then
    echo "CANNOT VERIFY: the failure path treasury_disagreement_fatal is gone from $BE_MAIN."
    fail=1
  elif ! sed -n '/^fn treasury_disagreement_fatal(/,/^}/p' "$BE_MAIN" | grep -qE '^[[:space:]]*std::process::exit\(1\);[[:space:]]*$'; then
    echo "FAIL: treasury_disagreement_fatal no longer exits. A gate that logs and carries on is"
    echo "      the silent failure this was written to end."
    fail=1
  fi
fi

if [ "$fail" != "0" ]; then
  echo "TREASURY ADDRESS GATE: FAIL"
  exit 1
fi

echo "TREASURY ADDRESS GATE: PASS"
echo "  address the site displays and the verifier monitors: $DISPLAYED"
note "both committed files agree ($FE_ADDR, $BE_ADDR)"
note "frontend: $fe_count shipped source files scanned, $imp_count import MAINNET_TREASURY_ADDRESS, 0 unreviewed address literals"
note "backend: TREASURY_ADDRESS_MAINNET is include_str! of its file, 0 treasury address literals in backend/src"
note "boot assertion present and wired at mainnet startup, failing path exits"
exit 0
