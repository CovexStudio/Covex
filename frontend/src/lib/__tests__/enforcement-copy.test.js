import { describe, it, expect } from 'vitest';
import {
  REALITY_HEADLINE,
  REALITY_BODY,
  REALITY_BADGE_LABEL,
  REALITY_VERB,
  KNOWN_REALITIES,
  enforcementSummary,
} from '../enforcement-copy.js';

// Honesty-copy is enforced in code, not just in CI. The em-dash gate already blocks pushes;
// this test guards the inverse: the canonical enforcement labels must never claim more than
// the on-chain reality delivers. Specifically, "trustless" is only honest for genuine
// consensus-enforced primitives, and the oracle-cosigned realities ("oracle-attested",
// "hybrid") must never use the bare word in their body copy.
const REALITY_KEYS = Array.from(KNOWN_REALITIES);
const EM_DASH = /—/;
const ORACLE_COSIGNED_KEYS = ['oracle-attested', 'hybrid'];
// The two literal phrases where "trustless" is acceptable: they negate the claim or scope it
// to the on-chain layer (e.g. "Not on-chain trustless: ..."). Any other occurrence of the
// bare word in oracle-cosigned body copy is an overclaim and must fail this test.
const TRUSTLESS_CARVEOUTS = ['not trustless', 'Not on-chain trustless'];

function stripCarveouts(body) {
  let s = body;
  for (const phrase of TRUSTLESS_CARVEOUTS) {
    s = s.split(phrase).join('');
  }
  return s;
}

describe('enforcement copy honesty', () => {
  it('contains no em-dash in any reality dictionary entry', () => {
    const dicts = { REALITY_HEADLINE, REALITY_BODY, REALITY_BADGE_LABEL, REALITY_VERB };
    for (const [dictName, dict] of Object.entries(dicts)) {
      for (const [key, value] of Object.entries(dict)) {
        expect(
          EM_DASH.test(String(value)),
          `${dictName}[${JSON.stringify(key)}] contains an em-dash`,
        ).toBe(false);
      }
    }
  });

  it('never uses bare "trustless" in oracle-cosigned realities outside the explicit carve-outs', () => {
    for (const key of ORACLE_COSIGNED_KEYS) {
      const body = REALITY_BODY[key];
      expect(typeof body, `REALITY_BODY[${JSON.stringify(key)}] must be a string`).toBe('string');
      const residue = stripCarveouts(body);
      expect(
        /trustless/i.test(residue),
        `REALITY_BODY[${JSON.stringify(key)}] uses "trustless" outside the allowed carve-outs`,
      ).toBe(false);
    }
  });
});

describe('enforcementSummary', () => {
  it('returns no oracleNote for on-chain (consensus enforces it, no oracle in the loop)', () => {
    const s = enforcementSummary('on-chain');
    expect(s).toBeTruthy();
    expect(s.oracleNote).toBe('');
  });

  it('returns a non-empty oracleNote for hybrid that names an external resolver and never a Covex oracle', () => {
    const s = enforcementSummary('hybrid');
    expect(s).toBeTruthy();
    expect(typeof s.oracleNote).toBe('string');
    expect(s.oracleNote.length).toBeGreaterThan(0);
    expect(s.oracleNote.toLowerCase()).not.toContain('covex oracle');
    expect(s.oracleNote).toMatch(/external resolver|off-chain/i);
  });

  it('returns a sensible default for an unknown reality without throwing', () => {
    let s;
    expect(() => {
      s = enforcementSummary('made-up-reality');
    }).not.toThrow();
    expect(s).toBeTruthy();
    // Sensible default: shape matches the real summaries (object with at least an oracleNote
    // string). The unknown path must not invent enforcement claims, so oracleNote should be
    // a string the caller can render safely.
    expect(typeof s.oracleNote).toBe('string');
  });

  it('also handles missing/null reality input without throwing', () => {
    expect(() => enforcementSummary(undefined)).not.toThrow();
    expect(() => enforcementSummary(null)).not.toThrow();
  });
});

describe('full-zk-chain removal honesty', () => {
  it('KNOWN_REALITIES does NOT contain the removed full-zk-chain tier', () => {
    // The "Chain-enforced ZK" / full-zk-chain tier was a documented overclaim: no deployed
    // circuit's ZK proof is bound to a chain-checked hashlock, so it was removed. This guards
    // against it being reintroduced into the canonical gating set.
    expect(REALITY_KEYS).not.toContain('full-zk-chain');
    expect(KNOWN_REALITIES.has('full-zk-chain')).toBe(false);
  });

  it('the canonical reality set is on-chain / hybrid / oracle-attested', () => {
    // The honest tiers, and exactly the four the backend enum can emit (decorative is the
    // fourth and is handled as the fallback rather than a dictionary entry). The two
    // proof-settled tiers, full-zk and on-chain-zk, went with the covenant kinds they
    // described on 2026-09-07: nothing in the product verifies a proof, so a tier for one
    // is the same shape of overclaim as the full-zk-chain tier retired above.
    expect(REALITY_KEYS.slice().sort()).toEqual(
      ['hybrid', 'on-chain', 'oracle-attested'],
    );
    for (const key of REALITY_KEYS) {
      expect(typeof REALITY_HEADLINE[key], `REALITY_HEADLINE missing ${key}`).toBe('string');
      expect(typeof REALITY_BODY[key], `REALITY_BODY missing ${key}`).toBe('string');
      expect(typeof REALITY_BADGE_LABEL[key], `REALITY_BADGE_LABEL missing ${key}`).toBe('string');
      expect(typeof REALITY_VERB[key], `REALITY_VERB missing ${key}`).toBe('string');
    }
  });

  it('full-zk-chain has no entry in any reality dictionary (no resurrected dead tier)', () => {
    expect(REALITY_HEADLINE['full-zk-chain']).toBeUndefined();
    expect(REALITY_BODY['full-zk-chain']).toBeUndefined();
    expect(REALITY_BADGE_LABEL['full-zk-chain']).toBeUndefined();
    expect(REALITY_VERB['full-zk-chain']).toBeUndefined();
  });

  it('enforcementSummary("full-zk-chain") collapses to the on-chain fallback (unknown key)', () => {
    // full-zk-chain is no longer a known reality, so the gating function falls back to its
    // on-chain default. It must NOT resurrect a distinct chain-enforced ZK summary.
    const s = enforcementSummary('full-zk-chain');
    expect(s).toBeTruthy();
    expect(s.headline).toBe(REALITY_HEADLINE['on-chain']);
    expect(s.body).toBe(REALITY_BODY['on-chain']);
    expect(s.badge).toBe(REALITY_BADGE_LABEL['on-chain']);
  });

  it('the proof-settled tiers have no entry in any reality dictionary', () => {
    // full-zk and on-chain-zk each had a headline, body, badge label and verb, and this file
    // pinned the honesty wording of both. The tiers were deleted with the proof-settled
    // covenant kinds on 2026-09-07, so what has to be pinned now is their ABSENCE, for the
    // same reason full-zk-chain's absence is pinned above: a reality string nothing can
    // produce is a claim with nothing behind it, and the cheapest way for one to come back
    // is for somebody to re-add the dictionary row.
    for (const dead of ['full-zk', 'on-chain-zk']) {
      expect(REALITY_KEYS, `${dead} must not be a canonical reality`).not.toContain(dead);
      expect(KNOWN_REALITIES.has(dead), `${dead} must not be a known reality`).toBe(false);
      expect(REALITY_HEADLINE[dead]).toBeUndefined();
      expect(REALITY_BODY[dead]).toBeUndefined();
      expect(REALITY_BADGE_LABEL[dead]).toBeUndefined();
      expect(REALITY_VERB[dead]).toBeUndefined();
    }
  });

  it('an unknown proof-settled reality collapses to the on-chain fallback rather than inventing a tier', () => {
    // Same fallback the retired full-zk-chain takes. Asserted for both so a stored row
    // carrying one of the deleted strings renders a real tier instead of throwing.
    for (const dead of ['full-zk', 'on-chain-zk']) {
      const s = enforcementSummary(dead);
      expect(s, dead).toBeTruthy();
      expect(s.headline, dead).toBe(REALITY_HEADLINE['on-chain']);
      expect(s.body, dead).toBe(REALITY_BODY['on-chain']);
      expect(s.badge, dead).toBe(REALITY_BADGE_LABEL['on-chain']);
    }
  });

  it('no surviving body copy claims a proof is verified anywhere', () => {
    // The bodies these tiers carried were the only place the product described proof
    // verification. Nothing verifies a proof now, so no body may say one is verified.
    for (const key of REALITY_KEYS) {
      expect(/groth16|zero-knowledge|zk proof/i.test(REALITY_BODY[key]), `REALITY_BODY[${key}]`).toBe(false);
      expect(/groth16|zero-knowledge|zk proof/i.test(REALITY_HEADLINE[key]), `REALITY_HEADLINE[${key}]`).toBe(false);
      expect(/groth16|zero-knowledge|zk proof/i.test(REALITY_VERB[key]), `REALITY_VERB[${key}]`).toBe(false);
    }
  });
});

