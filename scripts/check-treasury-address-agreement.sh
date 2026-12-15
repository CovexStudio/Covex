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
# There is no address literal in either codebase any more. Two committed one-line text files hold
# the address, and each side EMBEDS its file at build time:
#   frontend/src/config/mainnet-treasury.address  -> frontend/src/config/treasury.js (Vite ?raw)
#   backend/src/mainnet_treasury.address          -> dev_wallets::TREASURY_ADDRESS_MAINNET
#                                                    (include_str!, compile time)
# Two files rather than one because the two build contexts are physically disjoint: the frontend is
# deployed by uploading frontend/ alone, and the backend image copies backend/ alone, so a single
# shared file would be reachable by at most one of them. That leaves exactly ONE seam where drift
# can hide - the two files - and closing that seam is this gate's job.
#
# It also refuses to pass when it cannot see what it is grading. A check that greps for a string it
# cannot find and concludes "fine" is the failure mode that produced the bug in the first place, so
# every structural precondition below is asserted before any comparison is made:
#   * both address files exist, hold exactly one line, and look like a mainnet address;
#   * the frontend module really embeds its file, and at least one display surface imports it;
#   * no shipped frontend source and no backend source carries the address as a literal;
#   * the Rust constant is really include_str! of its file, not a pasted string;
#   * the boot assertion exists in main.rs and is wired at BOTH mainnet call sites, and its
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

FE_ADDR="$ROOT/frontend/src/config/mainnet-treasury.address"
BE_ADDR="$ROOT/backend/src/mainnet_treasury.address"
FE_CFG="$ROOT/frontend/src/config/treasury.js"
BE_CONST="$ROOT/backend/src/dev_wallets.rs"
BE_MAIN="$ROOT/backend/src/main.rs"

RUNBOOK="deploy/TREASURY-ADDRESS-MISMATCH.md"
# A mainnet Kaspa address: kaspa: + bech32 body. 61 chars for schnorr/P2SH, 63 for ECDSA; the
# lower bound is deliberately loose enough to accept both and tight enough to reject a stub.
ADDR_RE='^kaspa:q[0-9a-z]{50,}$'

fail=0
note() { echo "  $*"; }

# ---- 1. both address files exist and hold exactly one address -----------------------------------
read_addr_file() { # <path> <label>; echoes the single trimmed line, or nothing on failure
  local path="$1" label="$2" lines value
  if [ ! -f "$path" ]; then
    echo "CANNOT VERIFY: $label is missing ($path)." >&2
    echo "               Without it there is no record of which address that side uses, so this" >&2
    echo "               gate cannot say the two agree. Refusing to pass." >&2
    return 1
  fi
  # Tolerate CRLF (a Windows checkout) and a trailing newline; reject anything else.
  lines=$(tr -d '\r' < "$path" | grep -c '[^[:space:]]')
  if [ "$lines" != "1" ]; then
    echo "CANNOT VERIFY: $label must hold exactly one non-empty line, found $lines ($path)." >&2
    echo "               Both sides embed this file verbatim, so a second line would become part" >&2
    echo "               of the address. Refusing to pass." >&2
    return 1
  fi
  value=$(tr -d '\r' < "$path" | grep '[^[:space:]]' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  if ! printf '%s' "$value" | grep -qE "$ADDR_RE"; then
    echo "CANNOT VERIFY: $label does not hold a mainnet kaspa: address (read '$value')." >&2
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

  # 3b. no literal may come back: a re-pasted address in any shipped frontend file is exactly how
  #     this bug was born.
  # `/dev/null` as a second operand forces grep to prefix every hit with its filename.
  fe_literals=$(printf '%s\n' "$fe_files" | grep -v "^$FE_CFG$" \
    | while IFS= read -r f; do [ -n "$f" ] && grep -nE "kaspa:q[0-9a-z]{50,}" "$f" /dev/null; done \
    | sed "s|^$ROOT/||")
  if [ -n "$fe_literals" ]; then
    echo "FAIL: a mainnet address literal is back in shipped frontend source. Display surfaces must"
    echo "      import MAINNET_TREASURY_ADDRESS from src/config/treasury.js so there is exactly one"
    echo "      address on the site; a pasted literal can disagree with the money path silently."
    printf '%s\n' "$fe_literals" | head -20
    fail=1
  fi
fi

# ---- 4. the backend constant really is the file --------------------------------------------------
if [ ! -f "$BE_CONST" ]; then
  echo "CANNOT VERIFY: $BE_CONST is missing, so the treasury constant cannot be graded."
  fail=1
elif ! grep -qE 'TREASURY_ADDRESS_MAINNET: *&str *= *include_str!\("mainnet_treasury\.address"\)' "$BE_CONST"; then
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
  be_literals=$(grep -rnE "kaspa:q[0-9a-z]{50,}" "$BE_SRC" --include='*.rs' \
    | grep -F "$WATCHED" | sed "s|^$ROOT/||")
  if [ -n "$be_literals" ]; then
    echo "FAIL: the treasury address is pasted as a literal in backend source. It must come from"
    echo "      backend/src/mainnet_treasury.address only, so that the file and the binary cannot"
    echo "      say different things."
    printf '%s\n' "$be_literals" | head -20
    fail=1
  fi
fi

# ---- 5. the boot assertion exists and is wired at both mainnet call sites -------------------------
if [ ! -f "$BE_MAIN" ]; then
  echo "CANNOT VERIFY: $BE_MAIN is missing, so the boot assertion cannot be graded."
  fail=1
else
  if ! grep -q "fn validate_treasury_matches_storefront" "$BE_MAIN"; then
    echo "CANNOT VERIFY: validate_treasury_matches_storefront is not defined in $BE_MAIN. The"
    echo "               committed files may agree while the running service still monitors"
    echo "               whatever the environment says. Refusing to pass."
    fail=1
  fi
  calls=$(grep -c "validate_treasury_matches_storefront(" "$BE_MAIN")
  # One of the matches is the definition itself; a wired gate means at least two matches.
  # UPDATED 2026-08-10 with the mainnet-only directive: the extra-network mainnet indexer
  # (the second startup path this used to demand) was deleted outright - the boot refuses
  # every non-mainnet KASPA_NETWORK, so exactly ONE startup path resolves a treasury and
  # that one must be gated. The count moved from two call sites to one because the second
  # PATH no longer exists, not because the gate loosened: an unwired primary still fails,
  # and the selftest still plants that exact mutation and demands red.
  if [ "$calls" -lt 2 ]; then
    echo "CANNOT VERIFY: validate_treasury_matches_storefront is not called from the mainnet"
    echo "               startup path in $BE_MAIN (found $((calls > 0 ? calls - 1 : 0))"
    echo "               call sites). The boot resolves a treasury, and an unresolved gate"
    echo "               means the storefront agreement is never checked. Refusing to pass."
    fail=1
  fi
  if ! grep -q "fn treasury_disagreement_fatal" "$BE_MAIN"; then
    echo "CANNOT VERIFY: the failure path treasury_disagreement_fatal is gone from $BE_MAIN."
    fail=1
  elif ! grep -A 20 "fn treasury_disagreement_fatal" "$BE_MAIN" | grep -q "process::exit(1)"; then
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
note "frontend: $fe_count shipped source files scanned, $imp_count import MAINNET_TREASURY_ADDRESS, 0 address literals"
note "backend: TREASURY_ADDRESS_MAINNET is include_str! of its file, 0 address literals in backend/src"
note "boot assertion present and wired at $((calls - 1)) mainnet startup call sites, failing path exits"
exit 0
