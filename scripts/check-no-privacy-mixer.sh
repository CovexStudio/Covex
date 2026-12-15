#!/usr/bin/env bash
# Covex honesty gate: the first-party privacy-mixer co-sign path is REMOVED for the
# legal / sanctions posture disavowed in backend/src/main.rs ("Covex offers NO first-party
# mixer"). This gate keeps that disavowal and the code from drifting apart: it fails if any
# SIGNING DISPATCH for privacy_mixer_v1 is resurrected in the backend.
#
# It is an ABSOLUTE check on the current backend source (not a diff), because the disavowal
# is a present-tense claim. Prose / comments and the tests that ASSERT the circuit is gone
# (is_none / "must not be" / "was removed") are allowed; only live dispatch is forbidden:
#   - registering privacy_mixer_v1 in the oracle verifier registry (m.insert("privacy_mixer_v1", ...))
#   - branching on circuit_type == "privacy_mixer_v1" in a handler
#   - listing "privacy_mixer_v1" in the no-binding allowlist matches!(...) arm
#   - a compiler emit case "privacy_mixer_v1" =>
#   - the mixer nullifier DB helpers (mixer_record_nullifier / mixer_nullifier_spent)
#
# Usage: scripts/check-no-privacy-mixer.sh
# Exit 1 (and print offenders) if any live dispatch is found.
set -uo pipefail
# Resolve the repository root, and REFUSE if it cannot be resolved. The obvious one-liner,
# `cd "$(git rev-parse --show-toplevel)" || exit 2`, is DEAD CODE: when git fails the command
# substitution is empty, and `cd ""` returns 0 without changing directory, so the `|| exit 2`
# branch is unreachable. The script then carries on from whatever directory it happened to start
# in and grades that instead, which for a scan gate means an empty result, which means a pass.
# Measured 2026-09-11: with git off PATH, check-forbidden-names.sh printed
# "OK: no forbidden project/product names." and exited 0 having scanned nothing.
_top=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -z "$_top" ]; then
  echo "CANNOT VERIFY: could not resolve the repository root, so this gate graded nothing." >&2
  exit 2
fi
cd "$_top" || { echo "CANNOT VERIFY: could not enter the repository root $_top." >&2; exit 2; }

fail=0
hit() { echo "FAIL: $1"; echo "$2" | sed 's/^/    /'; fail=1; }

# 0) SERVED / COMMITTED ARTIFACT RESIDUE (runs regardless of a backend/src tree). The no-mixer
#    disavowal is only "fully done" when NO privacy_mixer artifact remains in any served or
#    committed path: a vkey, wasm, zkey, demo_proof, the verify_privacy_mixer.js verifier, or a
#    privacy_mixer* directory, under the ZK source tree (zk/) or the served frontend trees
#    (frontend/public/zk, frontend/dist/zk). The backend refuses the circuit (checks 1-4 below),
#    but the audit found the static vkey/dir still 200-served; this catches all locations so the
#    disavowal can never silently regress.
ART=$(
  for base in zk frontend/public/zk frontend/dist/zk; do
    [ -d "$base" ] && find "$base" -iname '*privacy_mixer*' -print 2>/dev/null
  done
)
[ -n "$ART" ] && hit 'a privacy_mixer artifact (vkey / wasm / zkey / demo_proof / verify script / dir) is present in a served or committed path. Covex offers NO first-party mixer; purge it.' "$ART"

# The remaining checks inspect the backend signing dispatch. A checkout with no backend/src cannot
# be graded on them, and saying OK anyway asserts something never looked at: the old `else` printed
# a note and fell through to "OK: no privacy_mixer_v1 signing dispatch in backend/src", which is a
# claim about a tree that was not there. Rule 7: refuse instead.
SRC="backend/src"
if [ ! -d "$SRC" ]; then
  echo "CANNOT VERIFY: no $SRC tree in this checkout, so the signing-dispatch checks graded nothing." >&2
  echo "(the artifact-residue check above did run; re-run this gate from a full checkout)" >&2
  exit 2
fi
RS_COUNT=$(ls -1 "$SRC"/*.rs 2>/dev/null | wc -l)
if [ "$RS_COUNT" -eq 0 ]; then
  echo "CANNOT VERIFY: $SRC contains no .rs files, so the signing-dispatch checks graded nothing." >&2
  exit 2
fi

# Strip // line comments before matching so prose mentions never trip the gate; we only want
# executable Rust. (Block comments are not used for these patterns in this codebase.)
strip_comments() { sed -E 's://.*$::' "$1"; }

# Match with NEWLINES COLLAPSED, so a construct rustfmt split across lines is still seen.
#
# This replaces a pcregrep -M scan that fell back to a single-line grep when pcregrep was absent.
# pcregrep is absent here and Debian and Ubuntu no longer ship it, so in practice the fallback was
# the ONLY path that ever ran, and it could not see the very shape the comment beside it described.
# Measured 2026-09-11: a registry insert written the way rustfmt formats it,
#
#     m.insert(
#         "privacy_mixer_v1",
#         Box::new(crate::mixer::PrivacyMixerVerifier::new(vkey_bytes())),
#     );
#
# returned "OK: no privacy_mixer_v1 signing dispatch" and exit 0, while the identical code on one
# line correctly exited 1. rustfmt is mandatory in this repo and there are real multi-line .insert(
# call sites in backend/src, so the split form is the LIKELY shape of a resurrection, not an exotic
# one. tr and grep are everywhere, so this has no tool dependency to lose.
#
# A match that spans lines has no single meaningful line number, so this reports the file.
scan_flat() {
  local pat="$1" f
  for f in "$SRC"/*.rs; do
    [ -e "$f" ] || continue
    if strip_comments "$f" | tr '\n' ' ' | grep -qE "$pat"; then
      printf '%s\n' "$f"
    fi
  done
}

# 1) Registry registration of the mixer verifier.
M=$(scan_flat '\.?insert\(\s*"privacy_mixer_v1"')
[ -n "$M" ] && hit 'privacy_mixer_v1 is being registered in the verifier registry (must stay unregistered, fail-closed).' "$M"

# 2) Handler branching on the circuit type (signing dispatch).
M=$(scan_flat 'circuit_type\s*==\s*"privacy_mixer_v1"')
[ -n "$M" ] && hit 'a handler branches on circuit_type == "privacy_mixer_v1" (signing dispatch resurrected).' "$M"

# 3) No-binding allowlist arm or compiler emit case naming the mixer.
M=$(scan_flat '"privacy_mixer_v1"\s*(\||=>)')
[ -n "$M" ] && hit 'privacy_mixer_v1 appears in a matches!/allowlist arm or a compiler emit case (must be gone).' "$M"

# 4) The mixer nullifier DB helpers must not exist or be called.
M=$(scan_flat 'mixer_record_nullifier|mixer_nullifier_spent|emit_privacy_mixer')
[ -n "$M" ] && hit 'a removed mixer helper (mixer_record_nullifier / mixer_nullifier_spent / emit_privacy_mixer) is back.' "$M"


if [ "$fail" = 0 ]; then
  echo "OK: no privacy_mixer_v1 signing dispatch in backend/src and no served/committed mixer artifact (disavowal in main.rs holds)."
  exit 0
fi
echo "------------------------------------------------------------------"
echo "The privacy-mixer co-sign path AND all served/committed artifacts are removed for the legal/sanctions posture."
echo "Do not resurrect a signing dispatch or any privacy_mixer vkey / wasm / zkey / demo_proof / dir; main.rs disavows a first-party mixer."
exit 1
