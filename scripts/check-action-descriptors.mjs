#!/usr/bin/env node
// check-action-descriptors.mjs - the action-descriptor gate (Atlas phase 1).
//
// The descriptor registry (shared/covenant-actions/registry.json) is the curated map from
// decompiler kind ids to typed action buttons. A descriptor that overclaims is a lie that
// moves money, so this gate holds four promises on every run:
//
//   1. SCHEMA. The registry validates against shared/covenant-actions/descriptor.schema.json.
//      The walker below is driven by the schema file itself and REFUSES (exit 2) on any
//      keyword it does not implement, so the schema cannot quietly outgrow its enforcement.
//   2. INTEGRITY. Every claim is pinned to the generated Atlas
//      (docs/covenant-lab/covenant-atlas.json), which the drift gate regenerates from the
//      builders and byte-compares earlier in the same CI run - the anti-drift chain the
//      decompiler itself uses, one hop removed. Branch names, condition text (byte-for-byte),
//      input role bindings and types, precondition roles, and the simulatable flag all must
//      match the Atlas, and the kind set must be complete in BOTH directions.
//   3. NO STORED REALITY. Descriptors are data for buttons, never for trust copy: keys or
//      strings that try to carry enforcement-reality or certainty wording fail the gate.
//   4. ANTI-FALSE-POSITIVE. tests/fixtures/atlas_antifp_vectors.json holds mutated redeems
//      whose recorded verdicts (graded by the real decompiler in
//      backend/src/decompiler.rs::atlas_antifp_tests, wired into the ci-local fast slice)
//      must be matched:false or verified:false - and this gate asserts every such verdict
//      maps to ZERO renderable actions. A mutated script never grows buttons.
//
// Exit codes: 0 pass; 1 violation; 2 cannot verify. Exit 2 is never a pass.
//
// Usage: node scripts/check-action-descriptors.mjs
//        [--registry FILE] [--schema FILE] [--atlas FILE] [--fixture FILE] [--root DIR]
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const argOf = (flag, dflt) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = path.resolve(argOf('--root', path.join(path.dirname(fileURLToPath(import.meta.url)), '..')));
const REGISTRY = argOf('--registry', path.join(ROOT, 'shared', 'covenant-actions', 'registry.json'));
const SCHEMA = argOf('--schema', path.join(ROOT, 'shared', 'covenant-actions', 'descriptor.schema.json'));
const ATLAS = argOf('--atlas', path.join(ROOT, 'docs', 'covenant-lab', 'covenant-atlas.json'));
const FIXTURE = argOf('--fixture', path.join(ROOT, 'tests', 'fixtures', 'atlas_antifp_vectors.json'));

const die = (code, msg) => { console.error(msg); process.exit(code); };
const loadJson = (p, what) => {
  if (!existsSync(p)) die(2, `CANNOT VERIFY: ${what} missing: ${p}`);
  try {
    return JSON.parse(readFileSync(p, 'utf8').replace(/\r\n/g, '\n'));
  } catch (e) {
    die(2, `CANNOT VERIFY: ${what} is not valid JSON: ${e.message}`);
    return null;
  }
};

const schema = loadJson(SCHEMA, 'descriptor schema');
const registry = loadJson(REGISTRY, 'descriptor registry');
const atlas = loadJson(ATLAS, 'generated Atlas');
const fixture = loadJson(FIXTURE, 'anti-false-positive fixture');

const violations = [];
const flag = (msg) => violations.push(msg);

// ---- 1. schema validation (walker driven by the schema file; refuses unknown keywords) ------

const IGNORED_KEYWORDS = new Set(['$schema', '$id', 'title', 'description', 'definitions']);
const KNOWN_KEYWORDS = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'minItems', 'minLength', 'maxLength', 'pattern', 'propertyNames', '$ref',
]);

function resolveRef(ref) {
  const m = /^#\/definitions\/(\w+)$/.exec(ref);
  if (!m || !schema.definitions || !schema.definitions[m[1]]) {
    die(2, `CANNOT VERIFY: unresolvable $ref in schema: ${ref}`);
  }
  return schema.definitions[m[1]];
}

function typeOf(v) {
  if (Array.isArray(v)) return 'array';
  if (v === null) return 'null';
  return typeof v; // object | string | boolean | number
}

function validate(node, sub, at) {
  for (const k of Object.keys(sub)) {
    if (!KNOWN_KEYWORDS.has(k) && !IGNORED_KEYWORDS.has(k)) {
      die(2, `CANNOT VERIFY: the schema uses keyword '${k}' (at ${at}) that this walker does not implement; extend the walker in the same change or the schema outgrows its gate`);
    }
  }
  if (sub.$ref) { validate(node, resolveRef(sub.$ref), at); return; }
  if (sub.enum) {
    if (!sub.enum.includes(node)) flag(`${at}: value ${JSON.stringify(node)} is not one of ${JSON.stringify(sub.enum)}`);
    return;
  }
  if (sub.const !== undefined && node !== sub.const) {
    flag(`${at}: value ${JSON.stringify(node)} must equal ${JSON.stringify(sub.const)}`);
    return;
  }
  if (sub.type && typeOf(node) !== sub.type) {
    flag(`${at}: expected ${sub.type}, got ${typeOf(node)}`);
    return;
  }
  if (sub.type === 'string') {
    if (sub.minLength !== undefined && node.length < sub.minLength) flag(`${at}: shorter than minLength ${sub.minLength}`);
    if (sub.maxLength !== undefined && node.length > sub.maxLength) flag(`${at}: longer than maxLength ${sub.maxLength}`);
    if (sub.pattern && !new RegExp(sub.pattern).test(node)) flag(`${at}: does not match pattern ${sub.pattern}`);
  }
  if (sub.type === 'array') {
    if (sub.minItems !== undefined && node.length < sub.minItems) flag(`${at}: fewer than minItems ${sub.minItems}`);
    if (sub.items) node.forEach((el, i) => validate(el, sub.items, `${at}[${i}]`));
  }
  if (sub.type === 'object') {
    for (const req of sub.required || []) {
      if (!(req in node)) flag(`${at}: missing required '${req}'`);
    }
    if (sub.propertyNames && sub.propertyNames.pattern) {
      const re = new RegExp(sub.propertyNames.pattern);
      for (const key of Object.keys(node)) {
        if (!re.test(key)) flag(`${at}: key '${key}' does not match ${sub.propertyNames.pattern}`);
      }
    }
    for (const [key, val] of Object.entries(node)) {
      // hasOwnProperty, never `in`: `in` sees Object.prototype members, so a key named
      // toString/constructor/valueOf would match an inherited "schema" and sail through
      // additionalProperties:false unchecked (found by the phase 1 hostile-critic review,
      // smuggling a payment-destination string through green).
      if (sub.properties && Object.prototype.hasOwnProperty.call(sub.properties, key)) {
        validate(val, sub.properties[key], `${at}.${key}`);
      } else if (sub.additionalProperties === false) {
        flag(`${at}: unexpected key '${key}' (additionalProperties is false)`);
      } else if (sub.additionalProperties && typeof sub.additionalProperties === 'object') {
        validate(val, sub.additionalProperties, `${at}.${key}`);
      }
    }
  }
}
validate(registry, schema, 'registry');

// ---- 2. integrity against the generated Atlas -----------------------------------------------

const roster = atlas.kind_roster && atlas.kind_roster.kinds;
if (!Array.isArray(roster) || roster.length === 0) die(2, 'CANNOT VERIFY: the Atlas roster is empty, so integrity grades nothing');
const byKind = new Map(roster.map((k) => [k.id, k]));

for (const id of byKind.keys()) {
  if (!(id in registry)) flag(`kind '${id}' is in the Atlas roster but has no descriptor entry (the registry must cover every roster kind)`);
}
for (const key of Object.keys(registry)) {
  if (!byKind.has(key)) flag(`registry key '${key}' is not a decompiler roster kind; a descriptor for an unknown kind is a fabricated affordance`);
}

const fixedRoles = (k) => new Map(k.params.filter((p) => p.role).map((p) => [p.role, p.type]));
const variableRoles = (k) => new Map(k.params.filter((p) => p.role_format).map((p) => [p.role_format, p.type]));

let actionCount = 0;
for (const [key, entry] of Object.entries(registry)) {
  const kind = byKind.get(key);
  if (!kind) continue; // already flagged
  const at = `registry.${key}`;
  if (entry.kind !== key) flag(`${at}: 'kind' field '${entry.kind}' does not equal its registry key`);

  const atlasBranches = new Map(kind.branches.map((b) => [b.name, b]));
  const seen = new Set();
  for (const [ai, action] of (entry.actions || []).entries()) {
    actionCount++;
    const aat = `${at}.actions[${ai}]`;
    const branch = atlasBranches.get(action.branch);
    if (!branch) {
      flag(`${aat}: branch '${action.branch}' does not exist on kind '${key}' (branches: ${[...atlasBranches.keys()].join(', ')})`);
      continue;
    }
    if (seen.has(action.branch)) flag(`${aat}: duplicate action for branch '${action.branch}'`);
    seen.add(action.branch);
    if (action.condition_format !== branch.condition) {
      flag(`${aat}: condition_format has drifted from the decompiler branch condition.\n    descriptor: ${JSON.stringify(action.condition_format)}\n    atlas:      ${JSON.stringify(branch.condition)}`);
    }
    if (action.simulatable !== kind.status.engine_executable) {
      flag(`${aat}: simulatable ${action.simulatable} contradicts the Atlas engine-executable column (${kind.status.engine_executable}) for '${key}'`);
    }
    const roles = fixedRoles(kind);
    const varRoles = variableRoles(kind);
    const seenInputs = new Set();
    for (const [ii, input] of (action.inputs || []).entries()) {
      const iat = `${aat}.inputs[${ii}]`;
      const shape = JSON.stringify(input);
      if (seenInputs.has(shape)) flag(`${iat}: duplicate of an earlier identical input`);
      seenInputs.add(shape);
      if (input.bind === 'param') {
        if (!input.role) { flag(`${iat}: bind=param without a role`); continue; }
        if (!roles.has(input.role)) { flag(`${iat}: role '${input.role}' is bound to no decoded param of '${key}'`); continue; }
        if (input.type !== roles.get(input.role)) flag(`${iat}: type '${input.type}' does not equal the Atlas type '${roles.get(input.role)}' of role '${input.role}'`);
        if (input.item || input.against_role || input.against_role_format || input.count_from_role) flag(`${iat}: bind=param carries witness-only fields`);
      } else if (input.bind === 'witness') {
        if (!input.item) { flag(`${iat}: bind=witness without an item`); continue; }
        if (input.role || input.type) flag(`${iat}: bind=witness carries param-only fields`);
        if (input.item !== 'branch_selector' && input.auto_composed !== undefined) {
          flag(`${iat}: auto_composed is a branch_selector property; on a ${input.item} it misstates who supplies the material`);
        }
        if (input.item === 'signature') {
          if (input.against_role && input.against_role_format) {
            flag(`${iat}: against_role and against_role_format are mutually exclusive; carrying both makes the binding ambiguous`);
          }
          if (input.count_from_role && !input.against_role_format) {
            flag(`${iat}: count_from_role only accompanies against_role_format`);
          }
          if (input.against_role) {
            if (!roles.has(input.against_role)) flag(`${iat}: against_role '${input.against_role}' is bound to no decoded param of '${key}'`);
            else if (roles.get(input.against_role) !== 'pubkey') flag(`${iat}: a signature must verify against a pubkey-typed role; '${input.against_role}' is ${roles.get(input.against_role)}`);
          } else if (input.against_role_format) {
            if (!varRoles.has(input.against_role_format)) flag(`${iat}: against_role_format '${input.against_role_format}' matches no variable-arity param of '${key}'`);
            else if (varRoles.get(input.against_role_format) !== 'pubkey') flag(`${iat}: signatures must verify against pubkey-typed roles`);
            if (!input.count_from_role) flag(`${iat}: a variable-arity signature input needs count_from_role`);
            else if (roles.get(input.count_from_role) !== 'int') flag(`${iat}: count_from_role '${input.count_from_role}' must be an int-typed role of '${key}'`);
          } else {
            flag(`${iat}: a signature input must bind against_role or against_role_format`);
          }
        } else if (input.item === 'preimage') {
          if (!input.against_role) flag(`${iat}: a preimage input must bind against_role`);
          else if (!roles.has(input.against_role)) flag(`${iat}: against_role '${input.against_role}' is bound to no decoded param of '${key}'`);
          else if (roles.get(input.against_role) !== 'hash32') flag(`${iat}: a preimage must hash to a hash32-typed role; '${input.against_role}' is ${roles.get(input.against_role)}`);
        } else if (input.item === 'branch_selector') {
          if (input.auto_composed !== true) flag(`${iat}: a branch_selector must be auto_composed (the spender never types it)`);
          if (input.against_role || input.against_role_format) flag(`${iat}: a branch_selector binds no role`);
        }
      }
    }
    // Input completeness, derived from the branch SATISFIER (generated from the builders
    // via the Atlas): a claim button with missing fields is as much a fabrication as one
    // with invented fields. The parenthetical tail is a transaction-shape note, not stack
    // material, so it is stripped before deriving requirements.
    {
      const sat = (branch.satisfier || '').replace(/\([^)]*\)/g, '');
      const sigTokens = sat.match(/<[^>]*sig[^>]*>/g) || [];
      const fixedSigTokens = sigTokens.filter((t) => !t.includes('..'));
      const preimageTokens = sat.match(/<preimage[^>]*>/g) || [];
      const needsSelector = /\bOP_(TRUE|FALSE)\b/.test(sat);
      const inputs = action.inputs || [];
      const sigInputs = inputs.filter((i) => i.item === 'signature');
      const hasVariableSig = sigInputs.some((i) => i.count_from_role);
      const preimageInputs = inputs.filter((i) => i.item === 'preimage');
      const selectorInputs = inputs.filter((i) => i.item === 'branch_selector');
      if (sigTokens.length > 0) {
        const minSigs = hasVariableSig ? 1 : Math.max(fixedSigTokens.length, 1);
        if (sigInputs.length < minSigs) {
          flag(`${aat}: the satisfier requires ${minSigs} signature input(s) (${sigTokens.join(' ')}) but the action declares ${sigInputs.length}`);
        }
      }
      if (preimageInputs.length < preimageTokens.length) {
        flag(`${aat}: the satisfier requires ${preimageTokens.length} preimage input(s) but the action declares ${preimageInputs.length}`);
      }
      if (needsSelector && selectorInputs.length !== 1) {
        flag(`${aat}: the satisfier carries branch-selector opcodes, so exactly one branch_selector input is required (found ${selectorInputs.length})`);
      }
      if (!needsSelector && selectorInputs.length !== 0) {
        flag(`${aat}: the satisfier carries no branch-selector opcodes, but the action declares ${selectorInputs.length}`);
      }
    }
    // Witness template: parse tokens, type-check every role, and cross-pin the template to
    // the declared inputs, so the template, the form fields, and the satisfier can never
    // disagree. The byte-level truth of the template is proven by the engine corpus
    // (backend covenant_builder action_witness_corpus) on every CI run; here we prove the
    // template speaks only in this kind's decoded roles.
    {
      const tokens = (action.witness || '').trim().split(/\s+/).filter(Boolean);
      if (tokens.length === 0) flag(`${aat}: empty witness template`);
      const sigRoles = []; const sigsSpecs = []; const preRoles = []; let selects = 0;
      for (const t of tokens) {
        let m;
        if ((m = /^sig\(([a-z0-9_]+)\)$/.exec(t))) {
          if (roles.get(m[1]) !== 'pubkey') flag(`${aat}: witness sig(${m[1]}) does not name a pubkey-typed role of '${key}'`);
          sigRoles.push(m[1]);
        } else if ((m = /^sigs\(([a-z0-9_{}]+):([a-z0-9_]+)\)$/.exec(t))) {
          if (varRoles.get(m[1]) !== 'pubkey') flag(`${aat}: witness sigs(${m[1]}:...) does not name a variable-arity pubkey family of '${key}'`);
          if (roles.get(m[2]) !== 'int') flag(`${aat}: witness sigs(...:${m[2]}) count role is not an int-typed role of '${key}'`);
          sigsSpecs.push(`${m[1]}:${m[2]}`);
        } else if ((m = /^preimage\(([a-z0-9_]+)\)$/.exec(t))) {
          if (roles.get(m[1]) !== 'hash32') flag(`${aat}: witness preimage(${m[1]}) does not name a hash32-typed role of '${key}'`);
          preRoles.push(m[1]);
        } else if (/^select\((true|false)\)$/.test(t)) {
          selects++;
        } else {
          flag(`${aat}: unknown witness token '${t}'`);
        }
      }
      const inputs = action.inputs || [];
      const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
      const inSigRoles = inputs.filter((i) => i.item === 'signature' && i.against_role).map((i) => i.against_role).sort();
      const inSigsSpecs = inputs.filter((i) => i.item === 'signature' && i.against_role_format).map((i) => `${i.against_role_format}:${i.count_from_role}`).sort();
      const inPreRoles = inputs.filter((i) => i.item === 'preimage').map((i) => i.against_role).sort();
      const selInputs = inputs.filter((i) => i.item === 'branch_selector').length;
      if (!eq([...sigRoles].sort(), inSigRoles)) flag(`${aat}: witness sig roles [${sigRoles.join(', ')}] do not match the signature inputs [${inSigRoles.join(', ')}]`);
      if (!eq([...sigsSpecs].sort(), inSigsSpecs)) flag(`${aat}: witness sigs specs [${sigsSpecs.join(', ')}] do not match the variable-arity signature inputs [${inSigsSpecs.join(', ')}]`);
      if (!eq([...preRoles].sort(), inPreRoles)) flag(`${aat}: witness preimage roles [${preRoles.join(', ')}] do not match the preimage inputs [${inPreRoles.join(', ')}]`);
      if (selects > 0 && selInputs !== 1) flag(`${aat}: witness carries ${selects} selector byte(s) but the action declares ${selInputs} branch_selector input(s)`);
      if (selects === 0 && selInputs !== 0) flag(`${aat}: witness has no selector byte but the action declares a branch_selector input`);
    }
    for (const [pi, pre] of (action.preconditions || []).entries()) {
      const pat = `${aat}.preconditions[${pi}]`;
      const t = fixedRoles(kind).get(pre.param_role);
      if (!t) { flag(`${pat}: param_role '${pre.param_role}' is bound to no decoded param of '${key}'`); continue; }
      if (pre.check === 'daa_reached' && t !== 'daa') flag(`${pat}: daa_reached must read a daa-typed role; '${pre.param_role}' is ${t}`);
      if (pre.check === 'utxo_aged' && t !== 'sequence') flag(`${pat}: utxo_aged must read a sequence-typed role; '${pre.param_role}' is ${t}`);
    }
    // Bijection, other direction: every Atlas branch must have exactly one action.
  }
  for (const bname of atlasBranches.keys()) {
    if (!seen.has(bname)) flag(`${at}: Atlas branch '${bname}' has no action; the panel would silently hide a real spend path`);
  }
}
if (actionCount === 0) die(2, 'CANNOT VERIFY: zero actions graded');

// ---- 3. no stored reality, no certainty vocabulary ------------------------------------------

// The certainty scan is a NAMED blocklist, not a proof of neutral prose; the schema states
// exactly that. condition_format is exempt because it is byte-pinned to the decompiler text
// above, which is the honest source; everything else in the registry is free text and gets
// scanned. The destination scan enforces the standing rule that no descriptor string is ever
// a payment destination.
const REALITY_KEY = /reality|banner|enforc/i;
const CERTAINTY = /guaranteed|trustless|verified[ -]?on[ -]?chain|consensus([ -]?enforced)?|\benforce[sd]?\b|enforcement|risk[ -]?free/i;
const DESTINATION = /kaspa:[a-z0-9]{6,}/i;
(function walkStrings(node, at, keyName) {
  if (Array.isArray(node)) { node.forEach((v, i) => walkStrings(v, `${at}[${i}]`, keyName)); return; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      // Roster kind ids are exempt: 'oracle_enforced_refundable' is a kind name the Atlas
      // validates above, not a field trying to smuggle reality wording into the renderer.
      if (REALITY_KEY.test(k) && !byKind.has(k)) flag(`${at}.${k}: descriptors may not store enforcement-reality wording; the renderer reads reality only from the decompiler`);
      walkStrings(v, `${at}.${k}`, k);
    }
    return;
  }
  if (typeof node !== 'string') return;
  if (DESTINATION.test(node)) {
    flag(`${at}: a descriptor string may never carry a payment-destination-shaped value`);
  }
  if (keyName !== 'condition_format' && CERTAINTY.test(node)) {
    flag(`${at}: certainty vocabulary (${JSON.stringify(node)}) exceeds what a branch condition can support`);
  }
})(registry, 'registry', '');

// ---- 4. anti-false-positive vectors map to zero renderable actions --------------------------

const vectors = fixture.vectors;
if (!Array.isArray(vectors) || vectors.length === 0) die(2, 'CANNOT VERIFY: the anti-false-positive fixture holds no vectors');
const vectorKinds = new Set(vectors.map((v) => v.kind));
for (const id of byKind.keys()) {
  if (!vectorKinds.has(id)) flag(`kind '${id}' has no anti-false-positive vector; nothing proves a mutated '${id}' redeem grows zero buttons`);
}
for (const [vi, v] of vectors.entries()) {
  const vat = `fixture.vectors[${vi}] (${v.kind}/${v.mutation})`;
  if (!byKind.has(v.kind)) {
    flag(`${vat}: fixture vector kind '${v.kind}' is not a decompiler roster kind, so nothing grades it`);
    continue;
  }
  const exp = v.expected || {};
  if (!(exp.matched === false || exp.verified === false)) {
    flag(`${vat}: expectation claims a verified match (matched:${exp.matched}, verified:${exp.verified}); that is not an anti-false-positive vector`);
  }
  // The renderable rule this registry publishes for phase 3: buttons exist only for a
  // MATCHED, re-emit-VERIFIED decode of a registered kind; anything less renders zero
  // controls. Stated honestly: with the fixture expectations already constrained above,
  // this computation is the RULE being recorded and exercised, not an independent oracle -
  // the independent halves are the Rust grader (fixture verdicts vs the real decompiler)
  // and, when the panel lands in phase 3, a renderer-side spec bound to this same rule.
  const renderable = exp.matched === true && exp.verified === true && registry[v.kind]
    ? registry[v.kind].actions.length
    : 0;
  if (renderable !== 0) flag(`${vat}: verdict maps to ${renderable} renderable action(s); a mutated script must map to ZERO`);
}

// The Rust twin that grades this fixture through the real decompiler must exist and be wired
// into the fast slice, or the recorded verdicts are unproven text.
const decompilerSrc = existsSync(path.join(ROOT, 'backend', 'src', 'decompiler.rs'))
  ? readFileSync(path.join(ROOT, 'backend', 'src', 'decompiler.rs'), 'utf8')
  : '';
if (!/mod atlas_antifp_tests/.test(decompilerSrc) || !/committed_antifp_vectors_hold/.test(decompilerSrc)) {
  flag('backend/src/decompiler.rs no longer carries atlas_antifp_tests; the fixture verdicts are ungraded text');
}
const builderSrc = existsSync(path.join(ROOT, 'backend', 'src', 'covenant_builder.rs'))
  ? readFileSync(path.join(ROOT, 'backend', 'src', 'covenant_builder.rs'), 'utf8')
  : '';
if (!/mod action_witness_corpus/.test(builderSrc)) {
  flag('backend/src/covenant_builder.rs no longer carries action_witness_corpus; the witness templates are unproven text');
}
const ciLocal = existsSync(path.join(ROOT, 'scripts', 'ci-local.sh'))
  ? readFileSync(path.join(ROOT, 'scripts', 'ci-local.sh'), 'utf8')
  : '';
if (!/^[^#\n]*atlas_antifp_tests::/m.test(ciLocal)) {
  flag('scripts/ci-local.sh fast slice does not run atlas_antifp_tests:: on a live (non-comment) line, so the real decompiler never grades the fixture in CI');
}
if (!/^[^#\n]*action_witness_corpus::/m.test(ciLocal)) {
  flag('scripts/ci-local.sh fast slice does not run action_witness_corpus:: on a live (non-comment) line, so the engine never proves the witness templates in CI');
}

// ---- verdict --------------------------------------------------------------------------------

if (violations.length) {
  console.error(`ACTION-DESCRIPTOR GATE RED: ${violations.length} violation(s):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(`OK: ${Object.keys(registry).length} kind descriptors, ${actionCount} actions, all pinned to the Atlas branch-for-branch; ${vectors.length} anti-false-positive vectors each map to zero renderable actions.`);
