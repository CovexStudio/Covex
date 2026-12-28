#!/usr/bin/env bash
# Account lifecycle drift gate. The truth table (docs/accounts/account-lifecycle.json and its
# Markdown twin account-lifecycle.md) is GENERATED: every state, transition, column and copy
# line is extracted from repo sources by scripts/generate-account-lifecycle.mjs. This gate
# holds two promises:
#
#   1. NO DRIFT. Regenerating from the current tree must reproduce BOTH committed files byte
#      for byte. A hand edit, a stale table after a source change, or a generator change
#      without a regeneration all land here as exit 1.
#   2. NO HAND-WRITTEN ROWS. The generator itself must not contain, as a quoted literal, an
# object key, or a regex fragment, anything the table reports on: every state, client
#      state constant, enum variant, payment label, wire key, column and index name, every
#      function name in every section, every route it resolves, every fixture it credits, and
#      every line of copy it quotes. The canary list is extracted from the committed JSON
#      itself, so the scan grows with the table and this script never names a canary verbatim.
#   3. THE SCAN MAY NOT SHRINK. Because the canaries come from the artifact the generator
#      produces, a generator that reported less would be scanned for less. An exact expected
#      count, failing in BOTH directions, makes that move deliberate.
#
# Exit codes: 0 pass; 1 drift, a planted row, or a canary count that moved; 2 cannot verify
# (missing table, missing node, or the generator itself refused). Exit 2 is never a pass.
#
#   scripts/check-account-lifecycle-drift.sh [--json FILE] [--md FILE] [--generator FILE] [--root DIR]
#
# The overrides exist for the selftest, which feeds this gate mutated copies and demands
# red (the check rule: a gate never seen red proves nothing).
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

JSON="$HERE/docs/accounts/account-lifecycle.json"
MD="$HERE/docs/accounts/account-lifecycle.md"
GEN="$HERE/scripts/generate-account-lifecycle.mjs"
ROOT="$HERE"
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || { echo "CANNOT VERIFY: $1 needs a value"; exit 2; }
  case "$1" in
    --json) JSON="$2"; shift 2 ;;
    --md) MD="$2"; shift 2 ;;
    --generator) GEN="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    *) echo "CANNOT VERIFY: unknown argument $1"; exit 2 ;;
  esac
done

command -v node >/dev/null 2>&1 || { echo "CANNOT VERIFY: node is not available, so the table cannot be regenerated"; exit 2; }
[ -f "$JSON" ] || { echo "CANNOT VERIFY: committed table missing: $JSON"; exit 2; }
[ -f "$MD" ] || { echo "CANNOT VERIFY: committed markdown twin missing: $MD"; exit 2; }
[ -f "$GEN" ] || { echo "CANNOT VERIFY: generator missing: $GEN"; exit 2; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
FRESH_JSON="$TMP/regenerated.json"
FRESH_MD="$TMP/regenerated.md"

# Every path handed to node is converted explicitly. Node on Windows resolves the path it is
# given; a POSIX mktemp path would point at a directory that does not exist there, and the
# MSYS runtime's implicit conversion of argv is not something a gate should lean on.
to_node() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi
}
N_GEN="$(to_node "$GEN")"; N_ROOT="$(to_node "$ROOT")"; N_JSON="$(to_node "$JSON")"
N_FRESH_JSON="$(to_node "$FRESH_JSON")"; N_FRESH_MD="$(to_node "$FRESH_MD")"
for v in "$N_GEN" "$N_ROOT" "$N_JSON" "$N_FRESH_JSON" "$N_FRESH_MD"; do
  [ -n "$v" ] || { echo "CANNOT VERIFY: a path conversion produced an empty string, so the regeneration could not be aimed"; exit 2; }
done

# -- 1. regenerate from the tree ---------------------------------------------------------------
node "$N_GEN" --root "$N_ROOT" --out-json "$N_FRESH_JSON" --out-md "$N_FRESH_MD" > "$TMP/gen.log" 2>&1
rc=$?
if [ "$rc" -eq 2 ]; then
  echo "CANNOT VERIFY: the generator refused (exit 2):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 2
fi
if [ "$rc" -ne 0 ]; then
  echo "LIFECYCLE GATE RED: the generator failed (exit $rc):"
  sed 's/^/  /' "$TMP/gen.log"
  exit 1
fi
[ -f "$FRESH_JSON" ] && [ -f "$FRESH_MD" ] || { echo "CANNOT VERIFY: the generator exited 0 but did not write both outputs"; exit 2; }

# -- 2. byte-compare both outputs against the committed files ----------------------------------
compare_one() {
  local committed="$1" fresh="$2" label="$3"
  if ! cmp -s "$committed" "$fresh"; then
    echo "LIFECYCLE GATE RED: DRIFT - regenerating from the tree does not reproduce the committed $label."
    echo "  committed: $committed"
    echo "  first differences:"
    diff "$committed" "$fresh" 2>/dev/null | head -12 | sed 's/^/    /'
    echo "  Fix: run 'node scripts/generate-account-lifecycle.mjs' and commit both outputs with the"
    echo "  source change that moved them. Never edit the table by hand."
    return 1
  fi
  return 0
}
compare_one "$JSON" "$FRESH_JSON" "table" || exit 1
compare_one "$MD" "$FRESH_MD" "markdown twin" || exit 1

# -- 3. the generator holds no hand-written rows -----------------------------------------------
# Canaries come FROM the committed table: every state, constant, variant, wire key, label,
# column and FUNCTION NAME the table reports on, minus the anchors the generator declares in
# `scan_anchors` (those it is allowed to carry, and the output says so).
#
# Five forms per name. The three quoted forms and the regex form are fixed-string scans over
# the raw file: a quote or a slash immediately before the name is boundary enough, and a
# hand-written table quotes its rows. The object-key form is narrower on purpose, because a
# gate that reddens on honest code is a gate that gets switched off:
#   * it is matched only in CODE positions, with strings and comments masked out, so prose in
# a template literal ("- heading:...") can never trip it;
#   * it is applied only to identifier-shaped names (carrying an underscore or a capital),
#     because a single lowercase English word is as likely to be an honest key of the
#     generator's own data as a planted row. Those names keep all four quoted forms.
# The scan runs in node so the mask is the same one the generator uses on its own sources.
node -e '
const fs = require("fs");
const a = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const c = new Set();
const add = (v) => { if (typeof v === "string" && v.length >= 3 && /[A-Za-z]/.test(v)) c.add(v); };
for (const r of a.states.rows) { add(r.state); add(r.client_constant); add(r.backend_variant); add(r.wire_fn); for (const s of r.match_site_arms) add(s.fn); }
for (const v of a.states.backend_enum.variants) add(v.name);
for (const k of a.states.wire.state_bearing_keys) add(k);
add(a.states.wire.fn);
for (const s of a.states.wire.served_by) add(s.fn);
for (const s of a.states.match_sites) add(s.fn);
for (const s of a.states.ui.shared_lines) add(s.name);
add(a.states.ui.heading_var); add(a.states.ui.lines_var); add(a.states.ui.discriminator);
for (const p of a.states.pending_payment_ui.copy) add(p.flag);
add(a.states.client.states_array && a.states.client.states_array.name);
add(a.states.client.read_fn); add(a.states.client.entitlement_fn);
for (const l of a.payment_record.label_columns) { add(l.column); add(l.default); for (const x of l.literals_in_sql) add(x); }
for (const t of a.transitions.concat(a.side_writes)) { add(t.fn); for (const s of t.statements) add(s.via); for (const k of t.callers) add(k.fn); }
for (const r of a.readers) add(r.fn);
for (const p of a.account_writing_paths) { add(p.fn); for (const r of p.state_readers_called) add(r); }
for (const u of a.validity.applied_by) add(u.fn);
add(a.validity.constant);
for (const k of a.trigger.constants) add(k.name);
for (const k of a.trigger.production_callers) add(k.fn);
for (const e of a.pipeline_side_writes) { add(e.label); add(e.via); add(e.caller_fn); }
add(a.status_derivation.fn);
for (const r of a.status_derivation.readers) add(r.fn);
for (const t of Object.keys(a.schema)) {
  for (const col of a.schema[t].columns) add(col.name);
  for (const ix of a.schema[t].indexes) add(ix.name);
}
// Values the table reports that are not names but are still rows: the routes it resolves, the
// copy it quotes, and the fixtures it credits. A generator that carried any of these as a
// literal would be authoring a row in a shape the name families above cannot see.
for (const r of a.states.wire.routes) add(r);
for (const s of a.states.match_sites) for (const r of s.routes) add(r);
for (const p of a.account_writing_paths) for (const r of p.routes) add(r);
for (const b of a.states.ui.branches) { add(b.heading); for (const l of b.lines) { add(l.text); add(l.guard); } }
for (const s of a.states.ui.shared_lines) add(s.body);
for (const p of a.states.pending_payment_ui.copy) { add(p.text); add(p.when_true); add(p.when_false); add(p.attribute); }
for (const f of a.states.test_pin_method.frontend_fixtures) for (const x of f.fixtures) add(x.name);
for (const s of a.states.other_surfaces) for (const rp of s.repeats_notice_copy) add(rp.says);
// The declared anchors are what the generator is allowed to name, and the output says so.
const anchors = new Set([a.scan_anchors.status_enum, a.scan_anchors.refusal_fn,
  ...a.scan_anchors.state_tables, ...a.scan_anchors.side_tables]);
const names = [...c].filter((q) => !anchors.has(q)).sort();
if (names.length === 0) { console.error("no canaries"); process.exit(3); }
const gen = fs.readFileSync(process.argv[2], "utf8").replace(/\r\n/g, "\n");
// Mask comments and string bodies, offsets preserved, so a key-form match is real code.
// A REGEX literal must be consumed as one token. This generator is full of patterns that
// contain a quote (matching a quoted literal in a source file), and a mask that treats that
// quote as the start of a string desynchronizes for the rest of the file: the scan then runs
// over a mask that is offset from the text, and whole regions stop being scanned at all
// without anything saying so. That is the shape the check rule is written about.
const masked = (() => {
  const out = gen.split("");
  const blank = (x, y) => { for (let k = x; k < y; k++) if (out[k] !== "\n") out[k] = " "; };
  // A slash starts a regex only where a value may begin, never after one.
  const regexAllowed = (idx) => {
    let k = idx - 1;
    while (k >= 0 && /\s/.test(gen[k])) k--;
    if (k < 0) return true;
    const c = gen[k];
    if ("=(,:[!&|?{};+-*%<>~^".includes(c)) return true;
    const word = gen.slice(Math.max(0, k - 9), k + 1).match(/[A-Za-z_$]+$/);
    return !!(word && ["return", "typeof", "case", "in", "of", "new", "delete", "void", "instanceof"].includes(word[0]));
  };
  let i = 0;
  while (i < gen.length) {
    const ch = gen[i], nx = gen[i + 1];
    if (ch === "/" && nx === "/") { let e = gen.indexOf("\n", i); if (e < 0) e = gen.length; blank(i, e); i = e; continue; }
    if (ch === "/" && nx === "*") { let e = gen.indexOf("*/", i + 2); e = e < 0 ? gen.length : e + 2; blank(i, e); i = e; continue; }
    if (ch === "/" && regexAllowed(i)) {
      let j = i + 1, klass = false, closed = false;
      while (j < gen.length && gen[j] !== "\n") {
        if (gen[j] === "\\") { j += 2; continue; }
        if (gen[j] === "[") klass = true;
        else if (gen[j] === "]") klass = false;
        else if (gen[j] === "/" && !klass) { closed = true; break; }
        j++;
      }
      if (closed) { blank(i + 1, j); i = j + 1; continue; }
    }
    if (ch === "\"" || ch === "\x27" || ch === "`") {
      let j = i + 1;
      while (j < gen.length) { if (gen[j] === "\\") { j += 2; continue; } if (gen[j] === ch) break; j++; }
      blank(i + 1, j); i = j + 1; continue;
    }
    i++;
  }
  return out.join("");
})();
// NON-VACUITY: a mask that has slipped would leave the tail of the file effectively unscanned
// while the run still reports OK. Both sides must still be the same length and must agree on
// where the newlines are, which a desynchronized mask cannot do.
if (masked.length !== gen.length) { console.error("mask length diverged from the source"); process.exit(3); }
for (let k = 0; k < gen.length; k++) {
  if ((gen[k] === "\n") !== (masked[k] === "\n")) { console.error("mask desynchronized at offset " + k); process.exit(3); }
}
const lineOf = (idx) => gen.slice(0, idx).split("\n").length;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
const hits = new Map();
const record = (idx, why) => { const l = lineOf(idx); if (!hits.has(l)) hits.set(l, gen.split("\n")[l - 1].trim() + "   <- " + why); };
for (const q of names) {
  for (const form of ["\"" + q + "\"", "\x27" + q + "\x27", "`" + q + "`", "/" + q + "/"]) {
    let i = -1;
    while ((i = gen.indexOf(form, i + 1)) >= 0) record(i, "carries " + q + " as " + form);
  }
  if (!/[_A-Z]/.test(q)) continue;
  const keyRe = new RegExp("(^|[^A-Za-z0-9_$.])" + esc(q) + "\\s*:", "g");
  for (const m of masked.matchAll(keyRe)) record(m.index, "carries " + q + " as an object key");
}
fs.writeFileSync(process.argv[3], [...hits.entries()].sort((x, y) => x[0] - y[0]).map(([l, t]) => l + ": " + t).join("\n"));
console.log(String(names.length));
' "$N_JSON" "$(to_node "$GEN")" "$(to_node "$TMP/hits.txt")" > "$TMP/canary-count.txt" || { echo "CANNOT VERIFY: canary extraction or the source scan failed"; exit 2; }
[ -s "$TMP/canary-count.txt" ] || { echo "CANNOT VERIFY: zero canaries extracted, so the source scan grades nothing"; exit 2; }

if [ -s "$TMP/hits.txt" ]; then
  echo "LIFECYCLE GATE RED: the generator contains hand-written row literals (zero are allowed):"
  head -10 "$TMP/hits.txt" | sed 's/^/  /'
  exit 1
fi

canaries=$(tr -d '\r' < "$TMP/canary-count.txt")

# -- 4. the canary set itself may not shrink ----------------------------------------------------
# The canaries are extracted from the artifact the generator produces, so a generator that
# reported LESS would be scanned for less, and "not zero" is no floor at all. This is the
# repository's ratchet idiom: an exact expected count that fails in BOTH directions, so the
# number can only move in a commit that says why. Growing the table is expected and welcome;
# update the number in the same commit and the gate goes green again.
# 2026-09-07: 165 -> 164, and the ratchet did its job. The set SHRANK, which this gate refuses
# to accept without an explanation, so here is the one it demanded. Two names left the table when
# POST /sign-and-broadcast and its handler were deleted from the backend ("POST
# /sign-and-broadcast" and "sign_and_broadcast_handler"), and one name entered it when a test was
# renamed ("a_paid_row_reports_the_expiry_its_upgrade_stored"). Net minus one. No canary family
# stopped being extracted: the two removals and the one addition were listed by re-running the
# extraction above over the previous committed table and diffing the two name sets.
# 2026-09-07: 164 -> 172, the renewal prompt. Eight names entered the table and none left, listed
# the same way (the extraction above, run over both tables, name sets diffed): the route "POST
# /paid-status/renewal-prompt" and its handler "set_renewal_prompt_handler"; the client constant
# "RENEWAL_UNKNOWN"; the two frontend fixtures "DUE_LAPSED" and "DUE_ENDING"; and three test pins,
# "a_wallet_can_turn_its_own_prompt_off_with_a_signature_and_nothing_else_moves",
# "a_stranger_cannot_change_another_wallets_prompt" and
# "the_setting_survives_a_restart_because_it_is_a_stored_column". Nothing was removed, and no
# canary family stopped being extracted.
# 2026-09-22: 172 -> 169. The paid-tier sentences were rewritten, so eleven quoted fragments
# that began "Priority placement and the premium website template library" left and five
# "Paid Explorer placement" fragments entered. purge_expired_auth_tokens and spawn entered
# as the current token purge. The network default recorded by the migration entered as main.
# Net minus three. No canary family stopped being extracted: the two name sets were diffed
# with the same extractor this gate uses.
# 2026-09-24: 169 -> 170. apply_output_credits entered the table when a second chain output
# credits a tier only from its own signed quote. No name left. No canary family stopped
# being extracted: the two name sets were diffed with the same extractor this gate uses.
# 2026-12-27: 170 -> 171. The new renewal-window regression
# fractional_payment_seconds_never_put_a_paid_account_in_the_future entered
# the account validity table. The same extractor found no removed names.
# 2026-12-28: event_page now reads confirmed payments for exact tier amounts.
# The same extractor found 172 names and no removals.
EXPECTED_CANARIES=172
if [ "$canaries" -ne "$EXPECTED_CANARIES" ]; then
  echo "LIFECYCLE GATE RED: the table reports $canaries scannable names, and this gate expects $EXPECTED_CANARIES."
  if [ "$canaries" -lt "$EXPECTED_CANARIES" ]; then
    echo "  The set SHRANK. Either the table now reports less than it did, or a canary family stopped"
    echo "  being extracted. Find out which before changing the number."
  else
    echo "  The set GREW, which is usually right. Set EXPECTED_CANARIES=$canaries in this script,"
    echo "  in the same commit as the change that grew it."
  fi
  exit 1
fi

echo "OK: the account lifecycle table and its markdown twin match their sources byte for byte, and the generator carries none of the $canaries names and sentences the table reports on as a literal, a key, or a regex fragment."
exit 0
