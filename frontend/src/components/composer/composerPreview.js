// composerPreview.js - derive the script-preview artifacts for the readout
// (plan I5).
//
// readPreview is a PURE function of (tree, always-spendable verdict): given
// the I4 verdict record (composerValidation.js readValidation), it emits the
// preview artifacts through the ENGINE'S OWN emitters and nothing else:
//   redeem bytes    - buildComposedRedeem (lib/composer/redeem.js, the
//                     golden-pinned lock-side builder)
//   P2SH lock script- expectedP2shScriptHex (lib/redeemer/covenantRedeemer.js,
//                     aa20 <blake2b256(redeem)> 87, exactly Output 0's script)
//   funding payload - deployPayload (same module, aa20 <hash> <redeem>)
//   identity        - canonical(root) (lib/composer/tree.js)
// There is no caching anywhere in this layer, so every tree edit and every
// verdict refresh derives a fresh preview for exactly the inputs given - a
// stale preview (old tree, old verdict) cannot exist by construction,
// mirroring readComposition and readValidation.
//
// THE GATE (plan I5 + the I4 purity rule): artifacts exist ONLY for a live
// 'valid' verdict. Every other verdict state (empty, invalid, unavailable,
// unknown, missing) locks the preview with an honest reason and ZERO artifact
// fields, so degraded or invalid states can never show bytes, stale or
// otherwise. An emitter throw surfaces as a designed 'error' record, never a
// crash and never partial bytes.
//
// GOLDEN COVERAGE HONESTY: byte-parity with the Rust ScriptBuilder is proven
// (tests/fixtures/redeem_golden.json) ONLY for the fixture's shapes: the four
// leaf fragments and the htlc / channel composites. Every other shape (3+-way
// OR, AND-of-OR, deeper nesting, other leaf pairings) is EXTRAPOLATED from
// those verified pieces, so the preview labels it "not golden-verified"
// instead of staying silent. GOLDEN_PINNED_SHAPES is pinned to the fixture in
// composerPreview.test.js: fixture drift turns CI red here, forcing the two
// to move together.

import { canonical } from '../../lib/composer/tree';
import { buildComposedRedeem } from '../../lib/composer/redeem';
import { bytesToHex, deployPayload, expectedP2shScriptHex } from '../../lib/redeemer/covenantRedeemer';

/** Structural shape signature: leaf kinds + operators + arity + nesting,
 * NEVER params or roles (bytes vary with params; golden COVERAGE varies only
 * with shape). Total function: malformed nodes yield 'unknown', which can
 * never be golden-pinned. */
export function shapeSignature(node) {
  if (!node || typeof node !== 'object') return 'unknown';
  if (node.node === 'leaf') return `leaf:${node.kind}`;
  if (node.node === 'and' || node.node === 'or') {
    return `${node.node}(${(node.children || []).map(shapeSignature).join(',')})`;
  }
  return 'unknown';
}

/** Every shape the golden fixture (tests/fixtures/redeem_golden.json) pins
 * byte-for-byte against the captured Rust ScriptBuilder output: the four leaf
 * fragments plus the htlc and channel composites. Anything else is
 * extrapolated and must say so. */
export const GOLDEN_PINNED_SHAPES = Object.freeze([
  'leaf:singlesig',
  'leaf:hashlock',
  'leaf:timelock',
  'leaf:rcsv',
  'or(leaf:hashlock,leaf:timelock)',
  'or(and(leaf:singlesig,leaf:singlesig),leaf:timelock)',
]);

export function isGoldenPinned(root) {
  return GOLDEN_PINNED_SHAPES.includes(shapeSignature(root));
}

// Honest lock reasons, keyed by the verdict state that caused the lock.
export const PREVIEW_LOCK_REASONS = Object.freeze({
  empty: 'Nothing to preview yet. Add conditions; the preview unlocks when the always-spendable check passes.',
  invalid: 'Locked: the always-spendable check found problems with this composition. Fix them and the preview unlocks.',
  unavailable:
    'Locked: no live network reading, so the always-spendable check fails closed and the preview stays locked with it.',
});

const locked = (reason) => ({ state: 'locked', reason: reason || PREVIEW_LOCK_REASONS.unavailable });

/**
 * The preview record the panel renders:
 *   { state: 'locked', reason }                      verdict is not a live 'valid'
 *   { state: 'error', error }                        the engine refused to emit bytes
 *   { state: 'ok', redeemHex, byteLength,            artifacts, plus the honest
 *     p2shScriptHex, payloadHex, canonicalForm,      golden-coverage flag
 *     goldenPinned, shape }
 */
export function readPreview(root, validation) {
  const state = validation && validation.state;
  if (state !== 'valid') return locked(PREVIEW_LOCK_REASONS[state]);
  // A 'valid' verdict for a missing tree is contradictory input: fail closed.
  if (!root) return locked(PREVIEW_LOCK_REASONS.empty);
  let redeem;
  try {
    redeem = buildComposedRedeem(root);
  } catch (err) {
    return { state: 'error', error: String((err && err.message) || err) };
  }
  return {
    state: 'ok',
    redeemHex: bytesToHex(redeem),
    byteLength: redeem.length,
    p2shScriptHex: expectedP2shScriptHex(redeem),
    payloadHex: bytesToHex(deployPayload(redeem)),
    canonicalForm: canonical(root),
    goldenPinned: isGoldenPinned(root),
    shape: shapeSignature(root),
  };
}
