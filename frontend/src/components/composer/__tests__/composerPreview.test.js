import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { blake2b } from '@noble/hashes/blake2b';
import { leaf, allOf, either, canonical } from '../../../lib/composer/tree';
import { addLeaf, updateLeafParamAt } from '../composerTreeState';
import {
  readPreview,
  shapeSignature,
  isGoldenPinned,
  GOLDEN_PINNED_SHAPES,
} from '../composerPreview';

// Plan I5 gate: the preview path (readPreview, the exact derivation the
// workbench renders) must emit bytes BYTE-IDENTICAL to the ground-truth
// fixture tests/fixtures/redeem_golden.json (captured from the live Rust
// ScriptBuilder) for every golden-pinned shape, must label every other shape
// as NOT golden-verified, and must stay locked (zero artifacts) for every
// verdict other than a live 'valid'. readPreview is a PURE function of
// (root, verdict): no caching, so a stale preview (old tree, old verdict)
// cannot exist by construction.

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = resolve(HERE, '..', '..', '..', '..', '..', 'tests', 'fixtures', 'redeem_golden.json');
const g = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const fi = g.fixed_inputs;

const bytesToHex = (u8) => Array.from(u8).map((b) => b.toString(16).padStart(2, '0')).join('');
const hexToBytes = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const blakeHex = (hex) => bytesToHex(blake2b(hexToBytes(hex), { dkLen: 32 }));

const VALID = { state: 'valid', nowDaa: 87_654_321 };
const HEX = (two) => two.repeat(32);

// The exact golden-fixture trees, matching composer.redeem.test.js.
const htlcTree = () =>
  either(
    leaf('hashlock', { hash32: fi.hash_of_ab32, pubkey: fi.xonly }),
    leaf('timelock', { lock_daa: fi.lock_daa, pubkey: fi.xonly }, 'backstop'),
  );
const channelTree = () =>
  either(
    allOf(leaf('singlesig', { pubkey: fi.p1 }), leaf('singlesig', { pubkey: fi.p2 })),
    leaf('timelock', { lock_daa: fi.lock_daa, pubkey: fi.p1 }, 'backstop'),
  );
const leafTrees = {
  singlesig: () => leaf('singlesig', { pubkey: fi.xonly }),
  hashlock: () => leaf('hashlock', { hash32: fi.hash_of_ab32, pubkey: fi.xonly }),
  timelock: () => leaf('timelock', { lock_daa: fi.lock_daa, pubkey: fi.xonly }),
  rcsv: () => leaf('rcsv', { min_sequence: fi.rcsv_seq, pubkey: fi.xonly }),
};

// Every artifact of one preview, checked against a golden redeem hex. The
// P2SH lock script and funding payload are recomputed here from the GOLDEN
// bytes with an independent blake2b, so a drifted hash inside the preview
// path cannot self-certify.
function expectGoldenArtifacts(preview, goldenHex, root) {
  expect(preview.state).toBe('ok');
  expect(preview.redeemHex).toBe(goldenHex);
  expect(preview.byteLength).toBe(goldenHex.length / 2);
  const hash = blakeHex(goldenHex);
  expect(preview.p2shScriptHex).toBe(`aa20${hash}87`);
  expect(preview.payloadHex).toBe(`aa20${hash}${goldenHex}`);
  expect(preview.canonicalForm).toBe(canonical(root));
  expect(preview.goldenPinned).toBe(true);
}

describe('preview path byte-parity: golden-pinned shapes reproduce redeem_golden.json exactly', () => {
  it('htlc-shaped tree: OR(hashlock, timelock)', () => {
    const root = htlcTree();
    expectGoldenArtifacts(readPreview(root, VALID), g.composites.htlc_OR_hashlock_timelock, root);
  });

  it('channel-shaped tree: OR(AND(sig, sig), timelock)', () => {
    const root = channelTree();
    expectGoldenArtifacts(readPreview(root, VALID), g.composites.channel_OR_AND_p1p2_timelock_p1, root);
  });

  it('every golden leaf shape: singlesig, hashlock, timelock, rcsv', () => {
    for (const [kind, make] of Object.entries(leafTrees)) {
      const root = make();
      expectGoldenArtifacts(readPreview(root, VALID), g.leaves[kind], root);
    }
  });
});

describe('GOLDEN_PINNED_SHAPES is pinned to the fixture (fixture drift turns this red)', () => {
  // Hand map from each fixture composite name to its shape signature. A new
  // composite in the fixture has no entry here -> undefined enters the
  // expected set -> the equality below fails, forcing the preview module's
  // shape list (and this map) to be updated together.
  const COMPOSITE_SHAPES = {
    htlc_OR_hashlock_timelock: 'or(leaf:hashlock,leaf:timelock)',
    channel_OR_AND_p1p2_timelock_p1: 'or(and(leaf:singlesig,leaf:singlesig),leaf:timelock)',
  };

  it('the shape list equals { every fixture leaf } + { every fixture composite }', () => {
    const expected = [
      ...Object.keys(g.leaves).map((k) => `leaf:${k}`),
      ...Object.keys(g.composites).map((name) => COMPOSITE_SHAPES[name]),
    ].sort();
    expect([...GOLDEN_PINNED_SHAPES].sort()).toEqual(expected);
  });

  it('the golden fixture trees classify as pinned via the tree classifier itself', () => {
    expect(isGoldenPinned(htlcTree())).toBe(true);
    expect(isGoldenPinned(channelTree())).toBe(true);
    for (const make of Object.values(leafTrees)) expect(isGoldenPinned(make())).toBe(true);
  });
});

describe('shapeSignature: structure only, never params or roles', () => {
  it('ignores params and roles (bytes depend on shape+params, coverage only on shape)', () => {
    const a = either(leaf('hashlock', { hash32: HEX('11'), pubkey: HEX('22') }), leaf('timelock', { lock_daa: 5, pubkey: HEX('33') }));
    const b = either(
      leaf('hashlock', { hash32: HEX('aa'), pubkey: HEX('bb') }, 'primary'),
      leaf('timelock', { lock_daa: 9_999, pubkey: HEX('cc') }, 'backstop'),
    );
    expect(shapeSignature(a)).toBe(shapeSignature(b));
    expect(shapeSignature(a)).toBe('or(leaf:hashlock,leaf:timelock)');
  });

  it('distinguishes operator, arity and nesting', () => {
    const sig = (n) => shapeSignature(n);
    expect(sig(allOf(leaf('singlesig'), leaf('singlesig')))).toBe('and(leaf:singlesig,leaf:singlesig)');
    expect(sig(either(leaf('singlesig'), leaf('singlesig')))).not.toBe(sig(allOf(leaf('singlesig'), leaf('singlesig'))));
    expect(sig(either(leaf('singlesig'), leaf('singlesig'), leaf('singlesig')))).toBe(
      'or(leaf:singlesig,leaf:singlesig,leaf:singlesig)',
    );
  });
});

describe('honest labeling: shapes without golden coverage read as NOT golden-verified', () => {
  it("the composer's own default gated tree, OR(hashlock, rcsv backstop), is extrapolated", () => {
    // Built through the real UI state layer: adding a hashlock auto-inserts
    // the rcsv backstop, a shape the fixture does NOT cover.
    let root = addLeaf(null, 'hashlock').root;
    root = updateLeafParamAt(root, [0], 'hash32', HEX('ab')).root;
    root = updateLeafParamAt(root, [0], 'pubkey', HEX('cd')).root;
    root = updateLeafParamAt(root, [1], 'pubkey', HEX('ee')).root;
    const p = readPreview(root, VALID);
    expect(p.state).toBe('ok');
    expect(p.goldenPinned).toBe(false);
    expect(p.redeemHex).toMatch(/^63/); // real bytes still emitted (OpIf ladder)
  });

  it('3-way OR, AND-of-OR and deep nesting are extrapolated, exactly as the plan warns', () => {
    const sig = () => leaf('singlesig', { pubkey: HEX('aa') });
    const tl = () => leaf('timelock', { lock_daa: fi.lock_daa, pubkey: HEX('bb') });
    for (const root of [
      either(sig(), tl(), leaf('rcsv', { min_sequence: 10, pubkey: HEX('cc') })),
      allOf(either(sig(), tl()), sig()),
      either(allOf(sig(), allOf(sig(), sig())), tl()),
    ]) {
      const p = readPreview(root, VALID);
      expect(p.state).toBe('ok');
      expect(p.goldenPinned).toBe(false);
    }
  });
});

describe('gating discipline: no artifacts outside a live valid verdict (fail-closed)', () => {
  const goldenRoot = htlcTree();
  const goldenHex = g.composites.htlc_OR_hashlock_timelock;

  it('every non-valid verdict yields locked with a reason and ZERO artifact fields', () => {
    const verdicts = [
      undefined,
      null,
      { state: 'empty' },
      { state: 'unavailable', reason: 'no live network reading is available' },
      { state: 'invalid', errors: ['boom'], nowDaa: 1 },
      { state: 'garbage' },
    ];
    for (const v of verdicts) {
      const p = readPreview(goldenRoot, v);
      expect(p.state, JSON.stringify(v)).toBe('locked');
      expect(p.reason).toBeTruthy();
      for (const key of ['redeemHex', 'p2shScriptHex', 'payloadHex', 'canonicalForm', 'goldenPinned']) {
        expect(p, `${key} must not leak for ${JSON.stringify(v)}`).not.toHaveProperty(key);
      }
      expect(JSON.stringify(p)).not.toContain(goldenHex);
    }
  });

  it('each locked reason names its own cause', () => {
    expect(readPreview(goldenRoot, { state: 'empty' }).reason).toMatch(/add/i);
    expect(readPreview(goldenRoot, { state: 'invalid', errors: ['e'], nowDaa: 1 }).reason).toMatch(/always-spendable check/i);
    expect(readPreview(goldenRoot, { state: 'unavailable', reason: 'x' }).reason).toMatch(/live network reading/i);
  });

  it('a valid verdict with no tree still locks (contradictory inputs fail closed)', () => {
    const p = readPreview(null, VALID);
    expect(p.state).toBe('locked');
    expect(p).not.toHaveProperty('redeemHex');
  });

  it('is pure: each call answers only for its own inputs (no cached preview survives an edit)', () => {
    const first = readPreview(goldenRoot, VALID);
    const other = readPreview(channelTree(), VALID);
    expect(other.redeemHex).not.toBe(first.redeemHex);
    expect(readPreview(goldenRoot, { state: 'invalid', errors: ['e'], nowDaa: 1 }).state).toBe('locked');
    // and back: no memory of the lock or the other tree
    expect(readPreview(goldenRoot, VALID)).toEqual(first);
  });
});

describe('designed emitter-error state (defense in depth behind the palette gate)', () => {
  it('an emitter refusal surfaces as an honest error record, never a crash or stale bytes', () => {
    const root = leaf('multisig', { pubkeys: [HEX('aa'), HEX('bb')], required: 2 });
    const p = readPreview(root, VALID);
    expect(p.state).toBe('error');
    expect(p.error).toMatch(/no redeem fragment in this slice/);
    expect(p).not.toHaveProperty('redeemHex');
  });
});
