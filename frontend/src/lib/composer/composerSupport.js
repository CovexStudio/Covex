// composerSupport.js - the capability facade (plan I2).
//
// Single source of truth for "what can the composer honestly do with each leaf kind
// TODAY": modelable (build/validate/describe a tree containing it) vs emittable
// (produce real lock-side redeem bytes and spend-side satisfier bytes). The I3 palette
// gates availability on THIS module, never on LEAF_KINDS alone, so multisig/oracle can
// never silently reach byte emission or deploy (flag-flip criterion 5).
//
// SOURCE OF TRUTH - derived, never hand-listed:
//   - modelable + the kind universe: the engine's own LEAF_KINDS table (tree.js). That
//     table is exactly what validate.js allowlists and describe.js labels, so membership
//     IS modelability.
//   - redeem-emittable: PROBED by actually calling redeem.js redeemLeaf(kind, ...) with
//     synthetic well-formed params and observing whether it returns script bytes or
//     throws its own "has no redeem fragment in this slice" sentinel (redeem.js:72).
//   - satisfier-emittable: PROBED the same way through satisfier.js
//     buildComposedSatisfier on a single-leaf tree with a universal spend plan,
//     observing bytes vs the "is not satisfiable in this slice" sentinel (satisfier.js:68).
//
// The engine exposes no introspectable emitter table (its capability lives in switch
// statements), so live probing of the emitters is the narrowest available source of
// truth. The ONLY local knowledge this module holds is (a) a synthetic probe value per
// DECLARED param name and (b) the engine's two unsupported-error sentinels - and both
// are guarded fail-LOUD: an undeclared param name or an unrecognized emitter error
// throws ComposerCapabilityError instead of guessing, so the facade can never silently
// misclassify. composer.support.test.js pins today's derived answer and proves every
// drift direction (emitter added/removed, kind added, param added, sentinel reworded)
// turns CI red.
//
// Pure logic, no UI, no network, no flag reads. Probing builds a few dozen bytes per
// kind, once, memoized.

import { LEAF_KINDS } from './tree';
import { redeemLeaf } from './redeem';
import { buildComposedSatisfier } from './satisfier';

/** Support levels, weakest-claim-wins. deploy_emittable requires BOTH byte emitters:
 * redeem-only-without-satisfier would let funds be locked that cannot be spent, so it
 * fails closed to model_only (the raw booleans stay visible on the record). */
export const SUPPORT = Object.freeze({
  DEPLOY_EMITTABLE: 'deploy_emittable', // lock bytes + spend bytes: palette-addable
  SATISFIER_ONLY: 'satisfier_only', //     spend bytes only (multisig today): not deployable
  MODEL_ONLY: 'model_only', //             model/validate/describe only (oracle today)
});

/** Thrown when capability CANNOT be determined. Deliberately loud: an indeterminate
 * probe means the facade or the engine changed shape, and shipping a guess either way
 * (silently "supported" or silently "unsupported") would lie to the palette. */
export class ComposerCapabilityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ComposerCapabilityError';
  }
}

// The engine's own unsupported sentinels (redeem.js default case, satisfier.js default
// case). If the engine rewords them, probes stop matching and deriveComposerSupport
// throws ComposerCapabilityError -> CI red, never a silent flip.
const REDEEM_UNSUPPORTED_RE = /has no redeem fragment in this slice/;
const SATISFIER_UNSUPPORTED_RE = /is not satisfiable in this slice/;

// Synthetic, well-formed probe value per param name DECLARED in LEAF_KINDS[kind].params.
// Values only need to satisfy the emitters' shape checks (32-byte hex, positive locks);
// they never touch the network or a wallet. A declared name missing here fails loud in
// probeParamsFor (and composer.support.test.js pins that every current name is covered).
const HEX32 = 'ab'.repeat(32);
const PROBE_PARAM_VALUES = Object.freeze({
  pubkey: HEX32,
  hash32: HEX32,
  lock_daa: 4320,
  min_sequence: 4320,
  pubkeys: Object.freeze([HEX32, HEX32]),
  required: 2,
  oracle: 'probe-oracle',
  winner: 'probe-winner',
});

// Universal spend plan: the superset of every input any current leaf satisfier arm
// reads (sig / preimage / sigs). Arms ignore fields they do not need, so one plan
// probes all kinds; a future arm needing a new input throws a non-sentinel error and
// fails loud rather than misclassifying.
// (TypedArrays cannot be frozen; the containing plan object and sigs list are.)
const SIG64 = new Uint8Array(64).fill(0x07);
const PREIMAGE32 = new Uint8Array(32).fill(0x05);
export const PROBE_SPEND_PLAN = Object.freeze({ sig: SIG64, preimage: PREIMAGE32, sigs: Object.freeze([SIG64, SIG64]) });

/** Build well-formed probe params for `kind` from the params the ENGINE declares for it.
 * Throws ComposerCapabilityError for an unknown kind or an undeclared param name. */
export function probeParamsFor(kind, leafKinds = LEAF_KINDS) {
  const meta = leafKinds[kind];
  if (!meta) throw new ComposerCapabilityError(`"${kind}" is not a leaf kind the engine declares in LEAF_KINDS`);
  const params = {};
  for (const name of meta.params) {
    if (!(name in PROBE_PARAM_VALUES)) {
      throw new ComposerCapabilityError(
        `leaf kind "${kind}" declares param "${name}" that the capability probe has no synthetic value for; ` +
          'teach PROBE_PARAM_VALUES in composerSupport.js about it (fail-closed: refusing to guess)',
      );
    }
    params[name] = PROBE_PARAM_VALUES[name];
  }
  return params;
}

// Run one probe. true = emitter returned script bytes; false = emitter refused with its
// own unsupported sentinel; anything else = indeterminate -> throw (fail-closed, loud).
function probe(kind, what, unsupportedRe, run) {
  let out;
  try {
    out = run();
  } catch (err) {
    if (err instanceof ComposerCapabilityError) throw err;
    const msg = String((err && err.message) || err);
    if (unsupportedRe.test(msg)) return false;
    throw new ComposerCapabilityError(
      `cannot determine ${what} support for leaf kind "${kind}": the engine threw an unrecognized error (${msg})`,
    );
  }
  if (!(out instanceof Uint8Array) || out.length === 0) {
    throw new ComposerCapabilityError(
      `cannot determine ${what} support for leaf kind "${kind}": the emitter returned no script bytes`,
    );
  }
  return true;
}

// The real engine surface the facade reads. Injectable (deriveComposerSupport(engine))
// ONLY so tests can simulate drifted engines without touching the real one.
const DEFAULT_ENGINE = Object.freeze({
  leafKinds: LEAF_KINDS,
  redeemLeaf,
  buildSatisfier: buildComposedSatisfier,
});

/**
 * Derive the full capability answer from an engine surface. Returns a deeply frozen
 * { kinds: { [kind]: { kind, modelable, redeemEmittable, satisfierEmittable, support } },
 *   deployEmittable: [...], satisfierOnly: [...], modelOnly: [...] }.
 * Kinds are processed in sorted order so the lists are deterministic.
 */
export function deriveComposerSupport(engine = DEFAULT_ENGINE) {
  const { leafKinds, redeemLeaf: emitRedeem, buildSatisfier: emitSatisfier } = engine;
  const kinds = {};
  for (const kind of Object.keys(leafKinds).sort()) {
    const params = probeParamsFor(kind, leafKinds);
    const redeemEmittable = probe(kind, 'redeem (lock-side)', REDEEM_UNSUPPORTED_RE, () => emitRedeem(kind, params, true));
    const satisfierEmittable = probe(kind, 'satisfier (spend-side)', SATISFIER_UNSUPPORTED_RE, () =>
      emitSatisfier({ node: 'leaf', kind, role: 'primary', params }, PROBE_SPEND_PLAN),
    );
    const support = redeemEmittable && satisfierEmittable
      ? SUPPORT.DEPLOY_EMITTABLE
      : satisfierEmittable
        ? SUPPORT.SATISFIER_ONLY
        : SUPPORT.MODEL_ONLY;
    kinds[kind] = Object.freeze({ kind, modelable: true, redeemEmittable, satisfierEmittable, support });
  }
  const byLevel = (level) =>
    Object.freeze(Object.values(kinds).filter((rec) => rec.support === level).map((rec) => rec.kind));
  return Object.freeze({
    kinds: Object.freeze(kinds),
    deployEmittable: byLevel(SUPPORT.DEPLOY_EMITTABLE),
    satisfierOnly: byLevel(SUPPORT.SATISFIER_ONLY),
    modelOnly: byLevel(SUPPORT.MODEL_ONLY),
  });
}

let cached = null;

/** The real-engine capability answer, probed once and memoized. */
export function composerSupport() {
  if (!cached) cached = deriveComposerSupport();
  return cached;
}

/** Per-kind support record, or null for anything the engine does not declare. */
export function leafSupport(kind) {
  return composerSupport().kinds[kind] ?? null;
}

/** Can a tree containing this kind be modeled/validated/described? (= declared in LEAF_KINDS) */
export function isModelable(kind) {
  return leafSupport(kind) !== null;
}

/** Can this kind reach byte emission end-to-end (lock AND spend) today? The palette's
 * add-gate: false means render disabled/hidden with honest copy, never emit. */
export function isDeployEmittable(kind) {
  return leafSupport(kind)?.support === SUPPORT.DEPLOY_EMITTABLE;
}
