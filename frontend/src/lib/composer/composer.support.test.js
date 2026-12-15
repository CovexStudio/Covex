// composer.support.test.js
//
// Gate for plan I2: the capability facade (composerSupport.js) must answer "which leaf
// kinds are modelable / deploy-emittable TODAY" by deriving from the REAL engine
// (tree.js LEAF_KINDS + the actual behavior of redeem.js redeemLeaf and satisfier.js
// buildComposedSatisfier), never from a hand-maintained list that can drift.
//
// Three layers of protection, per the plan ("facade/emitter drift fails CI"):
//   1. BEHAVIOR MATCH - for every kind, this file calls the real emitters itself and
//      asserts the facade's answer equals the observed emitter behavior.
//   2. PINNED SNAPSHOT (tripwire) - today's capability answer is pinned literally below.
//      The facade auto-derives, so if anyone adds/removes an emitter or a leaf kind in
//      the engine, the derived answer changes and THIS test goes red, forcing a human to
//      acknowledge the capability change (palette copy, honest labels) before CI passes.
//      This pin lives in the TEST (an intent statement), not in the facade (no hand list).
//   3. DRIFT SIMULATIONS - deriveComposerSupport takes an injectable engine, so we prove
//      the detection actually fires for every drift direction WITHOUT touching the real
//      engine: emitter added, emitter regressed, kind added, unknown param name, and a
//      reworded unsupported-sentinel all get caught (mismatch or loud fail-closed throw).

import { describe, it, expect } from 'vitest';
import { LEAF_KINDS } from './tree';
import { redeemLeaf } from './redeem';
import { buildComposedSatisfier } from './satisfier';
import {
  SUPPORT,
  ComposerCapabilityError,
  probeParamsFor,
  PROBE_SPEND_PLAN,
  deriveComposerSupport,
  composerSupport,
  leafSupport,
  isModelable,
  isDeployEmittable,
} from './composerSupport';

// The engine's own unsupported sentinels (redeem.js:72, satisfier.js:68). Used here to
// classify DIRECT emitter calls independently of the facade's classifier.
const REDEEM_UNSUPPORTED = /has no redeem fragment in this slice/;
const SATISFIER_UNSUPPORTED = /is not satisfiable in this slice/;

// Today's honest capability answer, pinned ON PURPOSE (tripwire layer 2 above).
// If this test goes red after an engine change, that is the gate WORKING: update the pin
// only after reviewing what the palette / honest copy must now say (plan I3, Q9).
const PINNED_TODAY = {
  universe: ['hashlock', 'multisig', 'oracle', 'rcsv', 'singlesig', 'timelock'],
  deployEmittable: ['hashlock', 'rcsv', 'singlesig', 'timelock'],
  satisfierOnly: ['multisig'],
  modelOnly: ['oracle'],
};

const realEngine = { leafKinds: LEAF_KINDS, redeemLeaf, buildSatisfier: buildComposedSatisfier };

describe('capability facade derives from the engine, not a hand list', () => {
  it('kind universe is exactly the engine LEAF_KINDS table', () => {
    expect(Object.keys(composerSupport().kinds).sort()).toEqual(Object.keys(LEAF_KINDS).sort());
  });

  it('every declared kind is modelable (model/validate/describe run on LEAF_KINDS)', () => {
    for (const kind of Object.keys(LEAF_KINDS)) {
      expect(isModelable(kind), `${kind} must be modelable`).toBe(true);
      expect(leafSupport(kind)?.modelable, `${kind}.modelable`).toBe(true);
    }
  });

  it('every param name the engine declares has a probe value (new params go red HERE, not silently)', () => {
    for (const [kind, meta] of Object.entries(LEAF_KINDS)) {
      const params = probeParamsFor(kind);
      for (const name of meta.params) {
        expect(params[name], `probe value for ${kind}.${name}`).toBeDefined();
      }
    }
  });

  it('facade answer MATCHES actual emitter behavior for every kind (plan I2 gate)', () => {
    for (const kind of Object.keys(LEAF_KINDS)) {
      const params = probeParamsFor(kind);

      let observedRedeem;
      try {
        const bytes = redeemLeaf(kind, params, true);
        expect(bytes).toBeInstanceOf(Uint8Array);
        expect(bytes.length).toBeGreaterThan(0);
        observedRedeem = true;
      } catch (err) {
        expect(String(err.message), `${kind} redeem error must be the engine's unsupported sentinel`).toMatch(REDEEM_UNSUPPORTED);
        observedRedeem = false;
      }

      let observedSatisfier;
      try {
        const bytes = buildComposedSatisfier({ node: 'leaf', kind, role: 'primary', params }, PROBE_SPEND_PLAN);
        expect(bytes).toBeInstanceOf(Uint8Array);
        expect(bytes.length).toBeGreaterThan(0);
        observedSatisfier = true;
      } catch (err) {
        expect(String(err.message), `${kind} satisfier error must be the engine's unsupported sentinel`).toMatch(SATISFIER_UNSUPPORTED);
        observedSatisfier = false;
      }

      const rec = leafSupport(kind);
      expect(rec.redeemEmittable, `${kind}.redeemEmittable`).toBe(observedRedeem);
      expect(rec.satisfierEmittable, `${kind}.satisfierEmittable`).toBe(observedSatisfier);
    }
  });
});

describe('pinned capability snapshot (drift tripwire - red means REVIEW, then re-pin)', () => {
  it('universe / deploy-emittable / satisfier-only / model-only are exactly today\'s honest sets', () => {
    const s = composerSupport();
    expect(Object.keys(s.kinds).sort()).toEqual(PINNED_TODAY.universe);
    expect([...s.deployEmittable].sort()).toEqual(PINNED_TODAY.deployEmittable);
    expect([...s.satisfierOnly].sort()).toEqual(PINNED_TODAY.satisfierOnly);
    expect([...s.modelOnly].sort()).toEqual(PINNED_TODAY.modelOnly);
  });

  it('multisig is satisfier-only (spend bytes, no redeem fragment); oracle is model-only', () => {
    expect(leafSupport('multisig')).toMatchObject({ redeemEmittable: false, satisfierEmittable: true, support: SUPPORT.SATISFIER_ONLY });
    expect(leafSupport('oracle')).toMatchObject({ redeemEmittable: false, satisfierEmittable: false, support: SUPPORT.MODEL_ONLY });
    for (const kind of PINNED_TODAY.deployEmittable) {
      expect(leafSupport(kind), kind).toMatchObject({ redeemEmittable: true, satisfierEmittable: true, support: SUPPORT.DEPLOY_EMITTABLE });
    }
  });
});

describe('drift detection PROVEN to fire (simulated engines; the real engine is untouched)', () => {
  it('emitter ADDED (multisig gains redeem bytes) -> derived answer diverges from the pin', () => {
    const drifted = deriveComposerSupport({
      ...realEngine,
      redeemLeaf: (kind, params, terminal) =>
        kind === 'multisig' ? Uint8Array.from([0xae]) : redeemLeaf(kind, params, terminal),
    });
    expect(drifted.kinds.multisig.support).toBe(SUPPORT.DEPLOY_EMITTABLE);
    // The snapshot assertion above compares against exactly this derived list, so it goes red:
    expect([...drifted.deployEmittable].sort()).not.toEqual(PINNED_TODAY.deployEmittable);
    expect([...drifted.satisfierOnly].sort()).not.toEqual(PINNED_TODAY.satisfierOnly);
  });

  it('emitter REGRESSED (singlesig loses redeem bytes) -> derived answer diverges from the pin', () => {
    const drifted = deriveComposerSupport({
      ...realEngine,
      redeemLeaf: (kind, params, terminal) => {
        if (kind === 'singlesig') throw new Error('leaf kind "singlesig" has no redeem fragment in this slice');
        return redeemLeaf(kind, params, terminal);
      },
    });
    expect(drifted.kinds.singlesig.support).toBe(SUPPORT.SATISFIER_ONLY);
    expect(drifted.deployEmittable).not.toContain('singlesig');
    expect([...drifted.deployEmittable].sort()).not.toEqual(PINNED_TODAY.deployEmittable);
  });

  it('leaf kind ADDED to the engine table -> universe diverges from the pin (auto-derived, fail-closed model-only)', () => {
    const drifted = deriveComposerSupport({
      ...realEngine,
      leafKinds: { ...LEAF_KINDS, covenant_v2: { label: 'Future thing', tier: 'on_chain', gatesFunds: false, params: ['pubkey'] } },
    });
    expect(Object.keys(drifted.kinds).sort()).not.toEqual(PINNED_TODAY.universe);
    // Real emitters throw their unsupported sentinels for the unknown kind, so the facade
    // classifies it model-only (never deployable) without anyone editing a list.
    expect(drifted.kinds.covenant_v2.support).toBe(SUPPORT.MODEL_ONLY);
    expect(drifted.modelOnly).toContain('covenant_v2');
  });

  it('kind declaring an UNKNOWN param name -> loud fail-closed throw (never a silent guess)', () => {
    const engine = {
      ...realEngine,
      leafKinds: { ...LEAF_KINDS, quantum: { label: 'q', tier: 'on_chain', gatesFunds: true, params: ['quantum_proof'] } },
    };
    expect(() => deriveComposerSupport(engine)).toThrow(ComposerCapabilityError);
    expect(() => deriveComposerSupport(engine)).toThrow(/quantum_proof/);
  });

  it('engine rewords its unsupported sentinel -> loud fail-closed throw (classification never guesses)', () => {
    expect(() =>
      deriveComposerSupport({
        ...realEngine,
        redeemLeaf: (kind, params, terminal) => {
          if (kind === 'multisig') throw new Error('multisig unsupported, sorry');
          return redeemLeaf(kind, params, terminal);
        },
      }),
    ).toThrow(ComposerCapabilityError);
  });

  it('emitter returning junk instead of bytes -> loud fail-closed throw', () => {
    expect(() =>
      deriveComposerSupport({
        ...realEngine,
        redeemLeaf: (kind, params, terminal) => (kind === 'singlesig' ? 'not-bytes' : redeemLeaf(kind, params, terminal)),
      }),
    ).toThrow(ComposerCapabilityError);
  });
});

describe('facade API surface (what the I3 palette consumes)', () => {
  it('composerSupport() is memoized and deeply frozen (palette cannot mutate capability)', () => {
    const s = composerSupport();
    expect(composerSupport()).toBe(s);
    expect(Object.isFrozen(s)).toBe(true);
    expect(Object.isFrozen(s.kinds)).toBe(true);
    expect(Object.isFrozen(s.deployEmittable)).toBe(true);
    for (const rec of Object.values(s.kinds)) expect(Object.isFrozen(rec)).toBe(true);
  });

  it('unknown kinds fail closed: not modelable, not deployable, null support record', () => {
    expect(isModelable('htlc')).toBe(false);
    expect(isDeployEmittable('htlc')).toBe(false);
    expect(leafSupport('htlc')).toBeNull();
  });

  it('isDeployEmittable answers per the derived support level', () => {
    for (const kind of PINNED_TODAY.deployEmittable) expect(isDeployEmittable(kind), kind).toBe(true);
    expect(isDeployEmittable('multisig')).toBe(false);
    expect(isDeployEmittable('oracle')).toBe(false);
  });

  it('probeParamsFor rejects unknown kinds loudly', () => {
    expect(() => probeParamsFor('htlc')).toThrow(ComposerCapabilityError);
  });
});
